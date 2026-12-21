// Listcraft：亚马逊 Listing 生成与优化工具。
// 单个二进制文件，内嵌全部页面与静态资源，常驻内存约 10–20 MB。
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"syscall"
	"time"
)

var version = "dev"

type app struct {
	cfg          Config
	site         *site
	store        *store
	notifier     *notifier
	ai           *aiService
	aiLimit      *limiter
	aiDaily      dailyCounter
	contactLimit *limiter
	adminLimit   *limiter
	started      time.Time
}

func main() {
	configPath := flag.String("config", envOr("LISTCRAFT_CONFIG", "config.json"), "配置文件路径")
	showVersion := flag.Bool("version", false, "显示版本号")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}
	log.SetFlags(log.LstdFlags)

	cfg, err := loadConfig(*configPath)
	if err != nil {
		log.Fatal(err)
	}
	if os.Getenv("GOMEMLIMIT") == "" && cfg.MemoryLimitMB > 0 {
		debug.SetMemoryLimit(int64(cfg.MemoryLimitMB) << 20)
	}

	st, err := buildSite(cfg)
	if err != nil {
		log.Fatal(err)
	}
	store, err := newStore(cfg.DataDir, cfg.Limits.MessageMaxBytes)
	if err != nil {
		log.Fatalf("数据目录不可用: %v", err)
	}

	a := &app{
		cfg:          cfg,
		site:         st,
		store:        store,
		notifier:     &notifier{cfg: cfg.Notify, client: &http.Client{Timeout: 15 * time.Second}},
		aiLimit:      newLimiter(cfg.AI.PerIPPerHour, time.Hour),
		contactLimit: newLimiter(cfg.Limits.ContactPerIPPerHour, time.Hour),
		adminLimit:   newLimiter(20, time.Hour),
		started:      time.Now(),
	}
	if cfg.AIEnabled() {
		a.ai = newAIService(cfg.AI)
	}

	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           a.routes(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      time.Duration(cfg.AI.TimeoutSec+30) * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}

	go func() {
		aiState := "关闭（未配置 ANTHROPIC_API_KEY，仅提供模板生成）"
		if a.ai != nil {
			aiState = "开启，模型 " + cfg.AI.Model
		}
		log.Printf("Listcraft %s 已启动：http://%s  AI：%s", version, displayAddr(cfg.Listen), aiState)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	log.Print("正在关闭…")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	srv.Shutdown(ctx)
}

func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /static/", a.handleStatic)
	mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/static/img/favicon.svg", http.StatusMovedPermanently)
	})
	if fi, err := os.Stat(a.cfg.PublicDir); err == nil && fi.IsDir() {
		mux.Handle("GET /public/", http.StripPrefix("/public/", http.FileServer(publicFS{http.Dir(a.cfg.PublicDir)})))
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("POST /api/contact", a.handleContact)
	mux.HandleFunc("POST /api/ai", a.handleAI)
	mux.HandleFunc("GET /api/admin/messages", a.handleAdminMessages)
	mux.HandleFunc("GET /api/admin/stats", a.handleAdminStats)
	mux.HandleFunc("GET /", a.handlePage)
	return securityHeaders(mux)
}

func (a *app) handleStatic(w http.ResponseWriter, r *http.Request) {
	as, ok := a.site.static[r.URL.Path]
	if !ok {
		a.notFound(w, r)
		return
	}
	cache := "no-cache" // 未带版本号的资源（例如被 import 的 JS 模块）每次用 ETag 校验，避免新旧版本混用
	if r.URL.Query().Get("v") != "" {
		cache = "public, max-age=31536000, immutable"
	}
	cp := *as
	cp.cache = cache
	serveAsset(w, r, &cp, http.StatusOK)
}

func (a *app) handlePage(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if p == "/index.html" {
		http.Redirect(w, r, "/", http.StatusMovedPermanently)
		return
	}
	if len(p) > 1 && strings.HasSuffix(p, "/") {
		if _, ok := a.site.pages[strings.TrimRight(p, "/")]; ok {
			http.Redirect(w, r, strings.TrimRight(p, "/"), http.StatusMovedPermanently)
			return
		}
	}
	if p == "/404" {
		a.notFound(w, r)
		return
	}
	if as, ok := a.site.pages[p]; ok {
		if p == "/admin" {
			w.Header().Set("X-Robots-Tag", "noindex")
		}
		serveAsset(w, r, as, http.StatusOK)
		return
	}
	a.notFound(w, r)
}

func (a *app) notFound(w http.ResponseWriter, r *http.Request) {
	serveAsset(w, r, a.site.pages["/404"], http.StatusNotFound)
}

// publicFS 只提供文件，不列目录，也不提供以点开头的隐藏文件。
type publicFS struct{ fs http.FileSystem }

func (p publicFS) Open(name string) (http.File, error) {
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") {
			return nil, os.ErrNotExist
		}
	}
	f, err := p.fs.Open(name)
	if err != nil {
		return nil, err
	}
	if st, err := f.Stat(); err != nil || st.IsDir() {
		f.Close()
		return nil, os.ErrNotExist
	}
	return f, nil
}

func securityHeaders(next http.Handler) http.Handler {
	const csp = "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; " +
		"connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()")
		next.ServeHTTP(w, r)
	})
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func displayAddr(listen string) string {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return listen
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "localhost"
	}
	return net.JoinHostPort(host, port)
}

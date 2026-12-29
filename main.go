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
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"sync"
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
	aiCodeLimit  *limiter      // AI 访问码输错次数
	aiUserLimit  *limiter      // 访客自带 Key 的调用次数
	aiKeyLimit   *limiter      // 访客自带 Key 无效的次数
	aiDaily      *dailyCounter // 全站当天的 AI 用量
	contactLimit *limiter
	adminLimit   *limiter // 后台口令输错次数
	proxies      []netip.Prefix
	notifyWG     sync.WaitGroup // 正在发送的留言通知，停机时等它们发完
	started      time.Time
}

func newApp(cfg Config) (*app, error) {
	proxies, err := parseTrustedProxies(cfg.TrustedProxies)
	if err != nil {
		return nil, err
	}
	st, err := buildSite(cfg)
	if err != nil {
		return nil, err
	}
	store, err := newStore(cfg.DataDir, cfg.Limits.MessageMaxBytes)
	if err != nil {
		return nil, fmt.Errorf("数据目录不可用: %w", err)
	}
	a := &app{
		cfg:          cfg,
		site:         st,
		store:        store,
		notifier:     &notifier{cfg: cfg.Notify, client: &http.Client{Timeout: 15 * time.Second}},
		aiLimit:      newLimiter(cfg.AI.PerIPPerHour, time.Hour),
		aiCodeLimit:  newLimiter(10, time.Hour),
		aiUserLimit:  newLimiter(cfg.AI.UserKeyPerIPPerHour, time.Hour),
		aiKeyLimit:   newLimiter(10, time.Hour),
		aiDaily:      newDailyCounter(cfg.DataDir),
		contactLimit: newLimiter(cfg.Limits.ContactPerIPPerHour, time.Hour),
		adminLimit:   newLimiter(20, time.Hour),
		proxies:      proxies,
		started:      time.Now(),
	}
	if cfg.AIEnabled() {
		a.ai = newAIService(cfg.AI)
	}
	return a, nil
}

func (a *app) close() {
	for _, l := range []*limiter{a.aiLimit, a.aiCodeLimit, a.aiUserLimit, a.aiKeyLimit, a.contactLimit, a.adminLimit} {
		l.close()
	}
}

// waitNotify 等待还没发完的留言通知，直到全部完成或 ctx 到期。
func (a *app) waitNotify(ctx context.Context) error {
	done := make(chan struct{})
	go func() {
		a.notifyWG.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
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

	a, err := newApp(cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer a.close()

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
		aiState := "关闭（未配置 ANTHROPIC_API_KEY，且 user_key 为 false）"
		switch {
		case cfg.SiteKey() && cfg.UserKeyAllowed():
			aiState = "使用站点的 Key，模型 " + cfg.AI.Model + "；访客也可以自带 Key：" + providerNames(cfg)
		case cfg.SiteKey():
			aiState = "使用站点的 Key，模型 " + cfg.AI.Model
		case cfg.UserKeyAllowed():
			aiState = "访客自带 Key：" + providerNames(cfg)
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
	// 总共最多 25 秒：先等请求处理完（最多 20 秒），剩下的时间留给还没发完的留言通知
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	httpCtx, cancelHTTP := context.WithTimeout(ctx, 20*time.Second)
	defer cancelHTTP()
	if err := srv.Shutdown(httpCtx); err != nil {
		log.Printf("仍有请求未完成，强制关闭：%v", err)
		srv.Close()
	}
	if err := a.waitNotify(ctx); err != nil {
		log.Print("部分留言通知没有在停机前发完；留言本身已保存，可在后台查看。")
	}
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
	csrf := a.crossOriginProtection()
	mux.Handle("POST /api/contact", csrf.Handler(http.HandlerFunc(a.handleContact)))
	mux.Handle("POST /api/ai", csrf.Handler(http.HandlerFunc(a.handleAI)))
	mux.HandleFunc("GET /api/admin/messages", a.handleAdminMessages)
	mux.HandleFunc("GET /api/admin/stats", a.handleAdminStats)
	mux.HandleFunc("GET /", a.handlePage)
	return securityHeaders(mux)
}

// crossOriginProtection 拒绝其他网站的页面向写接口发起的请求（CSRF）。
// 浏览器会带上 Sec-Fetch-Site 或 Origin；两者都没有的非浏览器请求不受影响。
func (a *app) crossOriginProtection() *http.CrossOriginProtection {
	p := http.NewCrossOriginProtection()
	// 反向代理改写了 Host 时，用配置里的站点地址作为可信来源
	if u, err := url.Parse(a.cfg.SiteURL); err == nil && u.Scheme != "" && u.Host != "" {
		if err := p.AddTrustedOrigin(u.Scheme + "://" + u.Host); err != nil {
			log.Printf("site_url 无法作为可信来源：%v", err)
		}
	}
	p.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const msg = "请求来自其他网站，已被拦截。请在本站页面上操作。"
		if isJSONRequest(r) {
			writeJSON(w, http.StatusForbidden, apiError{Error: msg})
		} else {
			a.contactFormResult(w, http.StatusForbidden, msg)
		}
	}))
	return p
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

func providerNames(cfg Config) string {
	var names []string
	for _, p := range cfg.aiProviders() {
		names = append(names, p.Name+"（"+p.Model+"）")
	}
	return strings.Join(names, "、")
}

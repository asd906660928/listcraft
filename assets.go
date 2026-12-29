package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"html/template"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

// 只嵌入页面实际用到的文件，*.test.mjs 等测试文件不会进入程序。
//
//go:embed web/templates/*.html web/static/css web/static/img web/static/js/*.js
var webFS embed.FS

// asset 是预先渲染、预先压缩好的响应体。启动时一次性生成，之后零开销直接写出。
type asset struct {
	body  []byte
	gz    []byte
	etag  string
	ctype string
	cache string
}

type page struct {
	path  string
	file  string
	index bool // 是否进入 sitemap
}

var pages = []page{
	{"/", "index", true},
	{"/generate", "generate", true},
	{"/optimize", "optimize", true},
	{"/guide", "guide", true},
	{"/support", "support", true},
	{"/privacy", "privacy", true},
	{"/terms", "terms", true},
	{"/admin", "admin", false},
	{"/404", "404", false},
}

type pageData struct {
	Cfg        Config
	Page       string
	Path       string
	Canonical  string
	Year       int
	AI         bool         // 提供 AI 功能
	SiteKey    bool         // 站点自己配置了 Key，访客可以不填
	UserKey    bool         // 访客可以填写自己的 Key
	AccessCode bool         // 使用站点的 Key 需要访问码
	Providers  []aiProvider // 访客可以选择的 AI 服务
	Models     string       // 可用的 AI，如“Claude、GPT 或 Gemini”
}

// modelNames 列出 AI 功能可能用到的模型家族，用于页面文案。
func modelNames(cfg Config) string {
	if !cfg.UserKeyAllowed() {
		return "Claude"
	}
	var names []string
	for _, p := range cfg.aiProviders() {
		names = append(names, p.Name)
	}
	last := len(names) - 1
	if last == 0 {
		return names[0]
	}
	return strings.Join(names[:last], "、") + " 或 " + names[last]
}

type site struct {
	static   map[string]*asset // 以 /static/ 开头的路径
	pages    map[string]*asset
	versions map[string]string
}

func buildSite(cfg Config) (*site, error) {
	s := &site{static: map[string]*asset{}, pages: map[string]*asset{}, versions: map[string]string{}}

	err := fs.WalkDir(webFS, "web/static", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := webFS.ReadFile(p)
		if err != nil {
			return err
		}
		rel := strings.TrimPrefix(p, "web/static/")
		a := newAsset(b, contentType(p), "")
		s.static["/static/"+rel] = a
		s.versions[rel] = strings.Trim(a.etag, `W/"`)[:10]
		return nil
	})
	if err != nil {
		return nil, err
	}

	funcs := template.FuncMap{
		"asset": func(p string) (string, error) {
			v, ok := s.versions[p]
			if !ok {
				return "", fmt.Errorf("unknown asset %q", p)
			}
			return "/static/" + p + "?v=" + v, nil
		},
		"digits": func(v string) string {
			var b strings.Builder
			for _, r := range v {
				if r >= '0' && r <= '9' {
					b.WriteRune(r)
				}
			}
			return b.String()
		},
	}

	for _, pg := range pages {
		t, err := template.New("").Funcs(funcs).ParseFS(webFS, "web/templates/layout.html", "web/templates/ai-key.html", "web/templates/"+pg.file+".html")
		if err != nil {
			return nil, fmt.Errorf("template %s: %w", pg.file, err)
		}
		data := pageData{
			Cfg: cfg, Page: pg.file, Path: pg.path, Year: time.Now().In(cst).Year(),
			AI: cfg.AIEnabled(), SiteKey: cfg.SiteKey(), UserKey: cfg.UserKeyAllowed(), Providers: cfg.aiProviders(),
			Models:     modelNames(cfg),
			AccessCode: cfg.SiteKey() && cfg.AI.AccessCode != "",
		}
		if cfg.SiteURL != "" {
			data.Canonical = cfg.SiteURL + pg.path
		}
		var buf bytes.Buffer
		if err := t.ExecuteTemplate(&buf, "layout", data); err != nil {
			return nil, fmt.Errorf("render %s: %w", pg.file, err)
		}
		s.pages[pg.path] = newAsset(buf.Bytes(), "text/html; charset=utf-8", "no-cache")
	}

	robots := "User-agent: *\nDisallow: /admin\nDisallow: /api/\n"
	if cfg.SiteURL != "" {
		robots += "Sitemap: " + cfg.SiteURL + "/sitemap.xml\n"
		var sm strings.Builder
		sm.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n" + `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` + "\n")
		for _, pg := range pages {
			if pg.index {
				fmt.Fprintf(&sm, "  <url><loc>%s%s</loc></url>\n", cfg.SiteURL, pg.path)
			}
		}
		sm.WriteString("</urlset>\n")
		s.pages["/sitemap.xml"] = newAsset([]byte(sm.String()), "application/xml; charset=utf-8", "public, max-age=3600")
	}
	s.pages["/robots.txt"] = newAsset([]byte(robots), "text/plain; charset=utf-8", "public, max-age=3600")
	return s, nil
}

func newAsset(b []byte, ctype, cache string) *asset {
	sum := sha256.Sum256(b)
	a := &asset{body: b, etag: `W/"` + hex.EncodeToString(sum[:8]) + `"`, ctype: ctype, cache: cache}
	if compressible(ctype) && len(b) > 512 {
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		zw.Write(b)
		zw.Close()
		if buf.Len() < len(b) {
			a.gz = buf.Bytes()
		}
	}
	return a
}

func compressible(ctype string) bool {
	for _, p := range []string{"text/", "application/javascript", "application/json", "application/xml", "image/svg+xml", "application/manifest+json"} {
		if strings.HasPrefix(ctype, p) {
			return true
		}
	}
	return false
}

func contentType(p string) string {
	switch path.Ext(p) {
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".webmanifest":
		return "application/manifest+json"
	}
	if t := mime.TypeByExtension(path.Ext(p)); t != "" {
		return t
	}
	return "application/octet-stream"
}

func serveAsset(w http.ResponseWriter, r *http.Request, a *asset, status int) {
	h := w.Header()
	h.Set("Content-Type", a.ctype)
	if a.cache != "" {
		h.Set("Cache-Control", a.cache)
	}
	h.Set("ETag", a.etag)
	if a.gz != nil {
		h.Set("Vary", "Accept-Encoding")
	}
	if status == http.StatusOK && etagMatch(r.Header.Get("If-None-Match"), a.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := a.body
	if a.gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		body = a.gz
	}
	h.Set("Content-Length", fmt.Sprint(len(body)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		w.Write(body)
	}
}

func etagMatch(header, etag string) bool {
	if header == "" {
		return false
	}
	bare := strings.TrimPrefix(etag, "W/")
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimPrefix(strings.TrimSpace(part), "W/")
		if part == bare || part == "*" {
			return true
		}
	}
	return false
}

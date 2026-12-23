package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// newTestApp 用临时目录启动一个完整的应用。默认不开启 AI；所有测试都不访问外网。
func newTestApp(t *testing.T, edit func(*Config)) (*app, http.Handler) {
	t.Helper()
	cfg := defaultConfig()
	cfg.DataDir = t.TempDir()
	cfg.PublicDir = t.TempDir()
	cfg.AdminToken = "right-token"
	if edit != nil {
		edit(&cfg)
	}
	a, err := newApp(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.close)
	t.Cleanup(a.notifyWG.Wait)
	return a, a.routes()
}

type reqOpt func(*http.Request)

func header(k, v string) reqOpt { return func(r *http.Request) { r.Header.Set(k, v) } }
func from(addr string) reqOpt   { return func(r *http.Request) { r.RemoteAddr = addr } }

func do(h http.Handler, method, path, ctype, body string, opts ...reqOpt) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.RemoteAddr = "203.0.113.9:5000"
	if ctype != "" {
		r.Header.Set("Content-Type", ctype)
	}
	for _, o := range opts {
		o(r)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func postJSON(h http.Handler, path string, v any, opts ...reqOpt) *httptest.ResponseRecorder {
	b, _ := json.Marshal(v)
	return do(h, http.MethodPost, path, "application/json", string(b), opts...)
}

func decode(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	return m
}

func savedCount(t *testing.T, a *app) int {
	t.Helper()
	msgs, _, err := a.store.recent(500)
	if err != nil {
		t.Fatal(err)
	}
	return len(msgs)
}

// ---------- 后台口令 ----------

func adminGet(h http.Handler, token string, opts ...reqOpt) *httptest.ResponseRecorder {
	return do(h, http.MethodGet, "/api/admin/stats", "", "", append(opts, header("Authorization", "Bearer "+token))...)
}

func TestAdminLockout(t *testing.T) {
	_, h := newTestApp(t, nil)
	if w := adminGet(h, "right-token"); w.Code != http.StatusOK {
		t.Fatalf("正确口令应返回 200，得到 %d", w.Code)
	}
	for i := range 20 {
		if w := adminGet(h, "wrong"); w.Code != http.StatusUnauthorized {
			t.Fatalf("第 %d 次错误应返回 401，得到 %d", i+1, w.Code)
		}
	}
	if w := adminGet(h, "right-token"); w.Code != http.StatusTooManyRequests {
		t.Fatalf("锁定后输入正确口令仍应返回 429，得到 %d", w.Code)
	}
	if w := adminGet(h, "right-token", from("198.51.100.7:1")); w.Code != http.StatusOK {
		t.Fatalf("其他 IP 不应受影响，得到 %d", w.Code)
	}
}

func TestAdminSuccessDoesNotCountAsFailure(t *testing.T) {
	_, h := newTestApp(t, nil)
	for range 50 {
		if w := adminGet(h, "right-token"); w.Code != http.StatusOK {
			t.Fatalf("正确口令不应触发限流，得到 %d", w.Code)
		}
	}
}

// ---------- AI 访问码 ----------

func TestAccessCodeLockout(t *testing.T) {
	a, h := newTestApp(t, func(c *Config) {
		c.AI.APIKey = "test-key"
		c.AI.BaseURL = "http://127.0.0.1:1" // 不会真正调用
		c.AI.AccessCode = "open-sesame"
	})
	body := map[string]any{"mode": "generate", "product": "Lamp", "code": "guess"}
	for i := range 10 {
		w := postJSON(h, "/api/ai", body)
		if w.Code != http.StatusForbidden || decode(t, w)["field"] != "code" {
			t.Fatalf("第 %d 次错误应返回 403 且 field=code，得到 %d %s", i+1, w.Code, w.Body)
		}
	}
	body["code"] = "open-sesame"
	if w := postJSON(h, "/api/ai", body); w.Code != http.StatusTooManyRequests {
		t.Fatalf("锁定后正确访问码也应返回 429，得到 %d", w.Code)
	}
	if used := a.aiDaily.snapshot().Requests; used != 0 {
		t.Fatalf("访问码错误不应消耗每日额度，得到 %d", used)
	}
}

// ---------- 留言 ----------

func validContact() map[string]any {
	return map[string]any{
		"name": "小王", "email": "wang@example.com", "topic": "使用问题",
		"message": "请问如何批量检查多条 Listing？", "elapsed_ms": 30000,
	}
}

func TestContactSaved(t *testing.T) {
	a, h := newTestApp(t, nil)
	w := postJSON(h, "/api/contact", validContact())
	if w.Code != http.StatusOK {
		t.Fatalf("得到 %d %s", w.Code, w.Body)
	}
	msgs, _, _ := a.store.recent(1)
	if len(msgs) != 1 || msgs[0].ID != decode(t, w)["id"] {
		t.Fatalf("返回的编号应与落盘的留言一致：%v / %s", msgs, w.Body)
	}
}

func TestContactClockAhead(t *testing.T) {
	a, h := newTestApp(t, nil)
	in := validContact()
	delete(in, "elapsed_ms")
	in["ts"] = time.Now().Add(60 * time.Second).UnixMilli() // 旧版页面，访客时钟快 1 分钟
	w := postJSON(h, "/api/contact", in)
	if w.Code != http.StatusOK || decode(t, w)["id"] == nil {
		t.Fatalf("时钟超前不应误判，得到 %d %s", w.Code, w.Body)
	}
	if savedCount(t, a) != 1 {
		t.Fatal("留言应已保存")
	}
}

func TestContactRejectedAsBot(t *testing.T) {
	cases := map[string]func(map[string]any){
		"提交过快": func(m map[string]any) { m["elapsed_ms"] = 800 },
		"旧字段提交过快": func(m map[string]any) {
			delete(m, "elapsed_ms")
			m["ts"] = time.Now().Add(-500 * time.Millisecond).UnixMilli()
		},
		"填写了蜜罐":    func(m map[string]any) { m["website"] = "http://spam.example" },
		"蜜罐且其他都正常": func(m map[string]any) { m["website"] = "x"; m["elapsed_ms"] = 60000 },
	}
	for name, edit := range cases {
		t.Run(name, func(t *testing.T) {
			a, h := newTestApp(t, nil)
			in := validContact()
			edit(in)
			w := postJSON(h, "/api/contact", in)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("应返回 400，得到 %d", w.Code)
			}
			res := decode(t, w)
			if res["id"] != nil || res["ok"] != nil || res["error"] == "" {
				t.Fatalf("不应返回编号或成功标记：%s", w.Body)
			}
			if savedCount(t, a) != 0 {
				t.Fatal("不应落盘")
			}
		})
	}
}

func TestContactStoreFullHasNoID(t *testing.T) {
	_, h := newTestApp(t, func(c *Config) { c.Limits.MessageMaxBytes = 10 })
	w := postJSON(h, "/api/contact", validContact())
	if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), `"id"`) {
		t.Fatalf("保存失败时不应返回编号：%d %s", w.Code, w.Body)
	}
}

func TestContactFormWithoutJS(t *testing.T) {
	a, h := newTestApp(t, nil)
	const form = "application/x-www-form-urlencoded"
	v := url.Values{"name": {"小王"}, "wechat": {"wang"}, "message": {"太短"}}
	w := do(h, http.MethodPost, "/api/contact", form, v.Encode())
	body := w.Body.String()
	if w.Code != http.StatusBadRequest || !strings.Contains(body, "至少 10 个字") {
		t.Fatalf("得到 %d %s", w.Code, body)
	}
	if strings.Contains(body, "style=") || strings.Contains(body, "<script") || strings.Contains(body, "<style") {
		t.Fatalf("错误页不应含内联样式或脚本：%s", body)
	}
	if !strings.Contains(body, `href="/static/css/app.css?v=`+a.site.versions["css/app.css"]) {
		t.Fatalf("错误页应引用带版本号的样式表：%s", body)
	}
	v.Set("message", "没有 JavaScript 时也应该能正常留言。")
	w = do(h, http.MethodPost, "/api/contact", form, v.Encode())
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/support#sent" || savedCount(t, a) != 1 {
		t.Fatalf("无 JS 提交应保存并跳转，得到 %d", w.Code)
	}
}

func TestNoInlineStyleOrScriptInPages(t *testing.T) {
	a, _ := newTestApp(t, func(c *Config) { c.AI.APIKey = "k"; c.AI.AccessCode = "c" })
	for path, as := range a.site.pages {
		body := string(as.body)
		if strings.Contains(body, " style=") || strings.Contains(body, "<script>") || strings.Contains(body, "<style") {
			t.Errorf("%s 含有内联样式或脚本，会被 CSP 拦截", path)
		}
	}
}

func TestValidEmail(t *testing.T) {
	for _, s := range []string{"a@b.co", "first.last+tag@mail.example.com", "x_y@sub-domain.example.cn"} {
		if !validEmail(s) {
			t.Errorf("%q 应视为有效", s)
		}
	}
	for _, s := range []string{
		"", "a", "a@b", "a@@b.com", "a@b@c.com", "a@b..com", "a..b@c.com", ".a@b.com", "a.@b.com",
		"a@.b.com", "a@b.com.", "a@b.c", "a@-b.com", "a@b-.com", "a@b_c.com", "a@1.2.3.44", "a b@c.com",
		"Name <a@b.com>", "a@b.com\r\nBcc: x@y.com", strings.Repeat("a", 120) + "@b.com",
	} {
		if validEmail(s) {
			t.Errorf("%q 应视为无效", s)
		}
	}
}

// ---------- 跨站请求 ----------

func TestCrossOriginBlocked(t *testing.T) {
	a, h := newTestApp(t, func(c *Config) { c.SiteURL = "https://listing.example.com" })
	blocked := [][]reqOpt{
		{header("Sec-Fetch-Site", "cross-site"), header("Origin", "https://evil.example")},
		{header("Sec-Fetch-Site", "same-site"), header("Origin", "https://other.example.com")},
		{header("Origin", "https://evil.example")},
		{header("Origin", "null")},
	}
	for i, opts := range blocked {
		for _, path := range []string{"/api/contact", "/api/ai"} {
			if w := postJSON(h, path, validContact(), opts...); w.Code != http.StatusForbidden || decode(t, w)["error"] == nil {
				t.Errorf("用例 %d %s 应返回 403 JSON，得到 %d", i, path, w.Code)
			}
		}
	}
	if savedCount(t, a) != 0 {
		t.Fatal("跨站请求不应落盘")
	}
	allowed := [][]reqOpt{
		{header("Sec-Fetch-Site", "same-origin"), header("Origin", "http://example.com")},
		{header("Origin", "http://example.com")},          // 纯 HTTP 站点没有 Sec-Fetch-Site，按 Host 比较
		{header("Origin", "https://listing.example.com")}, // 反向代理改写了 Host，但来源与 site_url 一致
	}
	for i, opts := range allowed {
		if w := postJSON(h, "/api/contact", validContact(), opts...); w.Code != http.StatusOK {
			t.Errorf("同源用例 %d 应放行，得到 %d %s", i, w.Code, w.Body)
		}
	}
	// 普通表单被拦截时返回 HTML 页面
	w := do(h, http.MethodPost, "/api/contact", "application/x-www-form-urlencoded", "name=x", header("Sec-Fetch-Site", "cross-site"))
	if w.Code != http.StatusForbidden || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") {
		t.Errorf("表单被拦截应返回 403 HTML，得到 %d %s", w.Code, w.Header().Get("Content-Type"))
	}
}

// ---------- 受信任代理 ----------

func TestClientIP(t *testing.T) {
	cases := []struct {
		name    string
		trust   bool
		proxies []string
		remote  string
		realIP  string
		xff     string
		want    string
	}{
		{"默认信任本机", true, nil, "127.0.0.1:1", "198.51.100.1", "", "198.51.100.1"},
		{"默认信任 IPv6 本机", true, nil, "[::1]:1", "198.51.100.1", "", "198.51.100.1"},
		{"默认只有 XFF", true, nil, "127.0.0.1:1", "", "6.6.6.6, 198.51.100.1", "198.51.100.1"},
		{"默认不信任外部来源", true, nil, "203.0.113.9:1", "198.51.100.1", "198.51.100.1", "203.0.113.9"},
		{"关闭 trust_proxy", false, nil, "127.0.0.1:1", "198.51.100.1", "", "127.0.0.1"},
		{"无代理头", true, nil, "127.0.0.1:1", "", "", "127.0.0.1"},
		{"无效的代理头", true, nil, "127.0.0.1:1", "not-an-ip", "", "127.0.0.1"},
		{"自定义网段命中", true, []string{"172.17.0.0/16"}, "172.17.0.1:1", "", "198.51.100.1", "198.51.100.1"},
		{"自定义网段未命中", true, []string{"172.17.0.0/16"}, "10.0.0.1:1", "198.51.100.1", "198.51.100.1", "10.0.0.1"},
		{"自定义后不再默认信任本机", true, []string{"172.17.0.0/16"}, "127.0.0.1:1", "198.51.100.1", "", "127.0.0.1"},
		{"IPv4 映射地址", true, []string{"172.17.0.0/16"}, "[::ffff:172.17.0.1]:1", "", "198.51.100.1", "198.51.100.1"},
		{"单个 IP", true, []string{"10.0.0.5"}, "10.0.0.5:1", "198.51.100.1", "", "198.51.100.1"},
		{"多级代理跳过受信任地址", true, []string{"10.0.0.0/8", "192.0.2.0/24"}, "10.0.0.5:1", "192.0.2.8", "6.6.6.6, 198.51.100.1, 192.0.2.8", "198.51.100.1"},
		{"伪造的 X-Real-IP 不生效", true, []string{"192.0.2.0/24"}, "192.0.2.8:1", "6.6.6.6", "198.51.100.1", "198.51.100.1"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			proxies, err := parseTrustedProxies(c.proxies)
			if err != nil {
				t.Fatal(err)
			}
			a := &app{cfg: Config{TrustProxy: c.trust, TrustedProxies: c.proxies}, proxies: proxies}
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.RemoteAddr = c.remote
			if c.realIP != "" {
				r.Header.Set("X-Real-IP", c.realIP)
			}
			if c.xff != "" {
				r.Header.Set("X-Forwarded-For", c.xff)
			}
			if got := a.clientIP(r); got != c.want {
				t.Fatalf("得到 %s，应为 %s", got, c.want)
			}
		})
	}
	if _, err := parseTrustedProxies([]string{"not-a-cidr"}); err == nil {
		t.Fatal("无效的 CIDR 应报错")
	}
}

func TestTrustedProxiesSeparateRateLimits(t *testing.T) {
	_, h := newTestApp(t, func(c *Config) { c.TrustedProxies = []string{"172.17.0.0/16"}; c.Limits.ContactPerIPPerHour = 1 })
	for i := range 3 { // 同一个代理后面的不同访客各自计数
		ip := fmt.Sprintf("198.51.100.%d", i+1)
		if w := postJSON(h, "/api/contact", validContact(), from("172.17.0.1:9"), header("X-Forwarded-For", ip)); w.Code != http.StatusOK {
			t.Fatalf("访客 %s 应放行，得到 %d", ip, w.Code)
		}
	}
}

// ---------- 停机时等待通知 ----------

func TestShutdownWaitsForNotify(t *testing.T) {
	release, got := make(chan struct{}), make(chan struct{})
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-release
		close(got)
	}))
	defer hook.Close()
	a, h := newTestApp(t, func(c *Config) { c.Notify.WebhookURL = hook.URL })
	if w := postJSON(h, "/api/contact", validContact()); w.Code != http.StatusOK {
		t.Fatalf("得到 %d", w.Code)
	}
	short, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if err := a.waitNotify(short); err == nil {
		t.Fatal("通知未发完时应等到超时")
	}
	close(release)
	if err := a.waitNotify(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-got:
	default:
		t.Fatal("返回时通知应已送达")
	}
}

func TestOldConfigStillWorks(t *testing.T) {
	a, _ := newTestApp(t, func(c *Config) {
		// 旧版 config.json 没有 trusted_proxies
		if err := json.Unmarshal([]byte(`{"listen":"127.0.0.1:8080","trust_proxy":true}`), c); err != nil {
			t.Fatal(err)
		}
	})
	if len(a.proxies) != 2 {
		t.Fatalf("应默认信任两个回环网段，得到 %v", a.proxies)
	}
}

func quoteJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func TestTestFilesAreNotServed(t *testing.T) {
	_, h := newTestApp(t, nil)
	if w := do(h, http.MethodGet, "/static/js/rules.js", "", ""); w.Code != http.StatusOK {
		t.Fatalf("rules.js 应可访问，得到 %d", w.Code)
	}
	if w := do(h, http.MethodGet, "/static/js/rules.test.mjs", "", ""); w.Code != http.StatusNotFound {
		t.Fatalf("测试文件不应嵌入程序，得到 %d", w.Code)
	}
}

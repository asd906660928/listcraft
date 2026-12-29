package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// 测试用的假 Key，格式与官方一致。
const (
	claudeKey = "sk-ant-api03-VISITOR-claude-0123456789"
	openaiKey = "sk-proj-VISITOR-openai-0123456789"
	geminiKey = "AIzaVISITOR-gemini-0123456789012345"
	siteKey   = "sk-ant-api03-SITE-SECRET-0123456789"
)

var visitorKeys = map[string]string{provClaude: claudeKey, provOpenAI: openaiKey, provGemini: geminiKey}

// upstreamCall 记录模拟的上游收到的一次请求。
type upstreamCall struct {
	path   string
	query  string
	header http.Header
	body   map[string]any
}

type upstream struct {
	mu    sync.Mutex
	calls []upstreamCall
}

func (u *upstream) all() []upstreamCall {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]upstreamCall(nil), u.calls...)
}

func openaiReply(text string) string {
	return `{"id":"resp_1","status":"completed","model":"gpt-6.2-sol","output":[{"type":"reasoning","summary":[]},` +
		`{"type":"message","role":"assistant","content":[{"type":"output_text","text":` + quoteJSON(text) + `,"annotations":[]}]}],` +
		`"usage":{"input_tokens":900,"output_tokens":400}}`
}

func geminiReply(finish, text string) string {
	return `{"modelVersion":"gemini-3.8-flash","candidates":[{"finishReason":"` + finish + `","content":{"role":"model","parts":[` +
		`{"text":"thinking...","thought":true},{"text":` + quoteJSON(text) + `}]}}],` +
		`"usageMetadata":{"promptTokenCount":900,"candidatesTokenCount":300,"thoughtsTokenCount":100}}`
}

func providerReply(id, text string) string {
	switch id {
	case provOpenAI:
		return openaiReply(text)
	case provGemini:
		return geminiReply("STOP", text)
	}
	return aiMessage("end_turn", text)
}

// visitorApp 启动一个三家服务都指向模拟上游的站点。官方接口的 Key 检查照常生效。
func visitorApp(t *testing.T, handler http.HandlerFunc, edit func(*Config)) (*app, http.Handler, *upstream) {
	t.Helper()
	u := &upstream{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		c := upstreamCall{path: r.URL.Path, query: r.URL.RawQuery, header: r.Header.Clone()}
		json.Unmarshal(raw, &c.body)
		u.mu.Lock()
		u.calls = append(u.calls, c)
		u.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	a, h := newTestApp(t, func(c *Config) {
		c.AI.BaseURL, c.AI.OpenAIBaseURL, c.AI.GeminiBaseURL = srv.URL, srv.URL+"/v1", srv.URL
		if edit != nil {
			edit(c)
		}
	})
	return a, h, u
}

func visitorBody(provider, key string) map[string]any {
	return map[string]any{"mode": "generate", "product": "Desk Lamp", "features": "Dimmable", "provider": provider, "api_key": key}
}

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return &buf
}

func providerOfPath(p string) string {
	switch {
	case strings.HasSuffix(p, "/responses"):
		return provOpenAI
	case strings.HasSuffix(p, ":generateContent"):
		return provGemini
	}
	return provClaude
}

func TestVisitorKeyReachesChosenProvider(t *testing.T) {
	logs := captureLog(t)
	// 服务器环境里的凭证不能混进访客的请求
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-ENV-SECRET")
	t.Setenv("ANTHROPIC_AUTH_TOKEN", "ENV-TOKEN-SECRET")
	t.Setenv("OPENAI_API_KEY", "sk-ENV-SECRET")

	a, h, up := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, providerReply(providerOfPath(r.URL.Path), fullListing))
	}, func(c *Config) {
		c.AI.APIKey = siteKey
		c.AI.AccessCode = "SECRET-CODE"
		c.AI.PerIPPerHour = 1
		c.AI.DailyLimit = 1
	})

	for _, tc := range []struct{ id, path, header, value string }{
		{provClaude, "/v1/messages", "Authorization", "Bearer " + claudeKey},
		{provOpenAI, "/v1/responses", "Authorization", "Bearer " + openaiKey},
		{provGemini, "/v1beta/models/gemini-3.8-flash:generateContent", "X-Goog-Api-Key", geminiKey},
	} {
		t.Run(tc.id, func(t *testing.T) {
			before := len(up.all())
			for range 2 { // 超过站点额度也能继续用，且不需要访问码
				w := postJSON(h, "/api/ai", visitorBody(tc.id, "  "+visitorKeys[tc.id]+"\n"))
				if w.Code != 200 {
					t.Fatalf("状态码 %d：%s", w.Code, w.Body)
				}
				if res := decodeAI(t, w); res.Partial || !strings.Contains(res.Listing.Title, "Desk Lamp") {
					t.Errorf("结果不完整：%+v", res)
				}
				if strings.Contains(w.Body.String(), "VISITOR") {
					t.Error("返回内容里出现了 Key")
				}
			}
			calls := up.all()[before:]
			if len(calls) != 2 {
				t.Fatalf("上游收到 %d 次请求", len(calls))
			}
			c := calls[0]
			if c.path != tc.path || c.header.Get(tc.header) != tc.value {
				t.Errorf("路径 %s，%s=%q", c.path, tc.header, c.header.Get(tc.header))
			}
			if c.query != "" && strings.Contains(c.query, "VISITOR") {
				t.Error("Key 不应该出现在网址里")
			}
			sent := fmt.Sprint(c.header, c.body)
			for _, s := range []string{"SITE-SECRET", "ENV-SECRET", "ENV-TOKEN", "SECRET-CODE"} {
				if strings.Contains(sent, s) {
					t.Errorf("上游收到了不该有的凭证 %s", s)
				}
			}
			if strings.Contains(fmt.Sprint(c.body), "VISITOR") {
				t.Error("Key 不应该出现在请求正文里")
			}
		})
	}

	if daily, perIP := usage(a); daily != 0 || perIP != 0 {
		t.Errorf("访客自带 Key 占用了站点额度：daily=%d perIP=%d", daily, perIP)
	}
	if s := a.aiDaily.snapshot(); s.InputTokens != 0 || s.OutputTokens != 0 {
		t.Errorf("访客自带 Key 计入了站点的 Token：%+v", s)
	}
	if strings.Contains(logs.String(), "VISITOR") {
		t.Errorf("日志里出现了 Key：%s", logs)
	}
	filepath.WalkDir(a.cfg.DataDir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if b, _ := os.ReadFile(p); bytes.Contains(b, []byte("VISITOR")) {
				t.Errorf("%s 里出现了 Key", p)
			}
		}
		return nil
	})
}

func TestSiteKeyStillUsedWithoutProvider(t *testing.T) {
	a, h, up := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, aiMessage("end_turn", fullListing))
	}, func(c *Config) { c.AI.APIKey = siteKey })

	if w := postJSON(h, "/api/ai", aiBody); w.Code != 200 {
		t.Fatalf("状态码 %d：%s", w.Code, w.Body)
	}
	if got := up.all()[0].header.Get("Authorization"); got != "Bearer "+siteKey {
		t.Errorf("Authorization = %q", got)
	}
	if daily, perIP := usage(a); daily != 1 || perIP != 1 {
		t.Errorf("站点额度没有计数：daily=%d perIP=%d", daily, perIP)
	}

	// 选了自己的服务商却没填 Key：不能悄悄改用站点的额度
	w := postJSON(h, "/api/ai", visitorBody(provOpenAI, ""))
	if m := decode(t, w); w.Code != 400 || m["field"] != "api_key" {
		t.Errorf("状态码 %d：%v", w.Code, m)
	}
	if len(up.all()) != 1 {
		t.Error("没填 Key 时不应该请求上游")
	}
}

// 发给各家的请求要符合它们的结构化输出格式。
func TestProviderPayloads(t *testing.T) {
	_, h, up := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, providerReply(providerOfPath(r.URL.Path), fullListing))
	}, nil)
	postJSON(h, "/api/ai", visitorBody(provOpenAI, openaiKey))
	postJSON(h, "/api/ai", visitorBody(provGemini, geminiKey))
	calls := up.all()

	oa := calls[0].body
	format := oa["text"].(map[string]any)["format"].(map[string]any)
	if oa["model"] != "gpt-6.2-sol" || oa["store"] != false || oa["max_output_tokens"] != 16000.0 ||
		format["type"] != "json_schema" || format["strict"] != true || format["name"] == "" || format["schema"] == nil {
		t.Errorf("OpenAI 请求不正确：%v", oa)
	}
	if !strings.Contains(oa["input"].(string), "Desk Lamp") || oa["instructions"] != systemPrompt {
		t.Error("OpenAI 请求缺少资料或系统提示词")
	}

	ge := calls[1].body
	gen := ge["generationConfig"].(map[string]any)
	if gen["responseMimeType"] != "application/json" || gen["responseJsonSchema"] == nil || gen["maxOutputTokens"] != 16000.0 {
		t.Errorf("Gemini 请求不正确：%v", gen)
	}
	if s := fmt.Sprint(ge["contents"]); !strings.Contains(s, "Desk Lamp") || !strings.Contains(fmt.Sprint(ge["systemInstruction"]), "Amazon product listings") {
		t.Error("Gemini 请求缺少资料或系统提示词")
	}
}

func TestVisitorKeyRejectedBeforeUpstream(t *testing.T) {
	// 不改地址，按官方接口检查；这些请求都在发出之前被拦下
	_, h := newTestApp(t, nil)
	for _, tc := range []struct{ name, provider, key, field, want string }{
		{"没填 Key", provClaude, "", "api_key", "请先填写你自己的 Claude API Key"},
		{"没选服务商也没填", "", "", "api_key", "请先填写"},
		{"Claude 的 Key 选成了 GPT", provOpenAI, claudeKey, "api_key", "改选为 Claude"},
		{"GPT 的 Key 选成了 Claude", provClaude, openaiKey, "api_key", "改选为 GPT"},
		{"GPT 的 Key 选成了 Gemini", provGemini, openaiKey, "api_key", "改选为 GPT"},
		{"Gemini 的 Key 选成了 GPT", provOpenAI, geminiKey, "api_key", "改选为 Gemini"},
		{"新版 Gemini Key 选成了 Claude", provClaude, "AQ.Ab8RN6-0123456789abcdef", "api_key", "改选为 Gemini"},
		{"Key 不完整", provClaude, "sk-ant-abc", "api_key", "以 sk-ant- 开头"},
		{"不是 Key", provOpenAI, "my password is hunter2 hunter2", "api_key", "以 sk- 开头"},
		{"带换行，企图注入请求头", provGemini, "AIza0123456789012345\r\nX-Evil: 1", "api_key", "格式不正确"},
		{"超长", provGemini, "AIza" + strings.Repeat("a", 400), "api_key", "格式不正确"},
		{"没有这个服务商", "mistral", claudeKey, "provider", "不提供这个 AI 服务"},
	} {
		w := postJSON(h, "/api/ai", visitorBody(tc.provider, tc.key))
		m := decode(t, w)
		if w.Code != 400 || m["field"] != tc.field || !strings.Contains(m["error"].(string), tc.want) {
			t.Errorf("%s：%d %v", tc.name, w.Code, m)
		}
	}
}

func TestOfficialKeyFormats(t *testing.T) {
	all := defaultConfig().aiProviders()
	if len(all) != 3 {
		t.Fatalf("默认应提供 3 家服务，实际 %d", len(all))
	}
	for _, p := range all {
		if !p.Official || p.KeysURL == "" {
			t.Errorf("%s 默认应使用官方接口：%+v", p.ID, p)
		}
		if msg := (visitorKey{p, visitorKeys[p.ID]}).check(all); msg != "" {
			t.Errorf("%s 的有效格式被拒绝：%s", p.ID, msg)
		}
	}
	if msg := (visitorKey{all[2], "AQ.Ab8RN6-0123456789abcdef"}).check(all); msg != "" {
		t.Errorf("新版 Gemini Key 被拒绝：%s", msg)
	}
	// 中转地址不限制前缀
	cfg := defaultConfig()
	cfg.AI.OpenAIBaseURL = "https://relay.example.com/v1/"
	relay := cfg.aiProviders()[1]
	if relay.Official || relay.KeysURL != "" || relay.Host != "relay.example.com" || relay.base != "https://relay.example.com/v1" {
		t.Errorf("中转地址识别错误：%+v", relay)
	}
	if msg := (visitorKey{relay, "relay-token-123"}).check(all); msg != "" {
		t.Errorf("中转 Key 被拒绝：%s", msg)
	}
}

func TestVisitorErrorMessages(t *testing.T) {
	const (
		oaErr = `{"error":{"message":"%s","type":"%s","param":null,"code":"%s"}}`
		geErr = `{"error":{"code":%d,"message":"%s","status":"%s","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"%s"}]}}`
		clErr = `{"type":"error","error":{"type":"%s","message":"%s"}}`
	)
	// 用例共用一个站点，每次只换模拟的回复；请求是同步的，不会同时读写
	var status int
	var body string
	_, h, _ := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After-Ms", "1")
		w.Header().Set("Location", "/elsewhere")
		w.WriteHeader(status)
		io.WriteString(w, body)
	}, nil)
	for _, tc := range []struct {
		name, provider string
		status         int
		body           string
		wantStatus     int
		wantField      string
		want           string
	}{
		{"Claude 无效", provClaude, 401, fmt.Sprintf(clErr, "authentication_error", "invalid x-api-key"), 403, "api_key", "Claude 的 API Key 无效"},
		{"Claude 余额不足", provClaude, 400, fmt.Sprintf(clErr, "invalid_request_error", "Your credit balance is too low"), 402, "", "Anthropic 账户余额"},
		{"Claude 没有模型权限", provClaude, 404, fmt.Sprintf(clErr, "not_found_error", "model"), 502, "", "不能使用模型 claude-opus-5-5"},
		{"GPT 无效", provOpenAI, 401, fmt.Sprintf(oaErr, "Incorrect API key provided: "+openaiKey, "invalid_request_error", "invalid_api_key"), 403, "api_key", "GPT 的 API Key 无效"},
		{"GPT 余额不足", provOpenAI, 429, fmt.Sprintf(oaErr, "You exceeded your current quota", "insufficient_quota", "insufficient_quota"), 402, "", "OpenAI 账户余额"},
		{"GPT 限流", provOpenAI, 429, fmt.Sprintf(oaErr, "Rate limit reached", "requests", "rate_limit_exceeded"), 429, "", "请求过于频繁"},
		{"GPT 地区不支持", provOpenAI, 403, fmt.Sprintf(oaErr, "Country not supported", "request_forbidden", "unsupported_country_region_territory"), 502, "", "所在的地区"},
		{"GPT 没有模型权限", provOpenAI, 403, fmt.Sprintf(oaErr, "Project does not have access", "invalid_request_error", "model_not_found"), 502, "", "不能使用模型 gpt-6.2-sol"},
		{"Gemini 无效", provGemini, 400, fmt.Sprintf(geErr, 400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT", "API_KEY_INVALID"), 403, "api_key", "Gemini 的 API Key 无效"},
		{"Gemini 地区不支持", provGemini, 400, fmt.Sprintf(geErr, 400, "User location is not supported for the API use.", "FAILED_PRECONDITION", ""), 502, "", "所在的地区"},
		{"Gemini 额度用完", provGemini, 429, fmt.Sprintf(geErr, 429, "Quota exceeded", "RESOURCE_EXHAUSTED", ""), 429, "", "Google 账户"},
		{"Gemini 参数错误", provGemini, 400, fmt.Sprintf(geErr, 400, "Unknown name", "INVALID_ARGUMENT", ""), 502, "", "拒绝了请求参数"},
		{"Gemini 繁忙", provGemini, 503, fmt.Sprintf(geErr, 503, "overloaded", "UNAVAILABLE", ""), 503, "", "暂时繁忙"},
		{"返回的不是 JSON", provOpenAI, 502, "<html>bad gateway " + openaiKey + "</html>", 502, "", "出现错误"},
		{"重定向不跟随", provGemini, 302, "", 502, "", "出现错误"},
		{"回显了 Key 的其他错误", provGemini, 403, fmt.Sprintf(geErr, 403, "denied for "+geminiKey, "PERMISSION_DENIED", ""), 403, "", "拒绝了请求"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs := captureLog(t)
			status, body = tc.status, tc.body
			w := postJSON(h, "/api/ai", visitorBody(tc.provider, visitorKeys[tc.provider]))
			m := decode(t, w)
			field, _ := m["field"].(string)
			if w.Code != tc.wantStatus || field != tc.wantField || !strings.Contains(m["error"].(string), tc.want) {
				t.Errorf("得到 %d %v", w.Code, m)
			}
			if s := logs.String() + w.Body.String(); strings.Contains(s, "VISITOR") {
				t.Errorf("日志或返回内容里出现了 Key：%s", s)
			}
		})
	}
}

func TestProviderRefusalAndTruncation(t *testing.T) {
	var reply string
	_, h, _ := visitorApp(t, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, reply) }, nil)
	for _, tc := range []struct {
		name, provider, reply string
		want                  int
	}{
		{"GPT 拒答", provOpenAI, `{"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"no"}]}]}`, 422},
		{"GPT 内容过滤", provOpenAI, `{"status":"incomplete","incomplete_details":{"reason":"content_filter"},"output":[]}`, 422},
		{"GPT 截断", provOpenAI, `{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","content":[{"type":"output_text","text":"{\"title\":"}]}]}`, 502},
		{"GPT 处理失败", provOpenAI, `{"status":"failed","error":{"code":"server_error","message":"boom"},"output":[]}`, 502},
		{"Gemini 拦截输入", provGemini, `{"promptFeedback":{"blockReason":"SAFETY"}}`, 422},
		{"Gemini 拦截输出", provGemini, geminiReply("SAFETY", ""), 422},
		{"Gemini 截断", provGemini, geminiReply("MAX_TOKENS", `{"title":`), 502},
		{"Gemini 没有结果", provGemini, `{}`, 502},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reply = tc.reply
			w := postJSON(h, "/api/ai", visitorBody(tc.provider, visitorKeys[tc.provider]))
			if m := decode(t, w); w.Code != tc.want || m["error"] == "" {
				t.Errorf("得到 %d %v", w.Code, m)
			}
		})
	}
}

func TestVisitorKeyLockout(t *testing.T) {
	_, h, up := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		io.WriteString(w, `{"error":{"message":"bad","code":"invalid_api_key"}}`)
	}, nil)
	for i := range 10 {
		if w := postJSON(h, "/api/ai", visitorBody(provOpenAI, fmt.Sprintf("%s%d", openaiKey, i))); w.Code != 403 {
			t.Fatalf("第 %d 次：%d", i+1, w.Code)
		}
	}
	// 换一家也不放行，否则可以轮流试探
	for _, id := range []string{provOpenAI, provClaude, provGemini} {
		if w := postJSON(h, "/api/ai", visitorBody(id, visitorKeys[id])); w.Code != 429 {
			t.Errorf("%s 没有被锁定：%d", id, w.Code)
		}
	}
	if n := len(up.all()); n != 10 {
		t.Errorf("锁定后仍请求了上游：%d 次", n)
	}
	if w := postJSON(h, "/api/ai", visitorBody(provOpenAI, openaiKey), from("198.51.100.7:1")); w.Code != 403 {
		t.Errorf("其他 IP 不应受影响：%d", w.Code)
	}
}

func TestVisitorRateLimit(t *testing.T) {
	_, h, _ := visitorApp(t, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, openaiReply(fullListing)) },
		func(c *Config) { c.AI.UserKeyPerIPPerHour = 2 })
	for i, want := range []int{200, 200, 429} {
		if w := postJSON(h, "/api/ai", visitorBody(provOpenAI, openaiKey)); w.Code != want {
			t.Errorf("第 %d 次：%d，应为 %d", i+1, w.Code, want)
		}
	}
}

func TestUserKeyDisabled(t *testing.T) {
	off := false
	// 没有站点 Key，又不允许自带：完全没有 AI 功能，与旧版本不配置 Key 时一致
	a, h := newTestApp(t, func(c *Config) { c.AI.UserKey = &off })
	if a.cfg.AIEnabled() {
		t.Error("AI 应该是关闭的")
	}
	if w := postJSON(h, "/api/ai", visitorBody(provClaude, claudeKey)); w.Code != 503 {
		t.Errorf("状态码 %d", w.Code)
	}
	for _, p := range []string{"/", "/generate", "/optimize", "/support", "/privacy", "/terms"} {
		if body := do(h, "GET", p, "", "").Body.String(); strings.Contains(body, "API Key") || strings.Contains(body, `name="api_key"`) {
			t.Errorf("%s 不应提到 API Key", p)
		}
	}

	// 有站点 Key：拒绝访客的 Key，也不会把它发出去
	_, h2, up := visitorApp(t, func(w http.ResponseWriter, r *http.Request) {}, func(c *Config) { c.AI.APIKey, c.AI.UserKey = siteKey, &off })
	if w := postJSON(h2, "/api/ai", visitorBody(provClaude, claudeKey)); w.Code != 400 {
		t.Errorf("状态码 %d", w.Code)
	}
	if len(up.all()) != 0 {
		t.Error("不应请求上游")
	}
}

func TestProviderCanBeHidden(t *testing.T) {
	_, h := newTestApp(t, func(c *Config) { c.AI.OpenAIModel = "" })
	page := do(h, "GET", "/generate", "", "").Body.String()
	if strings.Contains(page, `value="openai"`) || !strings.Contains(page, `value="gemini"`) {
		t.Error("模型名留空的服务商应该隐藏，其余保留")
	}
	if w := postJSON(h, "/api/ai", visitorBody(provOpenAI, openaiKey)); w.Code != 400 {
		t.Errorf("隐藏的服务商仍可调用：%d", w.Code)
	}
}

func TestKeyFieldsInPages(t *testing.T) {
	for _, tc := range []struct {
		name            string
		site            string
		code            string
		siteOption, acc bool
	}{
		{"只有访客 Key", "", "", false, false},
		{"没有站点 Key 时访问码不起作用", "", "c", false, false},
		{"站点 Key 和访客 Key", siteKey, "", true, false},
		{"加上访问码", siteKey, "c", true, true},
	} {
		_, h := newTestApp(t, func(c *Config) { c.AI.APIKey, c.AI.AccessCode = tc.site, tc.code })
		for _, p := range []string{"/generate", "/optimize"} {
			body := do(h, "GET", p, "", "").Body.String()
			if strings.Count(body, `name="api_key"`) != 1 || !strings.Contains(body, `type="password"`) {
				t.Errorf("%s %s：应有一个 Key 输入框", tc.name, p)
			}
			if got := strings.Contains(body, "使用本站额度</option>"); got != tc.siteOption {
				t.Errorf("%s %s：本站额度选项 = %v", tc.name, p, got)
			}
			if got := strings.Contains(body, `name="code"`); got != tc.acc {
				t.Errorf("%s %s：访问码输入框 = %v", tc.name, p, got)
			}
			if strings.Contains(body, "SITE-SECRET") {
				t.Errorf("%s %s：页面泄露了站点 Key", tc.name, p)
			}
		}
	}
}

package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"math"
	"net"
	"net/http"
	"net/mail"
	"net/netip"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

type apiError struct {
	Error string `json:"error"`
	Field string `json:"field,omitempty"`
}

func isJSONRequest(r *http.Request) bool {
	return strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")
}

// clientIP 返回访客 IP。只有请求来自受信任的代理时才相信代理头，否则用连接的来源地址。
func (a *app) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	remote, err := netip.ParseAddr(host)
	if err != nil || !a.cfg.TrustProxy || !a.isProxy(remote) {
		return host
	}
	realIP, hasReal := parseHeaderIP(r.Header.Get("X-Real-IP"))
	// 默认配置（本机 Nginx）：X-Real-IP 由 Nginx 覆盖写入，优先采用。
	// 自定义了 trusted_proxies 时可能有多级代理，而有的代理（如 Cloudflare）会原样转发访客自带的
	// X-Real-IP，所以改为以 X-Forwarded-For 为准。
	if hasReal && len(a.cfg.TrustedProxies) == 0 {
		return realIP.String()
	}
	if ip, ok := a.forwardedIP(r.Header.Values("X-Forwarded-For")); ok {
		return ip.String()
	}
	if hasReal {
		return realIP.String()
	}
	return host
}

func (a *app) isProxy(ip netip.Addr) bool {
	ip = ip.Unmap()
	for _, p := range a.proxies {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// forwardedIP 从右往左跳过受信任的代理，返回第一个不受信任的地址；更左边的内容可能是访客伪造的。
func (a *app) forwardedIP(headers []string) (netip.Addr, bool) {
	parts := strings.Split(strings.Join(headers, ","), ",")
	var last netip.Addr
	for i := len(parts) - 1; i >= 0; i-- {
		ip, ok := parseHeaderIP(parts[i])
		if !ok {
			break
		}
		last = ip
		if !a.isProxy(ip) {
			break
		}
	}
	return last, last.IsValid()
}

func parseHeaderIP(s string) (netip.Addr, bool) {
	s = strings.TrimSpace(s)
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return ap.Addr().Unmap(), true
	}
	ip, err := netip.ParseAddr(s)
	return ip.Unmap(), err == nil
}

func waitText(d time.Duration) string {
	m := int(math.Ceil(d.Minutes()))
	if m < 1 {
		m = 1
	}
	return strconv.Itoa(m) + " 分钟"
}

// ---------- 留言 ----------

var topics = map[string]bool{"使用问题": true, "功能建议": true, "AI 生成额度": true, "商务合作": true, "其他": true}

type contactInput struct {
	Name    string `json:"name"`
	Email   string `json:"email"`
	WeChat  string `json:"wechat"`
	Topic   string `json:"topic"`
	Message string `json:"message"`
	Website string `json:"website"` // 蜜罐字段，真人看不到

	ElapsedMS int64 `json:"elapsed_ms"` // 打开表单到提交的时长（毫秒），由浏览器自己计算，与时钟是否准确无关
	TS        int64 `json:"ts"`         // 旧版页面：表单打开时刻（毫秒时间戳）
}

const minFillTime = 2 * time.Second

// tooFast 判断是否提交得过快。没有任何时长信息时（例如禁用 JavaScript）放行；
// 旧版页面的时间戳晚于服务器时间，说明访客电脑的时钟偏快，也放行。
func (in contactInput) tooFast(now time.Time) bool {
	if in.ElapsedMS > 0 {
		return in.ElapsedMS < minFillTime.Milliseconds()
	}
	if in.TS > 0 {
		d := now.Sub(time.UnixMilli(in.TS))
		return d >= 0 && d < minFillTime
	}
	return false
}

func (a *app) handleContact(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	isJSON := isJSONRequest(r)

	var in contactInput
	if isJSON {
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			writeJSON(w, http.StatusBadRequest, apiError{Error: "提交的内容无法识别，请刷新页面后重试。"})
			return
		}
	} else {
		if err := r.ParseForm(); err != nil {
			a.contactFormResult(w, http.StatusBadRequest, "提交的内容过长或格式不正确。")
			return
		}
		in = contactInput{
			Name: r.PostFormValue("name"), Email: r.PostFormValue("email"), WeChat: r.PostFormValue("wechat"),
			Topic: r.PostFormValue("topic"), Message: r.PostFormValue("message"), Website: r.PostFormValue("website"),
		}
		in.ElapsedMS, _ = strconv.ParseInt(r.PostFormValue("elapsed_ms"), 10, 64)
		in.TS, _ = strconv.ParseInt(r.PostFormValue("ts"), 10, 64)
	}

	fail := func(status int, field, msg string) {
		if isJSON {
			writeJSON(w, status, apiError{Error: msg, Field: field})
		} else {
			a.contactFormResult(w, status, msg)
		}
	}
	succeed := func(id string) {
		if isJSON {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		} else {
			http.Redirect(w, r, "/support#sent", http.StatusSeeOther)
		}
	}

	ip := a.clientIP(r)
	// 疑似机器人的提交一律明确报错：不保存，也绝不返回留言编号，
	// 这样即使误判了真人，对方也知道没有发送成功。
	if in.Website != "" {
		fail(http.StatusBadRequest, "", "提交没有通过验证，留言未保存。请刷新页面后重试，或直接发邮件联系我们。")
		return
	}
	if in.tooFast(time.Now()) {
		fail(http.StatusBadRequest, "", "提交过快，请确认内容后稍候再点发送。")
		return
	}

	in.Name = strings.TrimSpace(in.Name)
	in.Email = strings.TrimSpace(in.Email)
	in.WeChat = strings.TrimSpace(in.WeChat)
	in.Message = strings.TrimSpace(in.Message)
	if !topics[in.Topic] {
		in.Topic = "其他"
	}
	switch {
	case in.Name == "" || utf8.RuneCountInString(in.Name) > 40:
		fail(http.StatusBadRequest, "name", "请填写称呼（40 字以内）。")
		return
	case in.Email == "" && in.WeChat == "":
		fail(http.StatusBadRequest, "email", "请至少留下邮箱或微信，方便我们回复你。")
		return
	case in.Email != "" && !validEmail(in.Email):
		fail(http.StatusBadRequest, "email", "邮箱格式不正确，请检查后重新填写。")
		return
	case utf8.RuneCountInString(in.WeChat) > 60:
		fail(http.StatusBadRequest, "wechat", "微信号过长，请检查后重新填写。")
		return
	case utf8.RuneCountInString(in.Message) < 10:
		fail(http.StatusBadRequest, "message", "请把问题描述得具体一些（至少 10 个字）。")
		return
	case utf8.RuneCountInString(in.Message) > 3000:
		fail(http.StatusBadRequest, "message", "内容超过 3000 字，请精简后再提交。")
		return
	}
	// 只有通过校验的提交才计入频率限制，填错几次不会被锁住
	if ok, wait := a.contactLimit.allow(ip); !ok {
		fail(http.StatusTooManyRequests, "", "提交次数过多，请 "+waitText(wait)+"后再试，或直接发邮件联系我们。")
		return
	}

	ua := r.UserAgent()
	if len(ua) > 200 {
		ua = ua[:200]
	}
	m := Message{ID: newID(), Time: time.Now(), IP: ip, UA: ua, Name: in.Name, Email: in.Email,
		WeChat: in.WeChat, Topic: in.Topic, Content: in.Message}
	if err := a.store.add(m); err != nil {
		log.Printf("contact: store: %v", err)
		msg := "留言暂时无法保存，请改用邮件或微信联系我们。"
		fail(http.StatusServiceUnavailable, "", msg)
		return
	}
	log.Printf("contact: new message %s from %s", m.ID, ip)
	a.notifyWG.Go(func() { a.notifier.send(a.cfg.SiteName, m) })
	succeed(m.ID)
}

// contactFormResult 用于浏览器禁用 JavaScript 时的普通表单提交。样式全部来自 app.css，不使用内联样式。
func (a *app) contactFormResult(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>提交未成功</title>
<link rel="stylesheet" href="/static/css/app.css?v=%s">
</head>
<body>
<main class="notfound"><div class="wrap">
<h1>提交未成功</h1>
<p>%s<br>按浏览器的“后退”可以回到刚才填写的内容。</p>
<div class="hero-actions"><a class="btn btn-primary" href="/support#contact">返回支持中心</a></div>
</div></main>
</body>
</html>
`, a.site.versions["css/app.css"], html.EscapeString(msg))
}

func validEmail(s string) bool {
	if len(s) > 120 || strings.Count(s, "@") != 1 || strings.ContainsAny(s, " \t\r\n<>\",;()") {
		return false
	}
	addr, err := mail.ParseAddress(s)
	if err != nil || addr.Address != s {
		return false
	}
	labels := strings.Split(s[strings.Index(s, "@")+1:], ".")
	if len(labels) < 2 {
		return false
	}
	for _, l := range labels {
		if l == "" || strings.HasPrefix(l, "-") || strings.HasSuffix(l, "-") {
			return false
		}
		for _, c := range l {
			if c != '-' && !unicode.IsLetter(c) && !unicode.IsDigit(c) {
				return false
			}
		}
	}
	tld := labels[len(labels)-1]
	return utf8.RuneCountInString(tld) >= 2 && strings.ContainsFunc(tld, unicode.IsLetter)
}

// ---------- AI 生成 / 改写 ----------

// aiResponse 是 /api/ai 的成功响应。Partial 为 true 时，MissingFields 列出模型没有写全的字段。
type aiResponse struct {
	Listing       *Listing `json:"listing"`
	Partial       bool     `json:"partial"`
	MissingFields []string `json:"missing_fields,omitempty"`
}

func (a *app) handleAI(w http.ResponseWriter, r *http.Request) {
	if a.ai == nil {
		writeJSON(w, http.StatusServiceUnavailable, apiError{Error: "本站暂未开启 AI 生成，请使用模板生成。"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req aiRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "提交的内容无法识别或过长，请精简后重试。"})
		return
	}
	req.clamp()

	switch req.Mode {
	case "generate":
		if strings.TrimSpace(req.Product) == "" && strings.TrimSpace(req.Features) == "" {
			writeJSON(w, http.StatusBadRequest, apiError{Error: "请至少填写产品名称或产品卖点。", Field: "product"})
			return
		}
	case "rewrite":
		if strings.TrimSpace(req.Title) == "" && len(req.Bullets) == 0 {
			writeJSON(w, http.StatusBadRequest, apiError{Error: "请先粘贴需要改写的标题或五点描述。", Field: "title"})
			return
		}
	default:
		writeJSON(w, http.StatusBadRequest, apiError{Error: "未知的操作类型。"})
		return
	}

	ip := a.clientIP(r)
	key := strings.TrimSpace(req.APIKey)
	req.APIKey = ""
	if key == "" && req.Provider == "" && a.cfg.SiteKey() {
		a.aiWithSiteKey(w, r, ip, req)
		return
	}
	a.aiWithUserKey(w, r, ip, key, req)
}

// aiWithUserKey 用访客自己的 Key 调用，费用由访客承担：不需要访问码，不占用站点额度，也不计入站点的用量统计。
func (a *app) aiWithUserKey(w http.ResponseWriter, r *http.Request, ip, key string, req aiRequest) {
	if !a.cfg.UserKeyAllowed() {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "本站没有开放使用自己的 API Key，请刷新页面后重试。"})
		return
	}
	providers := a.cfg.aiProviders()
	i := slices.IndexFunc(providers, func(p aiProvider) bool { return p.ID == req.Provider || req.Provider == "" })
	if i < 0 {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "本站不提供这个 AI 服务，请刷新页面后重新选择。", Field: "provider"})
		return
	}
	if key == "" {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "请先填写你自己的 " + providers[i].Name + " API Key。", Field: "api_key"})
		return
	}
	// 防止有人借本站批量试探 Key 是否有效
	if blocked, wait := a.aiKeyLimit.blocked(ip); blocked {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "API Key 错误次数过多，请 " + waitText(wait) + "后再试。", Field: "api_key"})
		return
	}
	visitor := &visitorKey{provider: providers[i], key: key}
	if msg := visitor.check(providers); msg != "" {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msg, Field: "api_key"})
		return
	}
	if ok, wait := a.aiUserLimit.allow(ip); !ok {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "提交过于频繁，请 " + waitText(wait) + "后再试。"})
		return
	}
	listing, _, err := a.callAI(r, visitor, req)
	var ue *userError
	if errors.As(err, &ue) && ue.field == "api_key" {
		a.aiKeyLimit.record(ip)
	}
	writeAIResult(w, listing, err)
}

// aiWithSiteKey 用站点的 Key 调用，费用由站点承担，受访问码和次数限制。
func (a *app) aiWithSiteKey(w http.ResponseWriter, r *http.Request, ip string, req aiRequest) {
	if code := a.cfg.AI.AccessCode; code != "" {
		if blocked, wait := a.aiCodeLimit.blocked(ip); blocked {
			writeJSON(w, http.StatusTooManyRequests, apiError{Error: "访问码错误次数过多，请 " + waitText(wait) + "后再试。", Field: "code"})
			return
		}
		if subtle.ConstantTimeCompare([]byte(strings.TrimSpace(req.Code)), []byte(code)) != 1 {
			a.aiCodeLimit.record(ip)
			writeJSON(w, http.StatusForbidden, apiError{Error: "访问码不正确。没有访问码？可以在支持页面联系我们获取。", Field: "code"})
			return
		}
	}

	if ok, wait := a.aiLimit.allow(ip); !ok {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "AI 生成次数已达每小时上限，请 " + waitText(wait) + "后再试。模板生成不受限制。"})
		return
	}
	day, ok := a.aiDaily.take(a.cfg.AI.DailyLimit)
	if !ok {
		a.aiLimit.refund(ip) // 没有实际调用，不占用个人额度
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "今日全站 AI 额度已用完，明天 0 点（北京时间）恢复。模板生成不受限制。"})
		return
	}

	listing, used, err := a.callAI(r, nil, req)
	a.aiDaily.record(used, err != nil) // 失败的调用也可能已经消耗了 Token
	// 模型因内容拒答（422）时照常计数，避免反复提交违规内容；其余失败不是用户的问题，退还额度
	var ue *userError
	if err != nil && !(errors.As(err, &ue) && ue.status == http.StatusUnprocessableEntity) {
		a.aiDaily.refund(day)
		a.aiLimit.refund(ip)
	}
	writeAIResult(w, listing, err)
}

func (a *app) callAI(r *http.Request, visitor *visitorKey, req aiRequest) (*Listing, aiUsage, error) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(a.cfg.AI.TimeoutSec)*time.Second)
	defer cancel()
	return a.ai.run(ctx, visitor, req)
}

func writeAIResult(w http.ResponseWriter, listing *Listing, err error) {
	var ue *userError
	switch {
	case err == nil:
		missing := listing.missing()
		writeJSON(w, http.StatusOK, aiResponse{Listing: listing, Partial: len(missing) > 0, MissingFields: missing})
	case errors.As(err, &ue):
		writeJSON(w, ue.status, apiError{Error: ue.msg, Field: ue.field})
	case errors.Is(err, context.Canceled):
		// 用户已离开页面
	default:
		writeJSON(w, http.StatusBadGateway, apiError{Error: "AI 服务暂时不可用，请稍后再试。"})
	}
}

func (a *app) adminAuthorized(w http.ResponseWriter, r *http.Request) bool {
	if a.cfg.AdminToken == "" {
		writeJSON(w, http.StatusNotFound, apiError{Error: "管理后台未开启：请在环境变量 ADMIN_TOKEN 中设置口令。"})
		return false
	}
	ip := a.clientIP(r)
	// 先看是否已锁定：锁定期间不再比较口令，猜对了也不放行
	if blocked, wait := a.adminLimit.blocked(ip); blocked {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "口令错误次数过多，请 " + waitText(wait) + "后再试。"})
		return false
	}
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if subtle.ConstantTimeCompare([]byte(tok), []byte(a.cfg.AdminToken)) == 1 {
		return true
	}
	a.adminLimit.record(ip)
	writeJSON(w, http.StatusUnauthorized, apiError{Error: "口令不正确。"})
	return false
}

func (a *app) handleAdminMessages(w http.ResponseWriter, r *http.Request) {
	if !a.adminAuthorized(w, r) {
		return
	}
	n, _ := strconv.Atoi(r.URL.Query().Get("n"))
	if n <= 0 || n > 500 {
		n = 100
	}
	msgs, size, err := a.store.recent(n)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, apiError{Error: "读取留言失败：" + err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs, "file_bytes": size})
}

func (a *app) handleAdminStats(w http.ResponseWriter, r *http.Request) {
	if !a.adminAuthorized(w, r) {
		return
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	ai := a.aiDaily.snapshot()
	var fileBytes int64
	if fi, err := os.Stat(a.store.path); err == nil {
		fileBytes = fi.Size()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":          version,
		"uptime_sec":       int(time.Since(a.started).Seconds()),
		"go_heap_mb":       float64(ms.HeapAlloc) / (1 << 20),
		"go_sys_mb":        float64(ms.Sys) / (1 << 20),
		"goroutines":       runtime.NumGoroutine(),
		"ai_enabled":       a.ai != nil,
		"ai_model":         a.cfg.AI.Model,
		"ai_site_key":      a.cfg.SiteKey(),
		"ai_user_key":      a.cfg.UserKeyAllowed(),
		"ai_day":           ai.Day,
		"ai_used_today":    ai.Requests,
		"ai_daily_cap":     a.cfg.AI.DailyLimit,
		"ai_input_tokens":  ai.InputTokens,
		"ai_output_tokens": ai.OutputTokens,
		"ai_errors":        ai.Errors,
		"message_bytes":    fileBytes,
		"notify":           a.notifier.enabled(),
	})
}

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
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"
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

// clientIP 只在请求来自本机反向代理时才相信代理头。
func (a *app) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if a.cfg.TrustProxy {
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			if v := strings.TrimSpace(r.Header.Get("X-Real-IP")); v != "" {
				return v
			}
			if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
				parts := strings.Split(xff, ",")
				return strings.TrimSpace(parts[len(parts)-1])
			}
		}
	}
	return host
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
	TS      int64  `json:"ts"`      // 表单打开时间（毫秒）
}

func (a *app) handleContact(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	isJSON := strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")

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
	// 机器人：填了蜜罐字段，或打开表单不到 2 秒就提交。假装成功，不保存。
	if in.Website != "" || (in.TS > 0 && time.Since(time.UnixMilli(in.TS)) < 2*time.Second) {
		succeed(newID())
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
	go a.notifier.send(a.cfg.SiteName, m)
	succeed(m.ID)
}

// contactFormResult 用于浏览器禁用 JavaScript 时的普通表单提交。
func (a *app) contactFormResult(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">`+
		`<title>提交未成功</title><p style="font:17px/1.6 system-ui;max-width:32em;margin:15vh auto;padding:0 20px">`+
		`提交未成功：%s<br><a href="/support#contact">返回修改</a></p>`, html.EscapeString(msg))
}

func validEmail(s string) bool {
	if len(s) > 120 || strings.ContainsAny(s, " \t\r\n<>\",;") {
		return false
	}
	at := strings.LastIndex(s, "@")
	if at < 1 {
		return false
	}
	domain := s[at+1:]
	dot := strings.LastIndex(domain, ".")
	return dot > 0 && dot < len(domain)-2
}

// ---------- AI 生成 / 改写 ----------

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

	if code := a.cfg.AI.AccessCode; code != "" {
		if subtle.ConstantTimeCompare([]byte(strings.TrimSpace(req.Code)), []byte(code)) != 1 {
			writeJSON(w, http.StatusForbidden, apiError{Error: "访问码不正确。没有访问码？可以在支持页面联系我们获取。", Field: "code"})
			return
		}
	}

	ip := a.clientIP(r)
	if ok, wait := a.aiLimit.allow(ip); !ok {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "AI 生成次数已达每小时上限，请 " + waitText(wait) + "后再试。模板生成不受限制。"})
		return
	}
	if !a.aiDaily.take(a.cfg.AI.DailyLimit) {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "今日全站 AI 额度已用完，明天 0 点（北京时间）恢复。模板生成不受限制。"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(a.cfg.AI.TimeoutSec)*time.Second)
	defer cancel()
	listing, err := a.ai.run(ctx, req)
	if err != nil {
		a.aiDaily.refund()
		var ue *userError
		if errors.As(err, &ue) {
			writeJSON(w, ue.status, apiError{Error: ue.msg})
			return
		}
		if errors.Is(err, context.Canceled) {
			return // 用户已离开页面
		}
		writeJSON(w, http.StatusBadGateway, apiError{Error: "AI 服务暂时不可用，请稍后再试。"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"listing": listing})
}

// ---------- 管理后台 ----------

func (a *app) adminAuthorized(w http.ResponseWriter, r *http.Request) bool {
	if a.cfg.AdminToken == "" {
		writeJSON(w, http.StatusNotFound, apiError{Error: "管理后台未开启：请在环境变量 ADMIN_TOKEN 中设置口令。"})
		return false
	}
	ip := a.clientIP(r)
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if subtle.ConstantTimeCompare([]byte(tok), []byte(a.cfg.AdminToken)) == 1 {
		return true
	}
	if ok, wait := a.adminLimit.allow(ip); !ok {
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: "口令错误次数过多，请 " + waitText(wait) + "后再试。"})
		return false
	}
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
	day, used := a.aiDaily.snapshot()
	var fileBytes int64
	if fi, err := os.Stat(a.store.path); err == nil {
		fileBytes = fi.Size()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":       version,
		"uptime_sec":    int(time.Since(a.started).Seconds()),
		"go_heap_mb":    float64(ms.HeapAlloc) / (1 << 20),
		"go_sys_mb":     float64(ms.Sys) / (1 << 20),
		"goroutines":    runtime.NumGoroutine(),
		"ai_enabled":    a.ai != nil,
		"ai_model":      a.cfg.AI.Model,
		"ai_day":        day,
		"ai_used_today": used,
		"ai_daily_cap":  a.cfg.AI.DailyLimit,
		"message_bytes": fileBytes,
		"notify":        a.notifier.enabled(),
	})
}

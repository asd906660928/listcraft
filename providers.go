package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

// 访客自带 Key 时可以选择的 AI 服务。站点自己的 Key 只用于 Claude。
const (
	provClaude = "claude"
	provOpenAI = "openai"
	provGemini = "gemini"
)

// aiProvider 描述一家 AI 服务，页面模板也会用到这些信息。
type aiProvider struct {
	ID       string
	Name     string
	Maker    string
	Model    string
	Host     string // 请求实际发往的主机，展示给填写 Key 的访客看
	KeysURL  string // 官方创建 Key 的页面；使用中转地址时为空
	KeyHint  string // 输入框里的格式提示
	Official bool

	base string
}

// aiProviders 返回可供访客选择的服务。模型名留空表示不提供这一家。
func (c Config) aiProviders() []aiProvider {
	all := []struct {
		aiProvider
		official string
	}{
		{aiProvider{ID: provClaude, Name: "Claude", Maker: "Anthropic", Model: c.AI.Model, base: c.AI.BaseURL,
			KeysURL: "https://platform.claude.com/settings/keys", KeyHint: "sk-ant-…"}, "https://api.anthropic.com"},
		{aiProvider{ID: provOpenAI, Name: "GPT", Maker: "OpenAI", Model: c.AI.OpenAIModel, base: c.AI.OpenAIBaseURL,
			KeysURL: "https://platform.openai.com/api-keys", KeyHint: "sk-…"}, "https://api.openai.com/v1"},
		{aiProvider{ID: provGemini, Name: "Gemini", Maker: "Google", Model: c.AI.GeminiModel, base: c.AI.GeminiBaseURL,
			KeysURL: "https://aistudio.google.com/apikey", KeyHint: "AIza… 或 AQ.…"}, "https://generativelanguage.googleapis.com"},
	}
	var out []aiProvider
	for _, p := range all {
		if p.Model == "" {
			continue
		}
		if p.base = strings.TrimRight(p.base, "/"); p.base == "" {
			p.base = p.official
		}
		if u, err := url.Parse(p.base); err == nil {
			p.Host = u.Host
		}
		if p.Official = p.Host == hostOf(p.official); !p.Official {
			p.KeysURL, p.KeyHint = "", ""
		}
		out = append(out, p.aiProvider)
	}
	return out
}

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Host
}

// visitorKey 是访客随请求带来的 Key，只在处理这一次请求时存在。
type visitorKey struct {
	provider aiProvider
	key      string
}

var (
	// 官方 Key 只含这些字符；不限定更细的格式，免得服务商换格式后把有效的 Key 拦在外面
	officialKey = regexp.MustCompile(`^[A-Za-z0-9._-]{20,300}$`)
	// 中转服务的 Key 格式不统一，只检查是不是一串可见字符
	relayKey = regexp.MustCompile(`^[\x21-\x7e]{8,300}$`)
)

// keyOwner 按前缀判断 Key 属于哪一家，认不出时返回空。
func keyOwner(key string) string {
	switch {
	case strings.HasPrefix(key, "sk-ant-"):
		return provClaude
	case strings.HasPrefix(key, "sk-"):
		return provOpenAI
	case strings.HasPrefix(key, "AIza"), strings.HasPrefix(key, "AQ."):
		return provGemini
	}
	return ""
}

// check 在请求发出之前检查 Key，返回给访客看的错误；没有问题时返回空。
// 选错服务商时必须拦下，否则会把一家的 Key 发给另一家。
func (k visitorKey) check(all []aiProvider) string {
	p := k.provider
	if !p.Official {
		if !relayKey.MatchString(k.key) {
			return "API Key 格式不正确，请检查是否复制完整。"
		}
		return ""
	}
	if owner := keyOwner(k.key); owner != "" && owner != p.ID {
		for _, o := range all {
			if o.ID == owner {
				return fmt.Sprintf("这看起来是 %s 的 Key。请把“服务商”改选为 %s，或换成 %s 的 Key。", o.Name, o.Name, p.Name)
			}
		}
		return "这不是 " + p.Name + " 的 Key，请换成 " + p.Maker + " 的 API Key。"
	}
	// Claude 和 OpenAI 的 Key 前缀是固定的
	if !officialKey.MatchString(k.key) || (p.ID != provGemini && keyOwner(k.key) == "") {
		return "API Key 格式不正确，请检查是否复制完整。" + p.Name + " 的 Key 以 " + strings.ReplaceAll(p.KeyHint, "…", "") + " 开头。"
	}
	return ""
}

// aiReply 是各家接口返回内容的统一形式。
type aiReply struct {
	text      string
	model     string
	stop      string
	refused   bool
	truncated bool
	usage     aiUsage
}

// ---------- 直接用 HTTP 调用的两家 ----------

// upstreamError 是 OpenAI、Gemini 返回的错误。
type upstreamError struct {
	status  int
	code    string
	message string
}

func (e *upstreamError) Error() string {
	return fmt.Sprintf("%d %s: %s", e.status, e.code, e.message)
}

// aiHTTP 不跟随重定向：Go 只会在换域名时去掉 Authorization，x-goog-api-key 会原样带过去。
var aiHTTP = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// postAI 发送 JSON 请求。认证信息只放在请求头里，不放进网址，避免出现在错误信息和日志中。
func postAI(ctx context.Context, endpoint, header, credential string, body, out any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(header, credential)
	resp, err := aiHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return parseUpstreamError(resp.StatusCode, raw)
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return &upstreamError{status: resp.StatusCode, code: "bad_response", message: err.Error()}
	}
	return nil
}

// parseUpstreamError 兼容两家的错误格式：
// OpenAI 用 error.code（字符串），Gemini 用 error.status，具体原因在 error.details[].reason。
func parseUpstreamError(status int, raw []byte) error {
	var body struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Status  string `json:"status"`
			Code    any    `json:"code"`
			Details []struct {
				Reason string `json:"reason"`
			} `json:"details"`
		} `json:"error"`
	}
	json.Unmarshal(raw, &body) // 不是 JSON 时只保留状态码
	e := &upstreamError{status: status, message: body.Error.Message, code: body.Error.Status}
	if s, ok := body.Error.Code.(string); ok && s != "" {
		e.code = s
	} else if e.code == "" {
		e.code = body.Error.Type
	}
	for _, d := range body.Error.Details {
		if d.Reason != "" {
			e.code = d.Reason
			break
		}
	}
	if r := []rune(e.message); len(r) > 300 {
		e.message = string(r[:300])
	}
	return e
}

// askOpenAI 调用 Responses API。store 设为 false，不让 OpenAI 留存这次的回复供后续调用。
func (s *aiService) askOpenAI(ctx context.Context, k visitorKey, prompt string) (aiReply, error) {
	var res struct {
		Model  string `json:"model"`
		Status string `json:"status"`
		Error  *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		IncompleteDetails *struct {
			Reason string `json:"reason"`
		} `json:"incomplete_details"`
		Output []struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
		Usage struct {
			Input  int64 `json:"input_tokens"`
			Output int64 `json:"output_tokens"`
		} `json:"usage"`
	}
	err := postAI(ctx, k.provider.base+"/responses", "Authorization", "Bearer "+k.key, map[string]any{
		"model":             k.provider.Model,
		"instructions":      systemPrompt,
		"input":             prompt,
		"max_output_tokens": s.cfg.MaxTokens,
		"store":             false,
		"text": map[string]any{"format": map[string]any{
			"type": "json_schema", "name": "amazon_listing", "strict": true, "schema": json.RawMessage(listingSchema),
		}},
	}, &res)
	if err != nil {
		return aiReply{}, err
	}
	out := aiReply{model: res.Model, stop: res.Status, usage: aiUsage{Input: res.Usage.Input, Output: res.Usage.Output}}
	if res.Status == "failed" {
		e := &upstreamError{status: http.StatusBadGateway, code: "failed"}
		if res.Error != nil {
			e.code, e.message = res.Error.Code, res.Error.Message
		}
		return out, e
	}
	if res.Status == "incomplete" && res.IncompleteDetails != nil {
		out.stop = res.IncompleteDetails.Reason
		out.refused = out.stop == "content_filter"
		out.truncated = !out.refused
	}
	for _, item := range res.Output {
		for _, c := range item.Content {
			switch c.Type {
			case "output_text":
				out.text += c.Text
			case "refusal":
				out.stop, out.refused = "refusal", true
			}
		}
	}
	return out, nil
}

// askGemini 调用 Gemini 原生的 generateContent。新版 AQ. 开头的 Key 不能用于它的 OpenAI 兼容接口。
func (s *aiService) askGemini(ctx context.Context, k visitorKey, prompt string) (aiReply, error) {
	type part struct {
		Text    string `json:"text"`
		Thought bool   `json:"thought,omitempty"`
	}
	type content struct {
		Role  string `json:"role,omitempty"`
		Parts []part `json:"parts"`
	}
	var res struct {
		ModelVersion   string `json:"modelVersion"`
		PromptFeedback struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
		Candidates []struct {
			Content      content `json:"content"`
			FinishReason string  `json:"finishReason"`
		} `json:"candidates"`
		Usage struct {
			Prompt     int64 `json:"promptTokenCount"`
			Candidates int64 `json:"candidatesTokenCount"`
			Thoughts   int64 `json:"thoughtsTokenCount"`
		} `json:"usageMetadata"`
	}
	endpoint := k.provider.base + "/v1beta/models/" + url.PathEscape(k.provider.Model) + ":generateContent"
	err := postAI(ctx, endpoint, "x-goog-api-key", k.key, map[string]any{
		"systemInstruction": content{Parts: []part{{Text: systemPrompt}}},
		"contents":          []content{{Role: "user", Parts: []part{{Text: prompt}}}},
		"generationConfig": map[string]any{
			"maxOutputTokens":    s.cfg.MaxTokens,
			"responseMimeType":   "application/json",
			"responseJsonSchema": json.RawMessage(listingSchema),
		},
	}, &res)
	if err != nil {
		return aiReply{}, err
	}
	out := aiReply{model: res.ModelVersion, stop: res.PromptFeedback.BlockReason,
		refused: res.PromptFeedback.BlockReason != "",
		usage:   aiUsage{Input: res.Usage.Prompt, Output: res.Usage.Candidates + res.Usage.Thoughts}}
	if len(res.Candidates) == 0 {
		return out, nil
	}
	c := res.Candidates[0]
	out.stop = c.FinishReason
	switch c.FinishReason {
	case "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "RECITATION":
		out.refused = true
	case "MAX_TOKENS":
		out.truncated = true
	}
	for _, p := range c.Content.Parts {
		if !p.Thought {
			out.text += p.Text
		}
	}
	return out, nil
}

// ---------- 访客自带 Key 时的错误说明 ----------

// mapVisitorError 把上游错误翻译成访客能看懂、能自己处理的说明。
func mapVisitorError(err error, k visitorKey) error {
	p := k.provider
	var status int
	var code, message string
	var apierr *anthropic.Error
	var uperr *upstreamError
	switch {
	case errors.As(err, &apierr):
		status, code, message = apierr.StatusCode, string(apierr.Type()), err.Error()
	case errors.As(err, &uperr):
		status, code, message = uperr.status, uperr.code, uperr.message
	default:
		return mapAIError(err) // 超时、取消或连不上，与 Key 无关
	}

	lower := strings.ToLower(message)
	fail := func(status int, msg string) *userError { return &userError{status: status, msg: msg} }
	var ue *userError
	switch {
	case status == 401 || code == "API_KEY_INVALID":
		ue = fail(http.StatusForbidden, p.Name+" 的 API Key 无效或已停用，请检查后重新填写。")
		ue.field = "api_key"
		message = "" // 有的服务会在报错里回显 Key 的开头和结尾，不写进日志
	case status == 402 || code == "insufficient_quota" || code == string(anthropic.ErrorTypeBillingError) ||
		(status == 400 && strings.Contains(lower, "credit balance")):
		ue = fail(http.StatusPaymentRequired, "你的 "+p.Maker+" 账户余额或额度不足，请充值后再试。")
	case code == "unsupported_country_region_territory" || strings.Contains(lower, "location is not supported"):
		ue = fail(http.StatusBadGateway, p.Maker+" 不支持本站服务器所在的地区，请改用其他 AI 服务。")
	case status == 404 || code == "model_not_found":
		ue = fail(http.StatusBadGateway, "你的 API Key 不能使用模型 "+p.Model+"，请换一个有权限的 Key，或改用其他 AI 服务。")
	case status == 403:
		ue = fail(http.StatusForbidden, p.Maker+" 拒绝了请求：你的 API Key 可能没有使用权限，或限制了可用的接口和来源。")
	case status == 429:
		ue = fail(http.StatusTooManyRequests, "你的 "+p.Maker+" 账户请求过于频繁，或已达到用量上限，请稍后再试。")
	case status == 503 || status == 529:
		ue = fail(http.StatusServiceUnavailable, p.Name+" 暂时繁忙，请稍后再试，或改用其他 AI 服务。")
	case status == 400:
		ue = fail(http.StatusBadGateway, p.Name+" 拒绝了请求参数，请联系网站管理员检查模型配置。")
	default:
		ue = fail(http.StatusBadGateway, p.Name+" 出现错误，请稍后再试。")
	}
	log.Printf("ai: key=visitor provider=%s error %d %s %s", p.ID, status, code, strings.ReplaceAll(message, k.key, "[key]"))
	return ue
}

func logReply(owner, provider, mode string, r aiReply, start time.Time) {
	log.Printf("ai: key=%s provider=%s mode=%s model=%s stop=%s in=%d out=%d took=%s",
		owner, provider, mode, r.model, r.stop, r.usage.Input, r.usage.Output, time.Since(start).Round(time.Millisecond))
}

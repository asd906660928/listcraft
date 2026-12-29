package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"strconv"
	"strings"
)

// Config 是整个站点的配置。所有字段都有默认值，config.json 只需写想改的部分。
// 密钥类字段（API Key、管理口令、SMTP 密码）建议放在环境变量里，不要写进 config.json。
type Config struct {
	Listen        string `json:"listen"`          // 监听地址，默认 127.0.0.1:8080（前面挂 Nginx）
	SiteName      string `json:"site_name"`       // 站点名称
	SiteTagline   string `json:"site_tagline"`    // 一句话介绍，用于 <title> 和分享卡片
	SiteURL       string `json:"site_url"`        // 站点完整地址，如 https://example.com，用于 canonical 与 sitemap
	DataDir       string `json:"data_dir"`        // 留言等数据的保存目录
	PublicDir     string `json:"public_dir"`      // 自定义静态文件目录（例如微信二维码），以 /public/ 对外提供
	AdminToken    string `json:"admin_token"`     // 后台口令；为空则关闭 /admin 数据接口
	TrustProxy    bool   `json:"trust_proxy"`     // 是否信任反向代理传来的 X-Forwarded-For / X-Real-IP
	MemoryLimitMB int    `json:"memory_limit_mb"` // Go 运行时软内存上限（MB）
	ICP           string `json:"icp"`             // ICP 备案号（国内服务器必填），显示在页脚
	PoliceBeian   string `json:"police_beian"`    // 公安备案号（可选）

	// 受信任的反向代理地址（CIDR 或单个 IP）。留空时只信任本机（127.0.0.1/8 和 ::1/128）
	TrustedProxies []string `json:"trusted_proxies"`

	Contact Contact  `json:"contact"`
	AI      AIConfig `json:"ai"`
	Notify  Notify   `json:"notify"`
	Limits  Limits   `json:"limits"`
}

type Contact struct {
	Email        string `json:"email"`
	WeChat       string `json:"wechat"`
	WeChatQR     string `json:"wechat_qr"` // 图片地址，例如 /public/wechat.png
	QQ           string `json:"qq"`
	QQGroup      string `json:"qq_group"`
	Telegram     string `json:"telegram"` // 用户名，不带 @
	WhatsApp     string `json:"whatsapp"` // 国际格式号码，例如 8613800000000
	Phone        string `json:"phone"`
	Hours        string `json:"hours"`         // 服务时间
	ResponseTime string `json:"response_time"` // 回复时效说明
}

type AIConfig struct {
	APIKey       string `json:"api_key"`         // 建议改用环境变量 ANTHROPIC_API_KEY
	BaseURL      string `json:"base_url"`        // 可选：API 中转地址，也可用环境变量 ANTHROPIC_BASE_URL
	Model        string `json:"model"`           // 默认 claude-opus-5-5
	Effort       string `json:"effort"`          // low / medium / high，默认 medium
	MaxTokens    int    `json:"max_tokens"`      // 单次输出上限
	TimeoutSec   int    `json:"timeout_sec"`     // 单次请求超时
	Fallbacks    *bool  `json:"fallbacks"`       // 模型拒答时由服务端自动换备用模型重试（默认开启，仅支持的模型生效）
	AccessCode   string `json:"access_code"`     // 可选：设置后，用户须输入访问码才能使用站点的 AI 额度
	PerIPPerHour int    `json:"per_ip_per_hour"` // 每个 IP 每小时可调用次数
	DailyLimit   int    `json:"daily_limit"`     // 全站每日总调用次数（控制成本）
	Concurrency  int    `json:"concurrency"`     // 同时进行的 AI 请求数（控制内存）

	// 访客自带 API Key：费用由访客自己承担，不占用上面的次数，也不需要访问码
	UserKey             *bool `json:"user_key"`                 // 默认开启；设为 false 时只能用站点的 Key
	UserKeyPerIPPerHour int   `json:"user_key_per_ip_per_hour"` // 防止服务器被刷，默认每个 IP 每小时 60 次

	// 访客还可以选择 GPT 和 Gemini；模型名留空表示不提供这一家
	OpenAIModel   string `json:"openai_model"`    // 默认 gpt-6.2-sol
	OpenAIBaseURL string `json:"openai_base_url"` // 可选：中转地址，写到 /v1 为止，须支持 Responses API
	GeminiModel   string `json:"gemini_model"`    // 默认 gemini-3.8-flash
	GeminiBaseURL string `json:"gemini_base_url"` // 可选：中转地址，不含 /v1beta
}

type Notify struct {
	WebhookURL  string `json:"webhook_url"`  // 新留言推送：企业微信 / 钉钉 / 飞书机器人地址
	WebhookType string `json:"webhook_type"` // wecom | dingtalk | feishu | generic
	SMTP        SMTP   `json:"smtp"`
}

type SMTP struct {
	Host     string `json:"host"` // 如 smtp.qq.com
	Port     int    `json:"port"` // 465（SSL）或 587（STARTTLS）
	Username string `json:"username"`
	Password string `json:"password"` // 建议改用环境变量 SMTP_PASSWORD
	From     string `json:"from"`
	To       string `json:"to"`
}

type Limits struct {
	ContactPerIPPerHour int `json:"contact_per_ip_per_hour"`
	MessageMaxBytes     int `json:"message_max_bytes"` // 留言文件超过此大小后不再写入（防刷满磁盘）
}

func defaultConfig() Config {
	return Config{
		Listen:        "127.0.0.1:8080",
		SiteName:      "Listcraft",
		SiteTagline:   "亚马逊 Listing 生成与优化工具",
		DataDir:       "data",
		PublicDir:     "public",
		TrustProxy:    true,
		MemoryLimitMB: 64,
		Contact: Contact{
			Email:        "support@example.com",
			Hours:        "周一至周六 9:00–21:00（北京时间）",
			ResponseTime: "工作时间内一般 2 小时内回复，最晚不超过 1 个工作日",
		},
		AI: AIConfig{
			Model:        "claude-opus-5-5",
			Effort:       "medium",
			MaxTokens:    16000,
			TimeoutSec:   150,
			PerIPPerHour: 10,
			DailyLimit:   300,
			Concurrency:  3,

			UserKeyPerIPPerHour: 60,
			OpenAIModel:         "gpt-6.2-sol",
			GeminiModel:         "gemini-3.8-flash",
		},
		Notify: Notify{WebhookType: "wecom", SMTP: SMTP{Port: 465}},
		Limits: Limits{ContactPerIPPerHour: 5, MessageMaxBytes: 20 << 20},
	}
}

func loadConfig(path string) (Config, error) {
	cfg := defaultConfig()
	b, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := json.Unmarshal(b, &cfg); err != nil {
			return cfg, fmt.Errorf("解析 %s 失败: %w", path, err)
		}
	case errors.Is(err, os.ErrNotExist):
		// 没有配置文件时使用默认值
	default:
		return cfg, err
	}

	// 环境变量优先于配置文件
	envStr(&cfg.Listen, "LISTEN")
	if p := os.Getenv("PORT"); p != "" {
		cfg.Listen = ":" + p
	}
	envStr(&cfg.SiteURL, "SITE_URL")
	envStr(&cfg.AdminToken, "ADMIN_TOKEN")
	envStr(&cfg.DataDir, "DATA_DIR")
	envStr(&cfg.AI.APIKey, "ANTHROPIC_API_KEY")
	envStr(&cfg.AI.BaseURL, "ANTHROPIC_BASE_URL")
	envStr(&cfg.AI.Model, "AI_MODEL")
	envStr(&cfg.AI.AccessCode, "AI_ACCESS_CODE")
	envStr(&cfg.Notify.WebhookURL, "NOTIFY_WEBHOOK_URL")
	envStr(&cfg.Notify.SMTP.Password, "SMTP_PASSWORD")
	if v, err := strconv.Atoi(os.Getenv("AI_DAILY_LIMIT")); err == nil {
		cfg.AI.DailyLimit = v
	}

	cfg.SiteURL = strings.TrimRight(cfg.SiteURL, "/")
	if cfg.AI.Concurrency < 1 {
		cfg.AI.Concurrency = 1
	}
	if cfg.AI.MaxTokens < 2000 {
		cfg.AI.MaxTokens = 2000
	}
	if cfg.AI.TimeoutSec < 30 {
		cfg.AI.TimeoutSec = 30
	}
	switch cfg.AI.Effort {
	case "low", "medium", "high", "xhigh", "max", "off": // off = 不发送 effort（用于不支持该参数的旧模型）
	default:
		cfg.AI.Effort = "medium"
	}
	return cfg, nil
}

func envStr(dst *string, key string) {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		*dst = v
	}
}

// parseTrustedProxies 解析受信任代理列表；列表为空时返回本机回环地址。
func parseTrustedProxies(list []string) ([]netip.Prefix, error) {
	if len(list) == 0 {
		list = []string{"127.0.0.1/8", "::1/128"}
	}
	out := make([]netip.Prefix, 0, len(list))
	for _, v := range list {
		v = strings.TrimSpace(v)
		if p, err := netip.ParsePrefix(v); err == nil {
			out = append(out, p.Masked())
			continue
		}
		ip, err := netip.ParseAddr(v)
		if err != nil {
			return nil, fmt.Errorf("trusted_proxies 里的 %q 不是有效的 IP 或 CIDR", v)
		}
		ip = ip.Unmap()
		out = append(out, netip.PrefixFrom(ip, ip.BitLen()))
	}
	return out, nil
}

// SiteKey 表示站点自己配置了 API Key。
func (c Config) SiteKey() bool { return c.AI.APIKey != "" }

// UserKeyAllowed 表示访客可以填写自己的 API Key。
func (c Config) UserKeyAllowed() bool {
	return (c.AI.UserKey == nil || *c.AI.UserKey) && len(c.aiProviders()) > 0
}

func (c Config) AIEnabled() bool { return c.SiteKey() || c.UserKeyAllowed() }

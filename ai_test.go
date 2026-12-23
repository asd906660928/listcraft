package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// mockAnthropic 启动本地模拟的 Messages API，并返回指向它的应用。测试从不访问真实接口。
func mockAnthropic(t *testing.T, handler http.HandlerFunc, edit func(*Config)) (*app, http.Handler) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return newTestApp(t, func(c *Config) {
		c.AI.APIKey = "test-key"
		c.AI.BaseURL = srv.URL
		if edit != nil {
			edit(c)
		}
	})
}

func aiMessage(stop, text string) string {
	return `{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5","stop_reason":"` + stop +
		`","stop_sequence":null,"content":[{"type":"text","text":` + quoteJSON(text) + `}],"usage":{"input_tokens":1200,"output_tokens":340}}`
}

func usage(a *app) (daily, perIP int) {
	_, daily = a.aiDaily.snapshot()
	if w := a.aiLimit.entries["203.0.113.9"]; w != nil {
		perIP = w.count
	}
	return
}

var aiBody = map[string]any{"mode": "generate", "product": "Desk Lamp", "features": "Dimmable"}

func TestAIRefundsOnUpstreamFailure(t *testing.T) {
	cases := map[string]http.HandlerFunc{
		"上游 503": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After-Ms", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			w.Write([]byte(`{"type":"error","error":{"type":"overloaded_error","message":"busy"}}`))
		},
		"返回格式异常": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(aiMessage("end_turn", "not json")))
		},
	}
	for name, handler := range cases {
		t.Run(name, func(t *testing.T) {
			a, h := mockAnthropic(t, handler, nil)
			if w := postJSON(h, "/api/ai", aiBody); w.Code < 500 {
				t.Fatalf("应返回 5xx，得到 %d %s", w.Code, w.Body)
			}
			if daily, perIP := usage(a); daily != 0 || perIP != 0 {
				t.Fatalf("应同时退还全站和个人额度，得到 daily=%d perIP=%d", daily, perIP)
			}
		})
	}
}

func TestAIRefusalIsNotRefunded(t *testing.T) {
	a, h := mockAnthropic(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(aiMessage("refusal", "")))
	}, nil)
	if w := postJSON(h, "/api/ai", aiBody); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("拒答应返回 422，得到 %d %s", w.Code, w.Body)
	}
	if daily, perIP := usage(a); daily != 1 || perIP != 1 {
		t.Fatalf("内容拒答不退还额度，得到 daily=%d perIP=%d", daily, perIP)
	}
}

func TestAIRefundsOnClientCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	release := make(chan struct{})
	a, h := mockAnthropic(t, func(w http.ResponseWriter, r *http.Request) {
		cancel()
		<-release
	}, nil)
	t.Cleanup(func() { close(release) })
	postJSON(h, "/api/ai", aiBody, func(r *http.Request) { *r = *r.WithContext(ctx) })
	if daily, perIP := usage(a); daily != 0 || perIP != 0 {
		t.Fatalf("客户端取消应退还额度，得到 daily=%d perIP=%d", daily, perIP)
	}
}

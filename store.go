package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/smtp"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Message 是一条支持留言。
type Message struct {
	ID      string    `json:"id"`
	Time    time.Time `json:"time"`
	IP      string    `json:"ip"`
	UA      string    `json:"ua,omitempty"`
	Name    string    `json:"name"`
	Email   string    `json:"email,omitempty"`
	WeChat  string    `json:"wechat,omitempty"`
	Topic   string    `json:"topic"`
	Content string    `json:"message"`
}

// store 把留言逐行追加到 JSONL 文件，不需要数据库。
type store struct {
	mu       sync.Mutex
	path     string
	maxBytes int64
}

var errStoreFull = errors.New("message store is full")

func newStore(dir string, maxBytes int) (*store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	return &store{path: filepath.Join(dir, "messages.jsonl"), maxBytes: int64(maxBytes)}, nil
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return time.Now().In(cst).Format("060102") + "-" + hex.EncodeToString(b)
}

func (s *store) add(m Message) error {
	line, err := json.Marshal(m)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	var size int64
	if fi, err := os.Stat(s.path); err == nil {
		size = fi.Size()
	}
	if s.maxBytes > 0 && size+int64(len(line)) > s.maxBytes {
		return errStoreFull
	}
	f, err := os.OpenFile(s.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	if _, err := f.Write(line); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// recent 只读取文件末尾一段，返回最新的 n 条留言（新的在前）。
func (s *store) recent(n int) ([]Message, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return []Message{}, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	const tail = 1 << 20
	offset := int64(0)
	if fi.Size() > tail {
		offset = fi.Size() - tail
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return nil, 0, err
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 64<<10)
	var all []Message
	first := offset > 0
	for sc.Scan() {
		if first { // 从文件中间开始读时，第一行可能不完整
			first = false
			continue
		}
		var m Message
		if json.Unmarshal(sc.Bytes(), &m) == nil {
			all = append(all, m)
		}
	}
	out := make([]Message, 0, n)
	for i := len(all) - 1; i >= 0 && len(out) < n; i-- {
		out = append(out, all[i])
	}
	return out, fi.Size(), sc.Err()
}

// ---------- 新留言通知 ----------

type notifier struct {
	cfg    Notify
	client *http.Client
}

func (n *notifier) enabled() bool {
	return n.cfg.WebhookURL != "" || (n.cfg.SMTP.Host != "" && n.cfg.SMTP.To != "")
}

func (n *notifier) send(site string, m Message) {
	if !n.enabled() {
		return
	}
	var b strings.Builder
	fmt.Fprintf(&b, "【%s】新留言 #%s\n", site, m.ID)
	fmt.Fprintf(&b, "类型：%s\n称呼：%s\n", m.Topic, m.Name)
	if m.Email != "" {
		fmt.Fprintf(&b, "邮箱：%s\n", m.Email)
	}
	if m.WeChat != "" {
		fmt.Fprintf(&b, "微信：%s\n", m.WeChat)
	}
	fmt.Fprintf(&b, "时间：%s\n\n%s", m.Time.In(cst).Format("2006-01-02 15:04"), m.Content)
	text := b.String()

	if n.cfg.WebhookURL != "" {
		if err := n.webhook(text); err != nil {
			log.Printf("notify webhook: %v", err)
		}
	}
	if n.cfg.SMTP.Host != "" && n.cfg.SMTP.To != "" {
		subject := fmt.Sprintf("[%s] %s - %s", site, m.Topic, m.Name)
		if err := n.mail(subject, text, m.Email); err != nil {
			log.Printf("notify smtp: %v", err)
		}
	}
}

func (n *notifier) webhook(text string) error {
	var payload any
	switch n.cfg.WebhookType {
	case "feishu":
		payload = map[string]any{"msg_type": "text", "content": map[string]string{"text": text}}
	case "generic":
		payload = map[string]string{"text": text}
	default: // 企业微信、钉钉格式相同
		payload = map[string]any{"msgtype": "text", "text": map[string]string{"content": text}}
	}
	body, _ := json.Marshal(payload)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.cfg.WebhookURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := n.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 {
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	return nil
}

func (n *notifier) mail(subject, text, replyTo string) error {
	c := n.cfg.SMTP
	from := c.From
	if from == "" {
		from = c.Username
	}
	addr := net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
	tlsCfg := &tls.Config{ServerName: c.Host, MinVersion: tls.VersionTLS12}

	var conn net.Conn
	var err error
	dialer := &net.Dialer{Timeout: 15 * time.Second}
	if c.Port == 465 {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
	} else {
		conn, err = dialer.Dial("tcp", addr)
	}
	if err != nil {
		return err
	}
	conn.SetDeadline(time.Now().Add(30 * time.Second))
	cl, err := smtp.NewClient(conn, c.Host)
	if err != nil {
		conn.Close()
		return err
	}
	defer cl.Close()
	if c.Port != 465 {
		if ok, _ := cl.Extension("STARTTLS"); ok {
			if err := cl.StartTLS(tlsCfg); err != nil {
				return err
			}
		}
	}
	if c.Username != "" {
		if err := cl.Auth(smtp.PlainAuth("", c.Username, c.Password, c.Host)); err != nil {
			return err
		}
	}
	if err := cl.Mail(from); err != nil {
		return err
	}
	for _, to := range strings.Split(c.To, ",") {
		if to = strings.TrimSpace(to); to != "" {
			if err := cl.Rcpt(to); err != nil {
				return err
			}
		}
	}
	w, err := cl.Data()
	if err != nil {
		return err
	}
	var msg strings.Builder
	fmt.Fprintf(&msg, "From: %s\r\nTo: %s\r\n", from, c.To)
	if replyTo != "" && !strings.ContainsAny(replyTo, "\r\n") {
		fmt.Fprintf(&msg, "Reply-To: %s\r\n", replyTo)
	}
	fmt.Fprintf(&msg, "Subject: %s\r\n", mime.BEncoding.Encode("UTF-8", subject))
	fmt.Fprintf(&msg, "Date: %s\r\n", time.Now().Format(time.RFC1123Z))
	msg.WriteString("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n")
	enc := base64.StdEncoding.EncodeToString([]byte(text))
	for len(enc) > 76 {
		msg.WriteString(enc[:76] + "\r\n")
		enc = enc[76:]
	}
	msg.WriteString(enc + "\r\n")
	if _, err := io.WriteString(w, msg.String()); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return cl.Quit()
}

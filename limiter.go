package main

import (
	"sync"
	"time"
)

// limiter 是固定窗口计数器，按 key（通常是 IP）限制每个窗口内的次数。
// 条目数有上限，防止被大量伪造 IP 撑大内存。
type limiter struct {
	mu      sync.Mutex
	window  time.Duration
	max     int
	entries map[string]*window
}

type window struct {
	start time.Time
	count int
}

const maxLimiterEntries = 20000

func newLimiter(max int, per time.Duration) *limiter {
	l := &limiter{window: per, max: max, entries: make(map[string]*window)}
	go func() {
		t := time.NewTicker(10 * time.Minute)
		defer t.Stop()
		for range t.C {
			l.sweep()
		}
	}()
	return l
}

// allow 返回是否放行，以及需要等待多久才能再次尝试。
func (l *limiter) allow(key string) (bool, time.Duration) {
	if l.max <= 0 {
		return true, 0
	}
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	w, ok := l.entries[key]
	if !ok || now.Sub(w.start) >= l.window {
		if !ok && len(l.entries) >= maxLimiterEntries {
			l.entries = make(map[string]*window)
		}
		l.entries[key] = &window{start: now, count: 1}
		return true, 0
	}
	if w.count >= l.max {
		return false, l.window - now.Sub(w.start)
	}
	w.count++
	return true, 0
}

func (l *limiter) sweep() {
	now := time.Now()
	l.mu.Lock()
	for k, w := range l.entries {
		if now.Sub(w.start) >= l.window {
			delete(l.entries, k)
		}
	}
	l.mu.Unlock()
}

// dailyCounter 统计当天（北京时间）的全站 AI 调用次数。
type dailyCounter struct {
	mu    sync.Mutex
	day   string
	count int
}

var cst = time.FixedZone("CST", 8*3600)

func (d *dailyCounter) take(limit int) bool {
	today := time.Now().In(cst).Format("2006-01-02")
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.day != today {
		d.day, d.count = today, 0
	}
	if limit > 0 && d.count >= limit {
		return false
	}
	d.count++
	return true
}

func (d *dailyCounter) refund() {
	d.mu.Lock()
	if d.count > 0 {
		d.count--
	}
	d.mu.Unlock()
}

func (d *dailyCounter) snapshot() (string, int) {
	today := time.Now().In(cst).Format("2006-01-02")
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.day != today {
		return today, 0
	}
	return d.day, d.count
}

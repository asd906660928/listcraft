package main

import (
	"slices"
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
	now     func() time.Time // 测试时可替换
	done    chan struct{}
	once    sync.Once
}

type window struct {
	start time.Time
	count int
}

const maxLimiterEntries = 20000

func newLimiter(max int, per time.Duration) *limiter {
	l := &limiter{window: per, max: max, entries: make(map[string]*window), now: time.Now, done: make(chan struct{})}
	go func() {
		t := time.NewTicker(10 * time.Minute)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				l.mu.Lock()
				l.sweepLocked(l.now())
				l.mu.Unlock()
			case <-l.done:
				return
			}
		}
	}()
	return l
}

// close 停止后台清理协程，可重复调用。
func (l *limiter) close() { l.once.Do(func() { close(l.done) }) }

// allow 占用一次额度，返回是否放行，以及需要等待多久才能再次尝试。
func (l *limiter) allow(key string) (bool, time.Duration) {
	if l.max <= 0 {
		return true, 0
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.activeLocked(key, now)
	if w == nil {
		w = l.insertLocked(key, now)
	}
	if w.count >= l.max {
		return false, l.window - now.Sub(w.start)
	}
	w.count++
	return true, 0
}

// blocked 只检查当前窗口是否已达到上限，不增加计数。用于“失败次数锁定”场景。
func (l *limiter) blocked(key string) (bool, time.Duration) {
	if l.max <= 0 {
		return false, 0
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if w := l.activeLocked(key, now); w != nil && w.count >= l.max {
		return true, l.window - now.Sub(w.start)
	}
	return false, 0
}

// record 记录一次失败，返回记录后是否已被锁定，以及还要锁定多久。
func (l *limiter) record(key string) (blockedNow bool, wait time.Duration) {
	if l.max <= 0 {
		return false, 0
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.activeLocked(key, now)
	if w == nil {
		w = l.insertLocked(key, now)
	}
	w.count++
	if w.count >= l.max {
		return true, l.window - now.Sub(w.start)
	}
	return false, 0
}

// refund 退还当前窗口内的一次额度；窗口已过期时不做任何事。
func (l *limiter) refund(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if w := l.activeLocked(key, l.now()); w != nil && w.count > 0 {
		w.count--
	}
}

func (l *limiter) activeLocked(key string, now time.Time) *window {
	if w, ok := l.entries[key]; ok && now.Sub(w.start) < l.window {
		return w
	}
	return nil
}

func (l *limiter) insertLocked(key string, now time.Time) *window {
	if _, exists := l.entries[key]; !exists && len(l.entries) >= maxLimiterEntries {
		l.sweepLocked(now)
		if len(l.entries) >= maxLimiterEntries {
			l.evictLocked(maxLimiterEntries / 10)
		}
	}
	w := &window{start: now}
	l.entries[key] = w
	return w
}

func (l *limiter) sweepLocked(now time.Time) {
	for k, w := range l.entries {
		if now.Sub(w.start) >= l.window {
			delete(l.entries, k)
		}
	}
}

// evictLocked 淘汰最早的 n 个条目。还没到上限的先淘汰，
// 这样用大量 IP 刷满表时，正在生效的封禁会最后才被挤掉。
func (l *limiter) evictLocked(n int) {
	keys := make([]string, 0, len(l.entries))
	for k := range l.entries {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int {
		wa, wb := l.entries[a], l.entries[b]
		if fa, fb := wa.count >= l.max, wb.count >= l.max; fa != fb {
			if fb {
				return -1
			}
			return 1
		}
		return wa.start.Compare(wb.start)
	})
	for _, k := range keys[:min(n, len(keys))] {
		delete(l.entries, k)
	}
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

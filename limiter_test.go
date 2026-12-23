package main

import (
	"fmt"
	"testing"
	"time"
)

// fakeClock 让测试可以快进时间。
type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time          { return c.t }
func (c *fakeClock) advance(d time.Duration) { c.t = c.t.Add(d) }

func testLimiter(t *testing.T, max int, per time.Duration) (*limiter, *fakeClock) {
	t.Helper()
	clk := &fakeClock{t: time.Date(2026, 1, 1, 12, 0, 0, 0, cst)}
	l := newLimiter(max, per)
	l.now = clk.now
	t.Cleanup(l.close)
	return l, clk
}

func TestLimiterAllow(t *testing.T) {
	l, clk := testLimiter(t, 2, time.Hour)
	for i := range 2 {
		if ok, _ := l.allow("a"); !ok {
			t.Fatalf("第 %d 次应放行", i+1)
		}
	}
	ok, wait := l.allow("a")
	if ok || wait != time.Hour {
		t.Fatalf("超限后应拦截并返回剩余时间，得到 ok=%v wait=%v", ok, wait)
	}
	if ok, _ := l.allow("b"); !ok {
		t.Fatal("不同的 key 不应互相影响")
	}
	clk.advance(time.Hour)
	if ok, _ := l.allow("a"); !ok {
		t.Fatal("窗口过期后应重新放行")
	}
}

func TestLimiterBlockedAndRecord(t *testing.T) {
	l, clk := testLimiter(t, 3, time.Hour)
	for i := range 3 {
		if b, _ := l.blocked("ip"); b {
			t.Fatalf("失败 %d 次时不应锁定", i)
		}
		now, _ := l.record("ip")
		if now != (i == 2) {
			t.Fatalf("第 %d 次失败后 blockedNow=%v", i+1, now)
		}
	}
	for range 5 { // 只检查，不增加计数
		if b, _ := l.blocked("ip"); !b {
			t.Fatal("达到上限后应保持锁定")
		}
	}
	if got := l.entries["ip"].count; got != 3 {
		t.Fatalf("blocked() 不应改变计数，得到 %d", got)
	}
	clk.advance(20 * time.Minute)
	if _, wait := l.blocked("ip"); wait != 40*time.Minute {
		t.Fatalf("剩余锁定时间应为 40 分钟，得到 %v", wait)
	}
	clk.advance(40 * time.Minute)
	if b, _ := l.blocked("ip"); b {
		t.Fatal("窗口过期后应解除锁定")
	}
}

func TestLimiterRefund(t *testing.T) {
	l, clk := testLimiter(t, 1, time.Hour)
	l.allow("ip")
	l.refund("ip")
	if ok, _ := l.allow("ip"); !ok {
		t.Fatal("退还后应能再次使用")
	}
	l.refund("ip")
	l.refund("ip")
	l.refund("unknown")
	if got := l.entries["ip"].count; got != 0 {
		t.Fatalf("计数不应低于 0，得到 %d", got)
	}
	l.allow("ip")
	clk.advance(2 * time.Hour)
	l.refund("ip") // 窗口已过期，不应影响任何计数
	if got := l.entries["ip"].count; got != 1 {
		t.Fatalf("过期窗口不应被退还，得到 %d", got)
	}
}

func fill(l *limiter, prefix string, n int) {
	for i := range n {
		l.record(fmt.Sprintf("%s-%d", prefix, i))
	}
}

func TestLimiterFullSweepsExpiredFirst(t *testing.T) {
	l, clk := testLimiter(t, 2, time.Hour)
	fill(l, "old", maxLimiterEntries-1)
	clk.advance(50 * time.Minute)
	l.record("banned")
	l.record("banned")
	clk.advance(11 * time.Minute) // old-* 已过期，banned 仍在锁定期
	l.record("new")
	if b, _ := l.blocked("banned"); !b {
		t.Fatal("清理过期条目时不应丢掉仍有效的封禁")
	}
	if got := len(l.entries); got != 2 {
		t.Fatalf("过期条目应全部清理，剩余 %d", got)
	}
}

func TestLimiterFullKeepsActiveBans(t *testing.T) {
	l, clk := testLimiter(t, 2, time.Hour)
	l.record("banned") // 最早的条目，且已锁定
	l.record("banned")
	clk.advance(time.Second)
	fill(l, "flood", 3*maxLimiterEntries)
	if got := len(l.entries); got > maxLimiterEntries {
		t.Fatalf("条目数超过上限：%d", got)
	}
	if got := len(l.entries); got < maxLimiterEntries*8/10 {
		t.Fatalf("不应整表清空，剩余 %d", got)
	}
	if b, _ := l.blocked("banned"); !b {
		t.Fatal("刷满条目后，活跃封禁不应被清掉")
	}
}

func TestLimiterEvictsOldestFirst(t *testing.T) {
	l, clk := testLimiter(t, 5, time.Hour)
	l.record("oldest")
	clk.advance(time.Second)
	fill(l, "x", maxLimiterEntries-1)
	clk.advance(time.Second)
	l.record("newest")
	if _, ok := l.entries["oldest"]; ok {
		t.Fatal("应先淘汰最早的条目")
	}
	if _, ok := l.entries["newest"]; !ok {
		t.Fatal("新条目应写入")
	}
}

func TestLimiterCloseStopsGoroutine(t *testing.T) {
	l := newLimiter(1, time.Hour)
	l.close()
	l.close() // 可重复调用
	select {
	case <-l.done:
	default:
		t.Fatal("close 后应通知后台协程退出")
	}
}

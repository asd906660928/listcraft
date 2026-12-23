package main

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func counterAt(dir string, now *time.Time) *dailyCounter {
	d := newDailyCounter(dir)
	d.now = func() time.Time { return *now }
	return d
}

func TestDailyCounterPersists(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 3, 1, 12, 0, 0, 0, cst)
	d := counterAt(dir, &now)
	for range 3 {
		d.take(0)
	}
	day, _ := d.take(0)
	d.refund(day)
	d.record(aiUsage{Input: 100, Output: 20}, false)
	d.record(aiUsage{}, true)

	want := dailyUsage{Day: "2026-03-01", Requests: 3, InputTokens: 100, OutputTokens: 20, Errors: 1}
	d2 := counterAt(dir, &now)
	if got := d2.snapshot(); got != want {
		t.Fatalf("重启后应恢复 %+v，得到 %+v", want, got)
	}
	if _, ok := d2.take(3); ok {
		t.Fatal("重启后额度不应清零")
	}
	if _, err := os.Stat(filepath.Join(dir, "ai-usage.json.tmp")); !os.IsNotExist(err) {
		t.Fatalf("不应留下临时文件：%v", err)
	}

	// 第二天重启：旧记录不算数
	now = now.Add(24 * time.Hour)
	if got := counterAt(dir, &now).snapshot(); got != (dailyUsage{Day: "2026-03-02"}) {
		t.Fatalf("新的一天应从 0 开始，得到 %+v", got)
	}
}

func TestDailyCounterRefundAcrossMidnight(t *testing.T) {
	now := time.Date(2026, 3, 1, 23, 59, 50, 0, cst)
	d := counterAt(t.TempDir(), &now)
	prev, _ := d.take(5)
	now = now.Add(20 * time.Second) // 过了零点
	today, _ := d.take(5)
	if prev == today {
		t.Fatalf("应跨越零点：%s / %s", prev, today)
	}
	d.refund(prev)
	if got := d.snapshot(); got.Day != "2026-03-02" || got.Requests != 1 {
		t.Fatalf("退还前一天的次数不应扣到今天，得到 %+v", got)
	}
	d.refund(today)
	d.refund(today)
	if got := d.snapshot(); got.Requests != 0 {
		t.Fatalf("应退到 0 且不为负，得到 %+v", got)
	}
}

func TestDailyCounterCorruptFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "ai-usage.json")
	if err := os.WriteFile(path, []byte(`{"day":"2026-0`), 0o600); err != nil {
		t.Fatal(err)
	}
	d := newDailyCounter(dir)
	if _, ok := d.take(1); !ok {
		t.Fatal("记录损坏时应从 0 开始，而不是停用 AI")
	}
	if got := newDailyCounter(dir).snapshot(); got.Requests != 1 {
		t.Fatalf("应写回正常的记录，得到 %+v", got)
	}
}

func TestDailyCounterConcurrentLimit(t *testing.T) {
	d := newDailyCounter(t.TempDir())
	var wg sync.WaitGroup
	var mu sync.Mutex
	passed := 0
	for range 40 {
		wg.Go(func() {
			if _, ok := d.take(10); ok {
				mu.Lock()
				passed++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if passed != 10 {
		t.Fatalf("应只放行 10 次，放行了 %d 次", passed)
	}
}

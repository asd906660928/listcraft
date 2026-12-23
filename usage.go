package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

var cst = time.FixedZone("CST", 8*3600)

// dailyUsage 是某一天（北京时间）的全站 AI 用量，也是 ai-usage.json 的内容。
type dailyUsage struct {
	Day          string `json:"day"`
	Requests     int    `json:"requests"` // 计入每日额度的次数；失败退还后会减少
	InputTokens  int64  `json:"input_tokens"`
	OutputTokens int64  `json:"output_tokens"`
	Errors       int    `json:"errors"` // 没有得到结果的次数：上游故障、拒答、用户取消等
}

// dailyCounter 统计当天的 AI 用量并落盘，重启后额度不清零。
type dailyCounter struct {
	mu   sync.Mutex
	path string
	now  func() time.Time
	cur  dailyUsage
}

func newDailyCounter(dir string) *dailyCounter {
	d := &dailyCounter{path: filepath.Join(dir, "ai-usage.json"), now: time.Now}
	raw, err := os.ReadFile(d.path)
	if errors.Is(err, fs.ErrNotExist) {
		return d
	}
	var u dailyUsage
	if err == nil {
		err = json.Unmarshal(raw, &u)
	}
	if err != nil {
		log.Printf("AI 用量记录无法读取，今天的计数从 0 开始：%v", err)
		return d
	}
	u.Requests, u.Errors = max(u.Requests, 0), max(u.Errors, 0)
	u.InputTokens, u.OutputTokens = max(u.InputTokens, 0), max(u.OutputTokens, 0)
	d.cur = u
	return d
}

// rollLocked 在日期变化时清零计数。
func (d *dailyCounter) rollLocked() {
	if today := d.now().In(cst).Format("2006-01-02"); d.cur.Day != today {
		d.cur = dailyUsage{Day: today}
	}
}

// saveLocked 先写临时文件再改名，断电或崩溃时不会留下写了一半的文件。
// 写入失败只记日志：内存里的计数仍然有效，不影响正在使用的人。
func (d *dailyCounter) saveLocked() {
	raw, err := json.Marshal(d.cur)
	if err == nil {
		err = writeFileAtomic(d.path, append(raw, '\n'))
	}
	if err != nil {
		log.Printf("AI 用量记录保存失败：%v", err)
	}
}

func writeFileAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

// take 占用一次当天额度，返回记账日期；limit 为 0 表示不限。退还时要带上这个日期。
func (d *dailyCounter) take(limit int) (day string, ok bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rollLocked()
	if limit > 0 && d.cur.Requests >= limit {
		return d.cur.Day, false
	}
	d.cur.Requests++
	d.saveLocked()
	return d.cur.Day, true
}

// refund 退还 day 那天的一次额度。已经跨过零点时什么都不做，不会错扣新一天的次数。
func (d *dailyCounter) refund(day string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rollLocked()
	if d.cur.Day != day || d.cur.Requests == 0 {
		return
	}
	d.cur.Requests--
	d.saveLocked()
}

// record 记录一次调用的 Token 消耗和是否失败，计入调用结束的那一天。
func (d *dailyCounter) record(u aiUsage, failed bool) {
	if u == (aiUsage{}) && !failed {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rollLocked()
	d.cur.InputTokens += u.Input
	d.cur.OutputTokens += u.Output
	if failed {
		d.cur.Errors++
	}
	d.saveLocked()
}

func (d *dailyCounter) snapshot() dailyUsage {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rollLocked()
	return d.cur
}

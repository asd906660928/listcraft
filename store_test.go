package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func TestStoreAddAndRecent(t *testing.T) {
	s, err := newStore(t.TempDir(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if msgs, size, err := s.recent(10); err != nil || len(msgs) != 0 || size != 0 {
		t.Fatalf("空存储：msgs=%v size=%d err=%v", msgs, size, err)
	}
	for i := range 5 {
		m := Message{ID: fmt.Sprint(i), Time: time.Now(), Name: "测试", Topic: "其他", Content: "第一行\n第二行 <b>&"}
		if err := s.add(m); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := os.ReadFile(s.path)
	if n := strings.Count(string(b), "\n"); n != 5 {
		t.Fatalf("应为每条留言一行，得到 %d 行", n)
	}
	msgs, _, err := s.recent(3)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 3 || msgs[0].ID != "4" || msgs[2].ID != "2" {
		t.Fatalf("应按新到旧返回最近 3 条，得到 %+v", msgs)
	}
	if msgs[0].Content != "第一行\n第二行 <b>&" {
		t.Fatalf("内容不应变化：%q", msgs[0].Content)
	}
}

func TestStoreFull(t *testing.T) {
	s, _ := newStore(t.TempDir(), 300)
	m := Message{ID: "1", Content: strings.Repeat("x", 100)}
	if err := s.add(m); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(s.path)
	if err := s.add(m); !errors.Is(err, errStoreFull) {
		t.Fatalf("超过上限应返回 errStoreFull，得到 %v", err)
	}
	after, _ := os.ReadFile(s.path)
	if len(before) != len(after) {
		t.Fatal("写满后不应再写入内容")
	}
}

func TestStoreRecentLargeFile(t *testing.T) {
	s, _ := newStore(t.TempDir(), 0)
	const total = 400
	body := strings.Repeat("中文内容", 400) // 每条约 5 KB，总大小约 2 MB
	for i := range total {
		if err := s.add(Message{ID: fmt.Sprint(i), Content: body}); err != nil {
			t.Fatal(err)
		}
	}
	msgs, size, err := s.recent(500)
	if err != nil {
		t.Fatalf("从文件中间开始读不应报错：%v", err)
	}
	if size <= 1<<20 {
		t.Fatalf("测试数据应超过 1 MB，得到 %d", size)
	}
	if len(msgs) == 0 || len(msgs) >= total {
		t.Fatalf("应只返回末尾一段，得到 %d 条", len(msgs))
	}
	for i, m := range msgs {
		if want := fmt.Sprint(total - 1 - i); m.ID != want || m.Content != body {
			t.Fatalf("第 %d 条应为完整的 #%s，得到 #%s", i, want, m.ID)
		}
	}
}

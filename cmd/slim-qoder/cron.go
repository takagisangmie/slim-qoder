package main

import (
	"crypto/rand"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/tools"
)

type schedule struct {
	Cron, Prompt string
	Recurring    bool
	Last         time.Time
}

func matchesTime(expr string, t time.Time) (bool, error) {
	fields := strings.Fields(expr)
	err := fmt.Errorf("invalid cron %q", expr)
	if len(fields) != 5 {
		return false, err
	}
	vals := []int{t.Minute(), t.Hour(), t.Day(), int(t.Month()), int(t.Weekday())}
	hit := true
	for i, f := range fields {
		lo := []int{0, 0, 1, 1, 0}[i]
		hi := []int{59, 23, 31, 12, 6}[i]
		match := false
		for _, part := range strings.Split(f, ",") {
			left, right, step := strings.Cut(part, "/")
			n := 1
			if step {
				n, _ = strconv.Atoi(right)
				if n < 1 {
					return false, err
				}
			}
			start, end := lo, hi
			if left != "*" {
				l, r, both := strings.Cut(left, "-")
				var e error
				start, e = strconv.Atoi(l)
				if e != nil {
					return false, err
				}
				end = start
				if both {
					end, e = strconv.Atoi(r)
					if e != nil {
						return false, err
					}
				}
				if start < lo || end > hi || end < start {
					return false, err
				}
			}
			if vals[i] >= start && vals[i] <= end && (vals[i]-start)%n == 0 {
				match = true
			}
		}
		hit = hit && match
	}
	return hit, nil
}
func (s *session) cron(name string, in obj) (string, error) {
	if s.Jobs == nil {
		s.Jobs = map[string]schedule{}
	}
	switch name {
	case "CronCreate":
		now := time.Now().Truncate(time.Minute)
		expr := str(in, "cron")
		if _, e := matchesTime(expr, now); e != nil {
			return "", e
		}
		id := rand.Text()
		s.Jobs[id] = schedule{expr, str(in, "prompt"), in["recurring"] == true, now}
		return id, nil
	case "CronDelete":
		delete(s.Jobs, str(in, "id"))
	}
	return tools.JSON(s.Jobs), nil
}
func (s *session) due(now time.Time) string {
	var b strings.Builder
	now = now.Truncate(time.Minute)
	for k, j := range s.Jobs {
		for t := now; t.After(j.Last) && now.Sub(t) < 24*time.Hour; t = t.Add(-time.Minute) {
			ok, _ := matchesTime(j.Cron, t)
			if !ok {
				continue
			}
			b.WriteString("\nScheduled request\n" + j.Prompt)
			if j.Recurring {
				j.Last = now
				s.Jobs[k] = j
			} else {
				delete(s.Jobs, k)
			}
			break
		}
	}
	return b.String()
}

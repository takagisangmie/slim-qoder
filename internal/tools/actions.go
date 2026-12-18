package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Match uses slash-separated path segments. ** consumes zero or more segments.
func Match(pattern, name string) bool {
	pattern = strings.ReplaceAll(pattern, "\\", "/")
	name = filepath.ToSlash(name)
	if !strings.Contains(pattern, "/") {
		ok, _ := path.Match(pattern, path.Base(name))
		return ok
	}
	parts := strings.Split(strings.TrimPrefix(pattern, "./"), "/")
	items := strings.Split(strings.TrimPrefix(name, "./"), "/")
	reachable := make([]bool, len(items)+1)
	reachable[0] = true
	for _, part := range parts {
		if part == "**" {
			for i := range items {
				reachable[i+1] = reachable[i+1] || reachable[i]
			}
			continue
		}
		for i := len(items) - 1; i >= 0; i-- {
			match, _ := path.Match(part, items[i])
			reachable[i+1] = reachable[i] && match
		}
		reachable[0] = false
	}
	return reachable[len(items)]
}

func (t *Tools) Glob(ctx context.Context, a Object) (string, error) {
	root, e := t.Resolve(Str(a, "path"))
	if e != nil {
		return "", e
	}
	var matches []string
	e = filepath.WalkDir(root, func(p string, d os.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, e = t.Resolve(p); e != nil || d.Name() == ".git" {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		if d.Type().IsRegular() && Match(Str(a, "pattern"), rel) {
			s, _ := filepath.Rel(t.Root, p)
			matches = append(matches, filepath.ToSlash(s))
		}
		if len(matches) >= 3000 {
			return filepath.SkipAll
		}
		return nil
	})
	return strings.Join(matches, "\n"), e
}

func InTree(root string) bool {
	st, e := os.Lstat(filepath.Join(root, ".git"))
	if e != nil {
		return false
	}
	if st.IsDir() {
		_, e = os.Stat(filepath.Join(root, ".git", "HEAD"))
		return e == nil
	}
	if !st.Mode().IsRegular() || st.Size() > 4096 {
		return false
	}
	b, e := os.ReadFile(filepath.Join(root, ".git"))
	return e == nil && strings.HasPrefix(string(b), "gitdir: ")
}

func (t *Tools) Change(name string, a Object) (string, error) {
	file := Str(a, "file_path")
	if file == "" {
		file = Str(a, "path")
	}
	p, e := t.Resolve(file)
	if e != nil {
		return "", e
	}
	w := replacement{path: p}
	st, e := os.Stat(p)
	if e == nil {
		if !st.Mode().IsRegular() || st.Size() > 4<<20 {
			return "", fmt.Errorf("checkpoint needs regular file up to 4 MiB")
		}
		w.old, e = os.ReadFile(p)
		if e != nil {
			return "", e
		}
		w.exists = true
		w.original = st.Mode().Perm()
		w.mode = w.original
	} else if !os.IsNotExist(e) || name != "Write" {
		return "", e
	}
	switch name {
	case "Delete":
		if !InTree(t.Root) {
			return "", fmt.Errorf("Delete requires a git repository or worktree root")
		}
		w.remove = true
	case "Write":
		v, ok := a["content"].(string)
		if !ok {
			return "", fmt.Errorf("missing content")
		}
		w.new = []byte(v)
	case "Edit":
		if _, ok := a["new_string"].(string); !ok {
			return "", fmt.Errorf("missing new_string")
		}
		old, next := Str(a, "old_string"), Str(a, "new_string")
		if old == "" {
			return "", fmt.Errorf("empty old_string")
		}
		data := string(w.old)
		if strings.Contains(data, "\r\n") {
			crlf := func(s string) string { return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\n", "\r\n") }
			if !strings.Contains(data, old) {
				old = crlf(old)
			}
			next = crlf(next)
		}
		n := strings.Count(data, old)
		if n == 0 || n > 1 && a["replace_all"] != true {
			return "", fmt.Errorf("found %d matches, require one or replace_all", n)
		}
		w.new = []byte(strings.ReplaceAll(data, old, next))
	default:
		return "", fmt.Errorf("unknown change")
	}
	// Check the serialized checkpoint before making a destructive change.
	if _, e = json.Marshal(Changes{p: w}); e != nil {
		return "", e
	}
	if e = commit([]replacement{w}); e != nil {
		return "", e
	}
	t.record(w)
	return name + " " + file, nil
}

func (pool *Sessions) Stop(id int) error {
	pool.mu.Lock()
	s := pool.live[id]
	pool.mu.Unlock()
	if s == nil {
		return fmt.Errorf("unknown session %d", id)
	}
	s.kill()
	<-s.done
	return nil
}
func (t *Tools) Run(ctx context.Context, name string, a Object) (string, error) {
	id := Num(a, "session_id", Num(a, "task_id", 0))
	delay := Num(a, "yield_time_ms", 1000)
	var input string
	switch name {
	case "Bash", "PowerShell":
		dir, e := t.Resolve(Str(a, "workdir"))
		if e != nil {
			return "", e
		}
		ms := min(600000, max(1, Num(a, "timeout", 120000)))
		command := Str(a, "command")
		if command == "" {
			return "", fmt.Errorf("missing command")
		}
		id, e = t.Sessions.Start(ctx, command, dir)
		if e != nil {
			return "", e
		}
		t.Sessions.mu.Lock()
		s := t.Sessions.live[id]
		t.Sessions.mu.Unlock()
		timer := time.AfterFunc(time.Duration(ms)*time.Millisecond, s.kill)
		delay = min(ms+200, Num(a, "yield_time_ms", 10000))
		if a["run_in_background"] == true {
			delay = 0
		}
		go func() { <-s.done; timer.Stop() }()
	case "BashInput":
		input = Str(a, "input")
	case "BashOutput":
	case "TaskStop":
		return "stopped", t.Sessions.Stop(id)
	default:
		return "", fmt.Errorf("unknown command tool %s", name)
	}
	v, e := t.Poll(ctx, id, input, delay, Num(a, "max_output_tokens", 4096))
	return JSON(v), e
}

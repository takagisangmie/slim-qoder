package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func TestParallelAgents(t *testing.T) {
	a := fresh(t)
	var started atomic.Int32
	barrier := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q obj
		json.NewDecoder(r.Body).Decode(&q)
		msgs := q["messages"].([]any)
		if len(msgs) > 2 {
			if !strings.Contains(tools.JSON(msgs), "branch answer") {
				t.Error("missing result")
			}
			fmt.Fprint(w, `{"choices":[{"message":{"content":"merged"}}]}`)
			return
		}
		if strings.Contains(tools.JSON(msgs), "root query") {
			var calls []obj
			for i, kind := range []string{"Explore", "Plan"} {
				id := fmt.Sprint(i)
				calls = append(calls, obj{"id": id, "function": obj{"name": "Agent", "arguments": tools.JSON(obj{"name": id, "subagent_type": kind, "prompt": "look around"})}})
			}
			fmt.Fprint(w, tools.JSON(obj{"choices": []obj{{"message": obj{"tool_calls": calls}}}}))
			return
		}
		if started.Add(1) == 2 {
			close(barrier)
		}
		select {
		case <-barrier:
		case <-time.After(3 * time.Second):
			t.Error("serialized delegates")
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"branch answer"}}]}`)
	}))
	defer srv.Close()
	a.Client.BaseURL = srv.URL
	if v, e := a.turn(t.Context(), "root query"); e != nil || v != "merged" {
		t.Fatal(v, e)
	}
	if a.team == nil || len(a.team.agents) != 2 || a.team.agents["0"].decide("Write", nil) != "deny" {
		t.Fatal("agent isolation")
	}
	if _, e := a.delegate(t.Context(), "SendMessage", obj{"recipient": "0", "message": "next"}); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < cap(a.team.quota); i++ {
		a.team.quota <- struct{}{}
	}
	if _, e := a.delegate(t.Context(), "Agent", obj{}); e == nil {
		t.Fatal("quota")
	}
	a.team.agents["0"].depth = 2
	if _, e := a.team.agents["0"].delegate(t.Context(), "Agent", obj{}); e == nil || !strings.Contains(e.Error(), "depth") {
		t.Fatal(e)
	}
}

func TestHookLifecycle(t *testing.T) {
	a := fresh(t)
	cmd := "cat >> hook.log"
	if runtime.GOOS == "windows" {
		cmd = `[IO.File]::AppendAllText((Join-Path (Get-Location) 'hook.log'),[Console]::In.ReadToEnd())`
	}
	a.Config.Hooks = map[string]json.RawMessage{}
	for _, event := range []string{"PreToolUse", "PostToolUse", "Stop", "StopFailure"} {
		a.Config.Hooks[event] = json.RawMessage(tools.JSON(cmd))
	}
	if _, _, e := a.execute(t.Context(), "TaskList", obj{}); e != nil {
		t.Fatal(e)
	}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) > 1 {
			w.WriteHeader(400)
			return
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"done"}}]}`)
	}))
	defer srv.Close()
	a.Client.BaseURL = srv.URL
	if _, e := a.turn(t.Context(), "first"); e != nil {
		t.Fatal(e)
	}
	if _, e := a.turn(t.Context(), "again"); e == nil {
		t.Fatal("no failure")
	}
	b, e := os.ReadFile(filepath.Join(a.Root, "hook.log"))
	if e != nil {
		t.Fatal(e)
	}
	for event := range a.Config.Hooks {
		if !strings.Contains(string(b), `"hook_event_name":"`+event+`"`) {
			t.Fatal(string(b))
		}
	}
}
func TestImageAndSearch(t *testing.T) {
	a := fresh(t)
	put(t, a.Root, "a.png", "\x89PNG\r\n\x1a\nsample")
	put(t, a.Root, "src/a.go", "line1\nline2\nline3\n")
	if b, e := attachment(a.T, "a.png"); e != nil || b.Image == nil {
		t.Fatal(e)
	}
	if _, b, e := a.execute(t.Context(), "Read", obj{"file_path": "a.png"}); e != nil || b == nil {
		t.Fatal(e)
	}
	got, _, e := a.execute(t.Context(), "Read", obj{"file_path": "src/a.go", "offset": 2, "max_tokens": 2})
	if e != nil || got != "2: line2" {
		t.Fatal(got, e)
	}
	files, e := a.T.Glob(t.Context(), obj{"pattern": "**/*.go"})
	if e != nil || files != "src/a.go" {
		t.Fatal(files, e)
	}
	t.Setenv("QODER_DISABLE_EMBEDDED_RG", "1")
	text, e := a.T.Search(t.Context(), obj{"pattern": "line2", "glob": "src/**/*.go"})
	if e != nil || !strings.Contains(text, "a.go:2:line2") {
		t.Fatal(e, text)
	}
}

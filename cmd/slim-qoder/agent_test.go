package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func fresh(t *testing.T) *agent {
	dir := t.TempDir()
	a := &agent{T: &tools.Tools{Root: dir}, Root: dir, Store: t.TempDir(), S: session{ID: "sample", Model: "model-one"}, Client: provider.Client{Provider: "openai", Key: "dummy-key"}, MaxTurns: 12, Window: 180000, Mode: "default"}
	t.Cleanup(a.close)
	return a
}
func put(t *testing.T, root, path, data string) {
	p := filepath.Join(root, path)
	if e := os.MkdirAll(filepath.Dir(p), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(p, []byte(data), 0600); e != nil {
		t.Fatal(e)
	}
}
func TestStableAcrossTurns(t *testing.T) {
	a := fresh(t)
	put(t, a.Root, ".qoder/rules/always.md", "---\nalwaysApply: true\n---\nBASE")
	put(t, a.Root, ".qoder/rules/go.mdc", "---\ntype: glob\npaths:\n  - 'src/**/*.go'\n---\nGO ONLY")
	put(t, a.Root, ".qoder/rules/manual.md", "---\ntrigger: manual\n---\nMANUAL")
	put(t, a.Root, "AGENTS.md", "ROOT")
	put(t, a.Root, "src/AGENTS.override.md", "NESTED")
	put(t, a.Root, "src/a.go", "package main")
	put(t, a.Root, "spaces 中文.txt", "Unicode")
	var requests []obj
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req obj
		_ = json.NewDecoder(r.Body).Decode(&req)
		requests = append(requests, req)
		fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()
	a.Client.BaseURL = srv.URL
	for _, p := range []string{`Inspect @"spaces 中文.txt"`, "/plan on", "Inspect @src/a.go @rule:manual", "/help"} {
		if _, e := a.turn(t.Context(), p); e != nil {
			t.Fatal(e)
		}
	}
	if _, e := a.turn(t.Context(), "/unknown"); e == nil || len(requests) != 2 {
		t.Fatal(e, len(requests))
	}
	a1, a2 := requests[0]["messages"].([]any), requests[1]["messages"].([]any)
	if !reflect.DeepEqual(a1[0], a2[0]) || !reflect.DeepEqual(requests[0]["tools"], requests[1]["tools"]) {
		t.Fatal("system/tool mutation")
	}
	if !reflect.DeepEqual(a1, a2[:len(a1)]) {
		t.Fatal("changed earlier turn")
	}
	x, y := tools.JSON(a1), tools.JSON(a2)
	if strings.Contains(x, "GO ONLY") || strings.Contains(x, "MANUAL") {
		t.Fatal(x)
	}
	for _, want := range []string{"BASE", "ROOT", "NESTED", "GO ONLY", "MANUAL", "Unicode", "Plan mode"} {
		if !strings.Contains(y, want) {
			t.Fatal(want, y)
		}
	}
	expected := strings.Fields("Read Edit Write Delete Grep Glob Bash PowerShell BashOutput BashInput TaskStop WebFetch EnterPlanMode ExitPlanMode EnterWorktree ExitWorktree TaskCreate TaskGet TaskUpdate TaskList TodoWrite AskUserQuestion Agent SendMessage ListAgents CreateGoal GetGoal UpdateGoal CronCreate CronList CronDelete Skill mcp_list mcp_get mcp_call list_resources read_resource")
	var actual []string
	for _, item := range catalog {
		actual = append(actual, item.Name)
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatal(actual)
	}
	put(t, a.Root, "AGENTS.md", strings.Repeat("A", 60000))
	put(t, a.Root, ".qoder/rules/always.md", strings.Repeat("X", 50000))
	if n := len(instructions(a.T, "", nil)); n != 32768+24576 {
		t.Fatal(n)
	}
}
func TestDecisionsAndReapproval(t *testing.T) {
	a := fresh(t)
	for _, tc := range []struct{ mode, edit, run string }{
		{"default", "ask", "ask"}, {"accept_edits", "allow", "ask"}, {"dont_ask", "deny", "deny"}, {"bypass_permissions", "allow", "allow"}, {"auto", "allow", "ask"}, {"yolo", "allow", "allow"}} {
		a.Mode = normalize(tc.mode)
		if a.decide("Edit", nil) != tc.edit || a.decide("Bash", obj{"command": "build"}) != tc.run || a.decide("Read", nil) != "allow" {
			t.Fatal(tc)
		}
	}
	a.Config.Permissions = permissions{Deny: []string{"Bash(git push:*)"}, Ask: []string{"Bash(git log)"}, Allow: []string{"Bash(git:*)"}}
	a.Mode = "default"
	for input, want := range map[string]string{"git log | git push origin": "deny", "git log && git status": "ask", "git diff; git status": "allow", "git show; other": "ask", "gitplus": "ask"} {
		if got := a.decide("Bash", obj{"command": input}); got != want {
			t.Fatal(input, got, want)
		}
	}
	answers := []string{"e", `{"command":"git push origin"}`}
	a.ask = func(string) (string, error) { v := answers[0]; answers = answers[1:]; return v, nil }
	if _, e := a.approve("Bash", obj{"command": "git log"}); e == nil || len(answers) != 0 {
		t.Fatal("edited denial bypassed")
	}
}
func TestCheckpointRestore(t *testing.T) {
	a := fresh(t)
	a.Mode = "accept_edits"
	put(t, a.Root, "a", "a\r\nb\r\na\r\n")
	invoke := func(name string, in obj) error { _, _, e := a.execute(t.Context(), name, in); return e }
	args := obj{"file_path": "a", "old_string": "a\n", "new_string": "x\n"}
	if invoke("Edit", args) == nil || invoke("Delete", args) == nil {
		t.Fatal("ambiguous edit or untracked delete")
	}
	args["replace_all"] = true
	if e := invoke("Edit", args); e != nil {
		t.Fatal(e)
	}
	put(t, a.Root, ".git/HEAD", "ref: refs/heads/main")
	if e := invoke("Delete", args); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(filepath.Join(a.Root, "a")); !os.IsNotExist(e) {
		t.Fatal(e)
	}
	if _, e := a.local("/plan on"); e != nil {
		t.Fatal(e)
	}
	a.S = session{}
	if e := a.load("last", false); e != nil || !a.S.Plan || a.S.Model != "model-one" {
		t.Fatal(e, a.S)
	}
	if _, e := a.local("/rewind"); e != nil {
		t.Fatal(e)
	}
	data, _ := os.ReadFile(filepath.Join(a.Root, "a"))
	if string(data) != "x\r\nb\r\nx\r\n" {
		t.Fatal(string(data))
	}
	put(t, a.Root, "a", "manual edit")
	if _, e := a.local("/rewind"); e == nil {
		t.Fatal("overwrote unrelated edit")
	}
	if e := invoke("Write", obj{"file_path": "../escape", "content": "x"}); e == nil {
		t.Fatal("escape")
	}
}
func TestCompaction(t *testing.T) {
	if threshold(180000) != 167000 || threshold(500000) != 475000 {
		t.Fatal("threshold")
	}
	s := session{}
	for i := 0; i < 3; i++ {
		if s.compact(false, 13001) == nil {
			t.Fatal("uncompacted")
		}
	}
	if s.Breaker.Failures != 3 {
		t.Fatal(s.Breaker)
	}
	s = session{}
	pair := []provider.Message{{Role: "assistant", Content: []provider.Block{{Type: "tool_use", ID: "abc", Name: "Read"}}}, {Role: "user", Content: []provider.Block{{Type: "tool_result", ToolUseID: "abc"}}}}
	s.Messages = append(s.Messages, provider.Text("user", strings.Repeat("x", 20000)))
	for i := 1; i <= 4; i++ {
		s.Breaker.Turns = i
		s.Messages = append(s.Messages, provider.Text("user", strings.Repeat("y", 20000)))
		s.Messages = append(s.Messages, pair...)
		if e := s.compact(false, 13001); e != nil {
			t.Fatal(e)
		}
		if !reflect.DeepEqual(s.Messages[1:], pair) {
			t.Fatal("lost pair")
		}
	}
	if s.Breaker.Rapid != 3 || s.compact(false, 13001) == nil {
		t.Fatal(s.Breaker)
	}
}
func TestLoopLimits(t *testing.T) {
	for _, tc := range []struct {
		reply string
		calls int32
	}{
		{`{"choices":[{"message":{"content":"xx"},"finish_reason":"length"}]}`, 3},
		{`{"choices":[{"message":{"tool_calls":[{"id":"1","function":{"name":"TaskList","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`, 5},
	} {
		a := fresh(t)
		var count atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { count.Add(1); fmt.Fprint(w, tc.reply) }))
		a.Client.BaseURL = srv.URL
		_, e := a.turn(t.Context(), "go")
		srv.Close()
		if e == nil || count.Load() != tc.calls {
			t.Fatal(e, count.Load())
		}
	}
}
func TestPasteAndCompletion(t *testing.T) {
	a := fresh(t)
	history = []string{"past"}
	defer func() { history = nil }()
	for input, want := range map[string]string{"\x1b[200~line1\r\nline2\x1b[201~\n": "line1\nline2", "\x1b[A\n": "past", "draft\x1b[A\x1b[B\n": "draft", "/he\t\n": "/help"} {
		got, e := readPrompt(bufio.NewReader(strings.NewReader(input)), io.Discard, a.T)
		if e != nil || got != want {
			t.Fatal(got, e)
		}
	}
}
func TestSkillsTasksGoalsCron(t *testing.T) {
	a := fresh(t)
	put(t, a.Root, ".qoder/skills/demo/SKILL.md", "Do demo")
	run := func(n string, v obj) string {
		x, e := a.action(t.Context(), n, v)
		if e != nil {
			t.Fatal(e)
		}
		return x
	}
	if !strings.Contains(run("Skill", obj{"skill": "demo"}), "Do demo") {
		t.Fatal("skill")
	}
	run("TaskCreate", obj{"subject": "repair"})
	run("TaskUpdate", obj{"taskId": "1", "status": "done"})
	if !strings.Contains(run("TaskList", nil), "done") {
		t.Fatal("tasks")
	}
	run("CreateGoal", obj{"objective": "fix"})
	run("UpdateGoal", obj{"status": "complete"})
	if !strings.Contains(run("GetGoal", nil), "complete") {
		t.Fatal("goal")
	}
	run("CronCreate", obj{"cron": "* * * * *", "prompt": "hello"})
	if !strings.Contains(a.S.due(time.Now().Add(time.Minute)), "hello") || len(a.S.Jobs) != 0 {
		t.Fatal("schedule")
	}
}
func TestWebFetch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "demo") }))
	defer srv.Close()
	a := fresh(t)
	if _, e := a.T.Fetch(t.Context(), srv.URL); e == nil {
		t.Fatal("loopback permitted")
	}
	a.T.PrivateWeb = true
	if s, e := a.T.Fetch(t.Context(), srv.URL); e != nil || !bytes.Equal([]byte(s), []byte("demo")) {
		t.Fatal(s, e)
	}
}

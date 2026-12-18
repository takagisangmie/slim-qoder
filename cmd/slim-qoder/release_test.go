package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/takagisangmie/slim-qoder/internal/security"
)

func binary(t *testing.T) string {
	if v := os.Getenv("QODER_CLONE_BIN"); v != "" {
		if !filepath.IsAbs(v) {
			v = filepath.Join("../..", v)
		}
		abs, e := filepath.Abs(v)
		if e != nil {
			t.Fatal(e)
		}
		return abs
	}
	p := filepath.Join(t.TempDir(), "slim-qoder")
	if runtime.GOOS == "windows" {
		p += ".exe"
	}
	cmd := exec.Command("go", "build", "-buildvcs=false", "-o", p, ".")
	cmd.Env = append(security.Env(), "CGO_ENABLED=0")
	if b, e := cmd.CombinedOutput(); e != nil {
		t.Fatal(e, string(b))
	}
	return p
}
func TestReleaseContract(t *testing.T) {
	exe := binary(t)
	scan := func(path string) {
		b, e := os.ReadFile(path)
		if e != nil {
			t.Fatal(e)
		}
		for _, bad := range []string{"qoder.sh", "qoder.com", "qoder.cn", "qoder.ai", "qoder-ide.oss-", "/otel/v1/logs", "/sash/api/v1/metrics/events", "/api/v1/tracking", "ai_code.commit", "cloudevents-batch", "opentelemetry.io", "qodercli-back-flow", "api/telemetry"} {
			if bytes.Contains(b, []byte(bad)) {
				t.Errorf("%s contains %q", path, bad)
			}
		}
	}
	scan(exe)
	for _, dir := range []string{"../../cmd", "../../internal"} {
		if e := filepath.WalkDir(dir, func(p string, d os.DirEntry, e error) error {
			if e != nil {
				return e
			}
			if strings.HasSuffix(p, ".go") && !strings.HasSuffix(p, "_test.go") {
				scan(p)
			}
			return nil
		}); e != nil {
			t.Fatal(e)
		}
	}
	root, home := t.TempDir(), t.TempDir()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer private-test-key" {
			t.Error("auth/path")
		}
		var q obj
		json.NewDecoder(r.Body).Decode(&q)
		if q["max_tokens"] != float64(1536) || q["model"] != "deepseek/deepseek-v4.1-flash" {
			t.Error(q["max_tokens"], q["model"])
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"done private-test-key"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()
	run := func(ok bool, stdin string, args ...string) string {
		cmd := exec.CommandContext(t.Context(), exe, args...)
		cmd.Dir = root
		cmd.Stdin = strings.NewReader(stdin)
		for _, v := range security.Env() {
			k, _, _ := strings.Cut(strings.ToUpper(v), "=")
			if !strings.HasPrefix(k, "QODER_") && !strings.HasPrefix(k, "OPENAI_") && !strings.HasPrefix(k, "ANTHROPIC_") {
				cmd.Env = append(cmd.Env, v)
			}
		}
		cmd.Env = append(cmd.Env, "QODER_HOME="+home, "QODER_MAX_TOKENS=1536", "QODER_BASE_URL="+srv.URL, "QODER_PROVIDER=openai")
		cmd.Stderr = io.Discard
		b, e := cmd.Output()
		if ok != (e == nil) || bytes.Contains(b, []byte("private-test-key")) {
			t.Fatal(args, e, string(b))
		}
		return strings.TrimSpace(string(b))
	}
	if got := run(true, "", "--version"); got != "slim-qoder 1.2.0-slim.1" {
		t.Fatal(got)
	}
	if runtime.GOOS == "windows" && os.Getenv("QODER_CLONE_BIN") != "" {
		if got := run(true, "", "doctor"); !strings.Contains(got, `"embedded":true`) {
			t.Fatal(got)
		}
	}
	run(true, "private-test-key\n", "auth", "login", "--global", "--model", "deepseek/deepseek-v4.1-flash")
	if v := run(true, "", "auth", "status"); !strings.Contains(v, "[REDACTED]") {
		t.Fatal(v)
	}
	run(true, "", "-p", "/help")
	run(false, "", "-p", "/misspelled")
	if calls.Load() != 0 {
		t.Fatal(calls.Load())
	}
	got := run(true, "", "--plan", "-p", "inspect", "--output-format", "json")
	var reply obj
	if json.Unmarshal([]byte(got), &reply) != nil || reply["plan"] != true || reply["result"] != "done [REDACTED]" {
		t.Fatal(got)
	}
	if got := run(true, "", "-p", "/status", "-c"); !strings.Contains(got, `"plan":true`) {
		t.Fatal(got)
	}
	if got := run(true, "", "--resume", str(reply, "session_id"), "--print", "next", "--output-format", "stream-json"); !strings.Contains(got, `"type":"assistant"`) || !strings.Contains(got, `"type":"result"`) {
		t.Fatal(got)
	}
	id := run(true, "", "fork")
	if !strings.Contains(run(true, "", "sessions", "list"), id) {
		t.Fatal(id)
	}
	run(true, "", "auth", "logout", "--global")
	if calls.Load() != 2 {
		t.Fatal(calls.Load())
	}
}

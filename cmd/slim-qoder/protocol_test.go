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
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func TestMain(m *testing.M) {
	if os.Getenv("SLIM_FIXTURE") != "1" {
		os.Exit(m.Run())
	}
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		var v obj
		_ = json.Unmarshal(sc.Bytes(), &v)
		if v["id"] == nil {
			continue
		}
		fmt.Println(tools.JSON(obj{"id": v["id"], "jsonrpc": "2.0", "result": obj{"seen": v["method"], "env": os.Getenv("QODER_API_KEY")}}))
		if v["method"] != "initialize" {
			os.Exit(0)
		}
	}
	os.Exit(0)
}
func TestStdioReconnect(t *testing.T) {
	a := fresh(t)
	t.Setenv("QODER_API_KEY", "test-secret")
	exe, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	a.Config.MCPServers = map[string]server{"test": {Command: exe, Env: map[string]string{"SLIM_FIXTURE": "1"}}}
	for _, tool := range []string{"list_resources", "read_resource", "mcp_list"} {
		s, e := a.mcp(t.Context(), tool, obj{"server": "test", "uri": "sample"})
		if e != nil || !strings.Contains(s, "seen") || strings.Contains(s, "test-secret") {
			t.Fatal(s, e)
		}
	}
}
func TestStrictMCP(t *testing.T) {
	var attempts, initCount, actions atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req obj
		json.NewDecoder(r.Body).Decode(&req)
		if r.Header.Get("Accept") != "application/json, text/event-stream" || r.Header.Get("Content-Type") != "application/json" {
			t.Error(r.Header)
		}
		method := str(req, "method")
		if method == "initialize" {
			initCount.Add(1)
			w.Header().Set("Mcp-Session-Id", "unique")
		} else if r.Header.Get("Mcp-Session-Id") != "unique" || r.Header.Get("MCP-Protocol-Version") != "2025-06-18" {
			t.Error("missing session")
		}
		if method == "notifications/initialized" {
			w.WriteHeader(202)
			return
		}
		if method == "tools/list" && attempts.Add(1) == 1 {
			return
		}
		if method == "tools/call" {
			actions.Add(1)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "event: message\ndata: %s\n\n", tools.JSON(obj{"id": req["id"], "jsonrpc": "2.0", "result": obj{"tools": []obj{{"name": "ping"}}}}))
	}))
	defer srv.Close()
	a := fresh(t)
	a.Config.MCPServers = map[string]server{"s": {URL: srv.URL}}
	s, e := a.mcp(t.Context(), "mcp_get", obj{"name": "ping"})
	if e != nil || !strings.Contains(s, "ping") || initCount.Load() != 2 {
		t.Fatal(s, e, initCount.Load())
	}
	if _, e = a.mcp(t.Context(), "mcp_call", obj{"name": "ping"}); e == nil || actions.Load() != 1 {
		t.Fatal(e, actions.Load())
	}
}
func TestACPFlow(t *testing.T) {
	a := fresh(t)
	var b bytes.Buffer
	for i, method := range []string{"initialize", "session/new", "session/load", "session/resume", "session/fork", "session/list", "session/prompt"} {
		fmt.Fprintln(&b, tools.JSON(obj{"jsonrpc": "2.0", "id": i, "method": method, "params": obj{"prompt": []obj{{"type": "text", "text": "/help"}}}}))
	}
	var out bytes.Buffer
	if e := a.acp(t.Context(), &b, &out); e != nil {
		t.Fatal(e)
	}
	if strings.Contains(out.String(), `"error"`) || !strings.Contains(out.String(), "end_turn") || len(a.list()) != 2 {
		t.Fatal(out.String())
	}
}
func TestACPCancel(t *testing.T) {
	a := fresh(t)
	started := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		close(started)
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}))
	defer srv.Close()
	a.Client.BaseURL = srv.URL
	rd, wr := io.Pipe()
	defer rd.Close()
	defer wr.Close()
	done := make(chan error, 1)
	var out bytes.Buffer
	go func() { done <- a.acp(t.Context(), rd, &out) }()
	fmt.Fprintln(wr, `{"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{"prompt":"stream"}}`)
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("no request")
	}
	fmt.Fprintln(wr, `{"jsonrpc":"2.0","method":"session/cancel"}`)
	wr.Close()
	select {
	case e := <-done:
		if e != nil || !strings.Contains(out.String(), "cancelled") {
			t.Fatal(e, out.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("not cancelled")
	}
}

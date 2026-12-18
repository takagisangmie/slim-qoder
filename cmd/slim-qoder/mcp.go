package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

type server struct {
	URL, Command string
	Args         []string
	Env, Headers map[string]string
}
type peer struct {
	server
	id       int
	sid      string
	protocol string
	proc     *tools.PipeProcess
	scan     *bufio.Scanner
	ready    bool
}

func (p *peer) close() {
	if p.proc != nil {
		p.proc.Close()
		p.proc = nil
	}
	p.sid = ""
	p.ready = false
}
func scanner(r io.Reader) *bufio.Scanner {
	s := bufio.NewScanner(r)
	s.Buffer(make([]byte, 4096), 4<<20)
	return s
}
func (p *peer) exchange(ctx context.Context, method string, params obj) (string, error) {
	p.id++
	notice := strings.HasPrefix(method, "notifications/")
	req := obj{"jsonrpc": "2.0", "method": method, "params": params}
	if !notice {
		req["id"] = p.id
	}
	b, _ := json.Marshal(req)
	var sc *bufio.Scanner
	if p.URL != "" {
		r, e := http.NewRequestWithContext(ctx, "POST", p.URL, bytes.NewReader(b))
		if e != nil {
			return "", e
		}
		for k, v := range p.Headers {
			r.Header.Set(k, v)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		if p.sid != "" {
			r.Header.Set("Mcp-Session-Id", p.sid)
		}
		if method != "initialize" {
			r.Header.Set("MCP-Protocol-Version", first(p.protocol, "2025-06-18"))
		}
		client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, e := client.Do(r)
		if e != nil {
			return "", e
		}
		defer res.Body.Close()
		if res.StatusCode == 404 && p.sid != "" {
			return "", io.EOF
		}
		if res.StatusCode/100 != 2 {
			return "", fmt.Errorf("MCP HTTP %d", res.StatusCode)
		}
		if method == "initialize" {
			p.sid = res.Header.Get("Mcp-Session-Id")
		}
		if notice {
			return "", nil
		}
		if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
			sc = scanner(res.Body)
		} else {
			var raw json.RawMessage
			if e = json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&raw); e != nil {
				return "", e
			}
			sc = scanner(strings.NewReader(tools.JSON(raw)))
		}
	} else {
		if _, e := p.proc.In.Write(append(b, '\n')); e != nil {
			return "", fmt.Errorf("MCP transport closed (%v): %w", e, io.ErrClosedPipe)
		}
		if notice {
			return "", nil
		}
		sc = p.scan
	}
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "data:") {
			line = strings.TrimSpace(line[5:])
		}
		if line == "" || strings.HasPrefix(line, ":") || strings.HasPrefix(line, "event:") {
			continue
		}
		var reply struct {
			ID            any
			Result, Error json.RawMessage
			JSONRPC       string
		}
		if json.Unmarshal([]byte(line), &reply) != nil || reply.JSONRPC != "2.0" {
			return "", fmt.Errorf("invalid MCP reply")
		}
		if reply.ID == nil {
			continue
		}
		if reply.ID != float64(p.id) {
			return "", fmt.Errorf("MCP id mismatch")
		}
		if len(reply.Error) > 0 && string(reply.Error) != "null" {
			return "", fmt.Errorf("MCP error %s", reply.Error)
		}
		if len(reply.Result) == 0 {
			return "", fmt.Errorf("missing MCP result")
		}
		if method == "initialize" {
			var data obj
			if e := json.Unmarshal(reply.Result, &data); e != nil {
				return "", e
			}
			p.protocol = str(data, "protocolVersion")
		}
		return string(reply.Result), nil
	}
	if e := sc.Err(); e != nil {
		return "", e
	}
	return "", io.EOF
}
func (p *peer) call(ctx context.Context, root, method string, params obj) (string, error) {
	if p.proc != nil && p.proc.Exited() {
		p.close()
	}
	if p.URL == "" && p.proc == nil {
		proc, e := tools.StartPipe(root, p.Command, p.Args, p.Env)
		if e != nil {
			return "", e
		}
		p.proc = proc
		p.scan = scanner(proc.Out)
	}
	if p.proc != nil {
		stop := context.AfterFunc(ctx, p.proc.Close)
		defer stop()
	}
	if !p.ready {
		if _, e := p.exchange(ctx, "initialize", obj{"protocolVersion": "2025-06-18", "capabilities": obj{}, "clientInfo": obj{"name": "slim-qoder", "version": version}}); e != nil {
			return "", e
		}
		if _, e := p.exchange(ctx, "notifications/initialized", obj{}); e != nil {
			return "", e
		}
		p.ready = true
	}
	return p.exchange(ctx, method, params)
}
func (a *agent) closePeers() {
	for _, p := range a.peers {
		p.close()
	}
	a.peers = nil
}
func (a *agent) mcp(ctx context.Context, name string, in obj) (string, error) {
	key := str(in, "server")
	if key == "" && len(a.Config.MCPServers) == 1 {
		for k := range a.Config.MCPServers {
			key = k
		}
	}
	if name == "mcp_list" && key == "" {
		var names []string
		for k := range a.Config.MCPServers {
			names = append(names, k)
		}
		return tools.JSON(names), nil
	}
	s, ok := a.Config.MCPServers[key]
	if !ok {
		return "", fmt.Errorf("unknown MCP server %s", key)
	}
	for _, v := range s.Headers {
		security.Register(v)
	}
	if a.peers == nil {
		a.peers = map[string]*peer{}
	}
	p := a.peers[key]
	if p == nil {
		p = &peer{server: s}
		a.peers[key] = p
	}
	method := "tools/list"
	params := obj{}
	switch name {
	case "list_resources":
		method = "resources/list"
	case "read_resource":
		method = "resources/read"
		params["uri"] = str(in, "uri")
	case "mcp_call":
		method = "tools/call"
		params["name"] = first(str(in, "name"), str(in, "tool"))
		args, _ := in["arguments"].(obj)
		if args == nil {
			args = obj{}
		}
		params["arguments"] = args
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for attempt := 0; ; attempt++ {
		v, e := p.call(ctx, a.T.Root, method, params)
		if e != nil {
			p.close()
			// A lost response to tools/call may represent a completed external action.
			if method != "tools/call" && attempt == 0 && (errors.Is(e, io.EOF) || errors.Is(e, io.ErrUnexpectedEOF) || errors.Is(e, io.ErrClosedPipe)) {
				continue
			}
			return "", e
		}
		if name == "mcp_get" {
			var list struct{ Tools []obj }
			if e = json.Unmarshal([]byte(v), &list); e != nil {
				return "", e
			}
			for _, t := range list.Tools {
				if t["name"] == str(in, "name") {
					return tools.JSON(t), nil
				}
			}
			return "", fmt.Errorf("tool not found")
		}
		return v, nil
	}
}

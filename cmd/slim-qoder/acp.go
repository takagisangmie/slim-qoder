package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"

	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func (a *agent) acp(ctx context.Context, r io.Reader, w io.Writer) error {
	var mu, write sync.Mutex
	var wg sync.WaitGroup
	var cancel context.CancelFunc
	var active string
	send := func(v obj) { write.Lock(); defer write.Unlock(); fmt.Fprintln(w, security.Redact(tools.JSON(v))) }
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 4096), 8<<20)
	initialModel := a.S.Model
	initialPlan := a.S.Plan
	for sc.Scan() {
		var q struct {
			ID     json.RawMessage
			Method string
			Params obj
		}
		e := json.Unmarshal(sc.Bytes(), &q)
		reply := func(result any, code int, msg string) {
			if q.ID == nil && code != -32700 {
				return
			}
			out := obj{"jsonrpc": "2.0", "id": q.ID}
			if code != 0 {
				out["error"] = obj{"code": code, "message": msg}
			} else {
				out["result"] = result
			}
			send(out)
		}
		if e != nil {
			reply(nil, -32700, "parse error")
			continue
		}
		method := strings.TrimPrefix(q.Method, "session/")
		p := q.Params
		id := first(str(p, "sessionId"), str(p, "session_id"), str(p, "id"))
		mu.Lock()
		if method == "cancel" {
			if cancel != nil && (id == "" || active == id) {
				cancel()
			}
			mu.Unlock()
			reply(obj{}, 0, "")
			continue
		}
		if cancel != nil {
			mu.Unlock()
			reply(nil, -32000, "session busy")
			continue
		}
		mu.Unlock()
		var res any = obj{}
		switch method {
		case "initialize":
			res = obj{"protocolVersion": 1, "agentInfo": obj{"name": "slim-qoder", "version": version}, "agentCapabilities": obj{"loadSession": true, "sessionCapabilities": obj{"list": obj{}, "fork": obj{}, "resume": obj{}}}}
		case "new", "load", "fork", "resume":
			a.close()
			a.T.Sessions.Reset()
			a.grants = nil
			if method == "new" {
				a.T.Root = a.Root
				a.S = session{ID: rand.Text(), Model: initialModel, Plan: initialPlan}
			} else {
				if id == "" {
					id = a.S.ID
				}
				e = a.load(id, method == "fork")
			}
			if e == nil {
				e = a.save()
			}
			res = obj{"sessionId": a.S.ID, "model": a.S.Model, "plan": a.S.Plan}
		case "list":
			res = obj{"sessions": a.list()}
		case "prompt":
			if id != "" && id != a.S.ID {
				e = a.load(id, false)
				if e != nil {
					break
				}
			}
			text := str(p, "prompt")
			if blocks, ok := p["prompt"].([]any); ok {
				for _, b := range blocks {
					v, _ := b.(obj)
					text += str(v, "text")
				}
			}
			if text == "" {
				e = fmt.Errorf("empty prompt")
				break
			}
			current := a.S.ID
			c, stop := context.WithCancel(ctx)
			mu.Lock()
			cancel = stop
			active = current
			mu.Unlock()
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer stop()
				result, e := a.turn(c, text)
				if result != "" {
					send(obj{"jsonrpc": "2.0", "method": "session/update", "params": obj{"sessionId": current, "update": obj{"sessionUpdate": "agent_message_chunk", "content": obj{"type": "text", "text": result}}}})
				}
				mu.Lock()
				cancel = nil
				active = ""
				mu.Unlock()
				if c.Err() != nil {
					reply(obj{"stopReason": "cancelled"}, 0, "")
				} else if e != nil {
					reply(nil, -32001, e.Error())
				} else {
					reply(obj{"stopReason": "end_turn", "text": result}, 0, "")
				}
			}()
			continue
		default:
			reply(nil, -32601, "method not found")
			continue
		}
		if e != nil {
			reply(nil, -32602, e.Error())
		} else {
			reply(res, 0, "")
		}
	}
	wg.Wait()
	return sc.Err()
}

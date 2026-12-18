package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func (a *agent) turn(ctx context.Context, line string) (answer string, err error) {
	if a.depth == 0 && strings.HasPrefix(strings.TrimSpace(line), "/") {
		return a.local(strings.TrimSpace(line))
	}
	if a.Client.Key == "" {
		return "", fmt.Errorf("set QODER_API_KEY or use auth login")
	}
	refs, e := references(line)
	if e != nil {
		return "", e
	}
	stable, dynamic := stage(a.descriptors(line, refs))
	msg := provider.Text("user", dynamic+"\n\n"+line+a.S.due(time.Now()))
	for _, p := range refs {
		if strings.HasPrefix(p, "rule:") {
			continue
		}
		file, err := a.T.Resolve(p)
		if err != nil {
			return "", err
		}
		if _, err = os.Stat(file); os.IsNotExist(err) {
			if limited(a.T, filepath.Join(".qoder", "rules", p+".md"), 1024) != "" || limited(a.T, filepath.Join(".qoder", "rules", p+".mdc"), 1024) != "" {
				continue
			}
		}
		approved, err := a.approve("Read", obj{"file_path": p})
		if err != nil {
			return "", err
		}
		b, err := attachment(a.T, str(approved, "file_path"))
		if err != nil {
			return "", err
		}
		b.Text = security.Redact(b.Text)
		msg.Content = append(msg.Content, b)
	}
	msg.Content[0].Text = security.Redact(msg.Content[0].Text)
	a.S.Messages = append(a.S.Messages, msg)
	defer func() {
		event := "Stop"
		result := answer
		if err != nil {
			event = "StopFailure"
			result = security.Redact(err.Error())
		}
		if e := a.hook(ctx, event, "", nil, result); e != nil && err == nil {
			err = e
		}
		if e := a.save(); e != nil && err == nil {
			err = e
		}
	}()
	var previous string
	count, continuations := 0, 0
	var text strings.Builder
	for i := 0; i < a.MaxTurns; i++ {
		if e = ctx.Err(); e != nil {
			return text.String(), e
		}
		a.S.Breaker.Turns++
		if e = a.S.compact(false, a.Window); e != nil && (a.S.Breaker.Failures >= 3 || a.S.Breaker.Rapid >= 3) {
			return text.String(), e
		}
		request := provider.Request{Model: a.S.Model, System: stable, Tools: catalog, Messages: a.S.Messages}
		client := a.Client
		var pending string
		if a.emit != nil {
			client.Delta = func(kind, delta string) {
				if kind != "text" {
					return
				}
				ready, tail := security.RedactChunk(pending + delta)
				pending = tail
				if ready != "" {
					a.event(obj{"type": "text_delta", "text": ready})
				}
			}
		}
		result, e := client.Do(ctx, request)
		if e == nil && pending != "" {
			a.event(obj{"type": "text_delta", "text": pending})
		}
		if e != nil {
			return text.String(), e
		}
		a.S.LastInput = result.Usage.Input + result.Usage.Output
		m := result.Message
		var calls []provider.Block
		for j, b := range m.Content {
			if b.Type == "tool_use" {
				calls = append(calls, b)
			}
			if b.Type == "text" {
				m.Content[j].Text = security.Redact(b.Text)
			}
		}
		if v := m.Plain(); v != "" {
			text.WriteString(v)
			a.event(obj{"type": "assistant", "text": v, "usage": result.Usage})
		}
		results := make([]provider.Block, 0, len(calls))
		var attachments []provider.Block
		looped := false
		// Independent, read-only delegates can share the same prompt prefix.
		// Dispatch other batches serially, including approvals and hook commands.
		parallel := len(calls) > 1 && len(a.Config.Hooks) == 0
		for _, b := range calls {
			kind := str(b.Input, "subagent_type")
			if b.Name != "Agent" || (kind != "Explore" && kind != "Plan") || a.decide(b.Name, b.Input) != "allow" {
				parallel = false
			}
		}
		if parallel && a.team == nil {
			a.team = &team{quota: make(chan struct{}, 4), agents: map[string]*agent{}}
		}
		var wg sync.WaitGroup
		var changes []string
		for _, b := range calls {
			k := b.Name + "\n" + tools.JSON(b.Input)
			if k == previous {
				count++
			} else {
				count = 1
				previous = k
			}
			var out string
			var image *provider.Block
			var callErr error
			switch {
			case count >= 5 || looped:
				looped = true
				callErr = fmt.Errorf("repeat-call breaker at 5")
			case ctx.Err() != nil:
				callErr = ctx.Err()
			case b.InputError != "":
				callErr = fmt.Errorf("%s", b.InputError)
			case parallel:
				slot := provider.Block{Type: "tool_result", ToolUseID: b.ID}
				a.event(obj{"type": "tool_use", "name": b.Name, "input": b.Input})
				results = append(results, slot)
				dest := &results[len(results)-1]
				wg.Add(1)
				go func() {
					defer wg.Done()
					v, err := a.delegate(ctx, b.Name, b.Input)
					if err != nil {
						dest.IsError = true
						v = err.Error()
					}
					dest.Content = truncate(security.Redact(v), 100000)
				}()
				continue
			default:
				out, image, callErr = a.execute(ctx, b.Name, b.Input)
				if p := str(b.Input, "file_path"); callErr == nil && (p != "" || b.Name == "EnterWorktree" || b.Name == "ExitWorktree" || b.Name == "EnterPlanMode" || b.Name == "ExitPlanMode") {
					changes = append(changes, p)
				}
			}
			if callErr != nil {
				out = security.Redact(callErr.Error())
			}
			if image != nil {
				attachments = append(attachments, *image)
			}
			results = append(results, provider.Block{Type: "tool_result", ToolUseID: b.ID, IsError: callErr != nil, Content: out})
			if !parallel {
				a.event(obj{"type": "tool_result", "name": b.Name, "tool_use_id": b.ID, "content": out, "is_error": callErr != nil})
			}
		}
		wg.Wait()
		if parallel {
			for j, r := range results {
				a.event(obj{"type": "tool_result", "name": calls[j].Name, "tool_use_id": r.ToolUseID, "content": r.Content, "is_error": r.IsError})
			}
		}
		if len(changes) > 0 {
			refs = append(refs, changes...)
			_, next := stage(a.descriptors(line, refs))
			if next != dynamic {
				attachments = append(attachments, provider.Block{Type: "text", Text: security.Redact(next)})
				dynamic = next
			}
		}
		if len(m.Content) > 0 {
			a.S.Messages = append(a.S.Messages, m)
		}
		if len(results) > 0 {
			a.S.Messages = append(a.S.Messages, provider.Message{Role: "user", Content: append(results, attachments...)})
		}
		if looped {
			return text.String(), fmt.Errorf("repeated %s call five times", calls[len(calls)-1].Name)
		}
		if result.StopReason == provider.MaxTokensReason {
			if continuations >= 2 {
				return text.String(), fmt.Errorf("max_tokens reached after two continuations")
			}
			continuations++
			a.S.Messages = append(a.S.Messages, provider.Text("user", "Continue from the cutoff. Do not repeat completed actions."))
			continue
		}
		if len(calls) == 0 {
			return text.String(), nil
		}
	}
	return text.String(), fmt.Errorf("max turns reached (%d)", a.MaxTurns)
}

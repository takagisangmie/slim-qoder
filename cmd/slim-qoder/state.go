package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

const version = "1.2.0-slim.1"

type obj = map[string]any

var str = tools.Str

func first(options ...string) string {
	for _, v := range options {
		if v != "" {
			return v
		}
	}
	return ""
}

type config struct {
	Permissions permissions
	Hooks       map[string]json.RawMessage
	MCPServers  map[string]server
}
type session struct {
	ID        string             `json:"id"`
	Model     string             `json:"model"`
	Plan      bool               `json:"plan"`
	Updated   time.Time          `json:"updated"`
	Messages  []provider.Message `json:"messages"`
	Breaker   breaker
	LastInput int
	History   []tools.Changes
	Tasks     map[string]obj
	Todos     any
	Goal      obj
	Jobs      map[string]schedule
	Tree      string
}
type agent struct {
	S                 session
	Config            config
	T                 *tools.Tools
	Client            provider.Client
	Root, Store, Mode string
	MaxTurns, Window  int
	readOnly          bool
	depth             int
	grants            map[string]bool
	ask               func(string) (string, error)
	emit              func(obj)
	peers             map[string]*peer
	team              *team
	active            sync.Mutex
}
type team struct {
	mu     sync.Mutex
	quota  chan struct{}
	agents map[string]*agent
}

func (a *agent) close() {
	a.closePeers()
	a.T.Sessions.Close()
	if a.depth == 0 && a.team != nil {
		for _, child := range a.team.agents {
			child.close()
		}
		a.team = nil
	}
}
func (a *agent) event(v obj) {
	if a.emit != nil {
		a.emit(v)
	}
}
func storage(home, root string) string {
	return filepath.Join(home, "sessions", fmt.Sprintf("%x", sha256.Sum256([]byte(root)))[:24])
}
func (a *agent) save() error {
	if a.Store == "" || a.depth > 0 {
		return nil
	}
	a.S.Updated = time.Now().UTC()
	b, e := json.Marshal(a.S)
	if e != nil {
		return e
	}
	safe := json.RawMessage(security.Redact(string(b)))
	return security.WritePrivate(filepath.Join(a.Store, a.S.ID+".json"), safe)
}
func validID(id string) bool {
	return id != "" && len(id) <= 128 && !strings.ContainsAny(id, ":./\\ ") && filepath.IsLocal(id)
}
func (a *agent) list() []obj {
	entries, _ := os.ReadDir(a.Store)
	out := []obj{}
	for _, d := range entries {
		if d.Type().IsRegular() && strings.HasSuffix(d.Name(), ".json") {
			b, e := os.ReadFile(filepath.Join(a.Store, d.Name()))
			if e != nil {
				continue
			}
			var meta struct {
				ID, Model, Updated string
				Plan               bool
			}
			if json.Unmarshal(b, &meta) == nil && validID(meta.ID) {
				out = append(out, obj{"id": meta.ID, "sessionId": meta.ID, "model": meta.Model, "updated": meta.Updated, "plan": meta.Plan, "cwd": a.Root})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return str(out[i], "updated") > str(out[j], "updated") })
	return out
}
func (a *agent) load(id string, fork bool) error {
	if id == "last" {
		list := a.list()
		if len(list) == 0 {
			return fmt.Errorf("no sessions")
		}
		id = str(list[0], "id")
	}
	if !validID(id) {
		return fmt.Errorf("invalid session id")
	}
	b, e := os.ReadFile(filepath.Join(a.Store, id+".json"))
	if e != nil {
		return e
	}
	var s session
	if e = json.Unmarshal(b, &s); e != nil {
		return e
	}
	if s.ID != id {
		return fmt.Errorf("session id mismatch")
	}
	root := a.Root
	if s.Tree != "" {
		root, e = security.Safe(a.Root, s.Tree, false)
		if e != nil || !tools.InTree(root) {
			return fmt.Errorf("missing worktree")
		}
	}
	if fork {
		s.ID = rand.Text()
		s.History = nil
	}
	a.close()
	a.T.Sessions.Reset()
	a.S = s
	a.T.Root = root
	a.grants = nil
	return nil
}

func (a *agent) local(line string) (string, error) {
	cmd, arg, _ := strings.Cut(line, " ")
	arg = strings.TrimSpace(arg)
	switch cmd {
	case "/help":
		return commands, nil
	case "/model":
		if arg != "" {
			a.S.Model = arg
		}
		return a.S.Model, a.save()
	case "/plan":
		a.S.Plan = !a.S.Plan
		if arg == "on" || arg == "off" {
			a.S.Plan = arg == "on"
		}
		return fmt.Sprintf("plan=%t", a.S.Plan), a.save()
	case "/status":
		return tools.JSON(obj{"session": a.S.ID, "model": a.S.Model, "plan": a.S.Plan, "mode": a.Mode}), nil
	case "/permissions":
		if arg != "" {
			if !validMode(arg) {
				return "", fmt.Errorf("invalid mode")
			}
			a.Mode = normalize(arg)
		}
		return a.Mode, nil
	case "/history":
		return strings.Join(history, "\n"), nil
	case "/clear":
		a.S.Messages = nil
		a.S.Breaker = breaker{}
		a.S.LastInput = 0
		return "cleared", a.save()
	case "/fork":
		a.close()
		a.T.Sessions.Reset()
		a.grants = nil
		a.S.ID = rand.Text()
		a.S.History = nil
		return a.S.ID, a.save()
	case "/compact":
		if e := a.S.compact(true, a.Window); e != nil {
			return "", e
		}
		return "compacted", a.save()
	case "/rewind":
		n := len(a.S.History)
		if n == 0 {
			return "", fmt.Errorf("no checkpoint")
		}
		if e := a.T.Rewind(a.S.History[n-1:]); e != nil {
			return "", e
		}
		a.S.History = a.S.History[:n-1]
		return "restored checkpoint", a.save()
	case "/quit", "/exit":
		return "", nil
	default:
		return "", fmt.Errorf("unknown command %s (see /help)", cmd)
	}
}
func (a *agent) hook(ctx context.Context, event, name string, in obj, output string) error {
	raw := a.Config.Hooks[event]
	if len(raw) == 0 {
		return nil
	}
	var spec any
	if e := json.Unmarshal(raw, &spec); e != nil {
		return e
	}
	var run func(any) error
	run = func(v any) error {
		switch x := v.(type) {
		case []any:
			for _, item := range x {
				if e := run(item); e != nil {
					return e
				}
			}
		case obj:
			if m := str(x, "matcher"); m != "" && m != "*" && !strings.Contains("|"+m+"|", "|"+name+"|") {
				return nil
			}
			if x["hooks"] != nil {
				return run(x["hooks"])
			}
			return run(x["command"])
		case string:
			c, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			id, e := a.T.Sessions.Start(c, x, a.T.Root)
			if e != nil {
				return e
			}
			data := security.Redact(tools.JSON(obj{"hook_event_name": event, "session_id": a.S.ID, "tool_name": name, "tool_input": in, "tool_response": output}))
			if e = a.T.Sessions.FinishInput(id, data+"\n"); e != nil {
				return e
			}
			res, e := a.T.Poll(c, id, "", 30000, 1024)
			if e != nil {
				return e
			}
			if res["exit_code"] != 0 {
				return fmt.Errorf("%s hook failed %s", event, str(res, "output"))
			}
		default:
			return fmt.Errorf("invalid hook for %s", event)
		}
		return nil
	}
	return run(spec)
}

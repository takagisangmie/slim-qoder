package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

var spec = tools.Spec
var catalog = []provider.Tool{
	spec("Read", "Inspect text lines or a PNG, JPEG, GIF or WebP.", "file_path offset?:integer limit?:integer max_tokens?:integer"),
	spec("Edit", "Replace a unique literal match or all matches.", "file_path old_string new_string replace_all?:boolean"),
	spec("Write", "Create or replace a whole file.", "file_path content"),
	spec("Delete", "Delete a file in a git worktree with a checkpoint.", "file_path"),
	spec("Grep", "Search file contents by regular expression.", "pattern path? glob? offset?:integer limit?:integer"),
	spec("Glob", "Find files using a ** path pattern.", "pattern path?"),
	spec("Bash", "Run the native shell. Timeout in ms defaults to 120000. Poll session_id for background output.", "command timeout?:integer workdir? run_in_background?:boolean yield_time_ms?:integer"),
	spec("PowerShell", "Run PowerShell code.", "command timeout?:integer run_in_background?:boolean"),
	spec("BashOutput", "Poll a running session.", "session_id:integer wait_ms?:integer"),
	spec("BashInput", "Write input to a running session.", "session_id:integer chars submit?:boolean"),
	spec("TaskStop", "Terminate a shell process tree.", "task_id:integer"),
	spec("WebFetch", "Read text from a URL.", "url"),
	spec("EnterPlanMode", "Switch to planning only.", ""),
	spec("ExitPlanMode", "Request execution of a plan.", "plan?"),
	spec("EnterWorktree", "Create a detached git worktree under the project.", "name"),
	spec("ExitWorktree", "Return to the original directory and keep the worktree.", ""),
	spec("TaskCreate", "Create a task.", "subject description?"),
	spec("TaskGet", "Read a task.", "taskId"),
	spec("TaskUpdate", "Change a task.", "taskId status? owner? description?"),
	spec("TaskList", "Show tasks.", ""),
	spec("TodoWrite", "Replace the todo list with objects containing content and status.", "todos:array"),
	spec("AskUserQuestion", "Request an answer from the terminal user.", "question"),
	spec("Agent", "Delegate a prompt to Explore, Plan, general-purpose or fork. Returns a reusable agent ID.", "prompt subagent_type? name?"),
	spec("SendMessage", "Continue a delegated conversation by agent ID.", "recipient message"),
	spec("ListAgents", "List delegated conversations.", ""),
	spec("CreateGoal", "Set an objective.", "objective"),
	spec("GetGoal", "Read the current goal.", ""),
	spec("UpdateGoal", "Update goal progress.", "status"),
	spec("CronCreate", "Schedule a prompt (five-field local time cron, checked at turn boundaries).", "cron prompt recurring?:boolean"),
	spec("CronList", "Show schedules.", ""),
	spec("CronDelete", "Remove a schedule.", "id"),
	spec("Skill", "Load a workspace skill from .qoder/skills.", "skill args?"),
	spec("mcp_list", "List configured servers or available tools on a server.", "server?"),
	spec("mcp_get", "Get a remote tool definition.", "server name"),
	spec("mcp_call", "Invoke an MCP tool.", "server name arguments?:object"),
	spec("list_resources", "List MCP resources.", "server"),
	spec("read_resource", "Fetch an MCP resource.", "server uri"),
}

func (a *agent) execute(ctx context.Context, name string, in obj) (string, *provider.Block, error) {
	v, e := a.approve(name, in)
	if e != nil {
		return "", nil, e
	}
	if e = a.hook(ctx, "PreToolUse", name, v, ""); e != nil {
		return "", nil, e
	}
	a.event(obj{"type": "tool_use", "name": name, "input": v})
	var out string
	var image *provider.Block
	if name == "Read" {
		p := first(str(v, "file_path"), str(v, "path"))
		switch strings.ToLower(filepath.Ext(p)) {
		case ".png", ".jpeg", ".jpg", ".gif", ".webp":
			b, err := a.T.Image(p)
			e = err
			if e == nil {
				out = "Image attached"
				image = &b
			}
		default:
			out, e = a.T.Read(p, min(10000000, max(1, tools.Num(v, "offset", 1))), min(3000, max(1, tools.Num(v, "limit", 2000))))
			out = truncate(out, 4*min(100000, max(1, tools.Num(v, "max_tokens", 8192))))
		}
	} else {
		out, e = a.action(ctx, name, v)
	}
	if e == nil {
		e = a.hook(ctx, "PostToolUse", name, v, out)
	}
	return truncate(security.Redact(out), 100000), image, e
}

func (a *agent) action(ctx context.Context, name string, in obj) (string, error) {
	t := a.T
	s := &a.S
	switch name {
	case "Write", "Delete", "Edit":
		t.Tracking = tools.Changes{}
		out, e := t.Change(name, in)
		if e == nil && len(t.Tracking) > 0 {
			s.History = append(s.History, t.Tracking)
			if e = a.save(); e != nil {
				if err := t.Rewind([]tools.Changes{t.Tracking}); err != nil {
					return "", fmt.Errorf("save failed %v, rollback failed %w", e, err)
				}
				s.History = s.History[:len(s.History)-1]
			}
		}
		return out, e
	case "Grep":
		return t.Search(ctx, in)
	case "Glob":
		return t.Glob(ctx, in)
	case "Bash", "PowerShell", "BashOutput", "BashInput", "TaskStop":
		if in["pid"] != nil {
			in["session_id"] = in["pid"]
		}
		if in["wait_ms"] != nil {
			in["yield_time_ms"] = in["wait_ms"]
		}
		if in["chars"] != nil {
			in["input"] = str(in, "chars")
			if in["submit"] == true {
				in["input"] = str(in, "input") + "\n"
			}
		}
		if name == "PowerShell" && runtime.GOOS != "windows" {
			if _, e := exec.LookPath("pwsh"); e != nil {
				return "", e
			}
			in["command"] = "pwsh -NoProfile -NonInteractive -Command '" + strings.ReplaceAll(str(in, "command"), "'", "'\\''") + "'"
		}
		return t.Run(ctx, name, in)
	case "WebFetch":
		return t.Fetch(ctx, str(in, "url"))
	case "EnterPlanMode", "ExitPlanMode":
		s.Plan = name == "EnterPlanMode"
		return fmt.Sprintf("plan=%t", s.Plan), nil
	case "EnterWorktree":
		if s.Tree != "" || !tools.InTree(a.Root) {
			return "", fmt.Errorf("requires the original git root")
		}
		key := str(in, "name")
		if !validID(key) {
			return "", fmt.Errorf("invalid worktree name")
		}
		dir, e := t.Resolve(filepath.Join(".worktrees", key))
		if e != nil {
			return "", e
		}
		cmd := exec.CommandContext(ctx, "git", "worktree", "add", "--detach", dir, "HEAD")
		cmd.Dir = a.Root
		cmd.Env = security.Env()
		if out, e := cmd.CombinedOutput(); e != nil {
			return "", fmt.Errorf("%v %s", e, out)
		}
		s.Tree = dir
		t.Root = dir
		a.closePeers()
		return dir, nil
	case "ExitWorktree":
		s.Tree = ""
		t.Root = a.Root
		a.closePeers()
		return t.Root, nil
	case "TaskCreate":
		if s.Tasks == nil {
			s.Tasks = map[string]obj{}
		}
		id := fmt.Sprint(len(s.Tasks) + 1)
		s.Tasks[id] = obj{"taskId": id, "subject": in["subject"], "description": in["description"], "status": "pending"}
		return tools.JSON(s.Tasks[id]), nil
	case "TaskGet", "TaskUpdate":
		id := fmt.Sprint(in["taskId"])
		task := s.Tasks[id]
		if task == nil {
			return "", fmt.Errorf("unknown task %s", id)
		}
		if name == "TaskUpdate" {
			for k, v := range in {
				task[k] = v
			}
		}
		return tools.JSON(task), nil
	case "TaskList":
		return tools.JSON(s.Tasks), nil
	case "TodoWrite":
		s.Todos = in["todos"]
		return tools.JSON(s.Todos), nil
	case "AskUserQuestion":
		if a.ask == nil {
			return "", fmt.Errorf("interactive input unavailable")
		}
		return a.ask(first(str(in, "question"), tools.JSON(in["questions"])))
	case "Agent", "SendMessage", "ListAgents":
		return a.delegate(ctx, name, in)
	case "CreateGoal":
		s.Goal = obj{"objective": in["objective"], "status": "active"}
		return tools.JSON(s.Goal), nil
	case "GetGoal":
		return tools.JSON(s.Goal), nil
	case "UpdateGoal":
		if s.Goal == nil {
			return "", fmt.Errorf("no goal")
		}
		s.Goal["status"] = in["status"]
		return tools.JSON(s.Goal), nil
	case "CronCreate", "CronList", "CronDelete":
		return s.cron(name, in)
	case "Skill":
		skill := first(str(in, "skill"), str(in, "name"))
		if !validID(skill) {
			return "", fmt.Errorf("invalid skill")
		}
		body := limited(t, filepath.Join(".qoder", "skills", skill, "SKILL.md"), 32768)
		if body == "" {
			return "", fmt.Errorf("skill unavailable")
		}
		return body + "\n" + str(in, "args"), nil
	case "mcp_list", "mcp_get", "mcp_call", "list_resources", "read_resource":
		return a.mcp(ctx, name, in)
	}
	return "", fmt.Errorf("unknown tool %s", name)
}

func (a *agent) delegate(ctx context.Context, name string, in obj) (string, error) {
	if a.team == nil {
		a.team = &team{quota: make(chan struct{}, 4), agents: map[string]*agent{}}
	}
	group := a.team
	if name == "ListAgents" {
		group.mu.Lock()
		defer group.mu.Unlock()
		ids := []string{}
		for k := range group.agents {
			ids = append(ids, k)
		}
		slices.Sort(ids)
		return tools.JSON(ids), nil
	}
	if a.depth >= 2 {
		return "", fmt.Errorf("agent depth exceeded")
	}
	select {
	case group.quota <- struct{}{}:
		defer func() { <-group.quota }()
	default:
		return "", fmt.Errorf("agent quota full")
	}
	group.mu.Lock()
	id := str(in, "recipient")
	child := group.agents[id]
	prompt := str(in, "message")
	if name == "Agent" {
		kind := first(str(in, "subagent_type"), "general-purpose")
		if !slices.Contains([]string{"Explore", "Plan", "general-purpose", "fork"}, kind) {
			group.mu.Unlock()
			return "", fmt.Errorf("invalid agent type")
		}
		id = first(str(in, "name"), rand.Text())
		if group.agents[id] != nil {
			group.mu.Unlock()
			return "", fmt.Errorf("duplicate name")
		}
		child = &agent{T: &tools.Tools{Root: a.T.Root, PrivateWeb: a.T.PrivateWeb}, Root: a.T.Root, Mode: a.Mode, MaxTurns: a.MaxTurns, Window: a.Window, Client: a.Client, Config: a.Config, team: group, depth: a.depth + 1, readOnly: a.S.Plan || a.readOnly || kind == "Explore" || kind == "Plan", S: session{ID: rand.Text(), Model: a.S.Model}}
		if kind == "fork" {
			child.S.Messages = slices.Clone(a.S.Messages)
		}
		group.agents[id] = child
		prompt = kind + " task\n" + str(in, "prompt")
	}
	group.mu.Unlock()
	if child == nil || child.depth <= a.depth || ((a.S.Plan || a.readOnly) && !child.readOnly) {
		return "", fmt.Errorf("unavailable agent")
	}
	if !child.active.TryLock() {
		return "", fmt.Errorf("agent busy")
	}
	defer child.active.Unlock()
	result, e := child.turn(ctx, prompt)
	if len(child.S.History) > 0 {
		a.S.History = append(a.S.History, child.S.History...)
	}
	child.S.History = nil
	return tools.JSON(obj{"id": id, "result": result}), e
}

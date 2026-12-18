package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

type permissions struct{ Deny, Ask, Allow []string }

var modes = []string{"default", "accept_edits", "dont_ask", "bypass_permissions", "auto"}

func normalize(s string) string {
	if s == "yolo" {
		return "bypass_permissions"
	}
	return strings.ReplaceAll(s, "-", "_")
}
func segments(cmd string) []string {
	return strings.FieldsFunc(cmd, func(r rune) bool { return strings.ContainsRune(";&|\r\n", r) })
}
func matches(rule, name, value string) bool {
	n, p, has := strings.Cut(rule, "(")
	if n != "*" && !strings.EqualFold(n, name) {
		return false
	}
	if !has {
		return true
	}
	p = strings.TrimSuffix(p, ")")
	value = strings.TrimSpace(value)
	if name == "Bash" || name == "PowerShell" {
		p = strings.TrimSuffix(strings.TrimSuffix(p, ":*"), " *")
		p = strings.Join(strings.Fields(p), " ")
		value = strings.Join(strings.Fields(value), " ")
		if name == "PowerShell" {
			p = strings.ToLower(p)
			value = strings.ToLower(value)
		}
		if strings.HasSuffix(p, "*") {
			return strings.HasPrefix(value, strings.TrimSuffix(p, "*"))
		}
		return value == p || strings.HasPrefix(value, p+" ") || strings.HasPrefix(value, p+"\t")
	}
	return p == "*" || tools.Match(p, value)
}
func (a *agent) decide(name string, in obj) string {
	edits := slices.Contains([]string{"Edit", "Write", "Delete"}, name)
	read := slices.Contains(strings.Fields("Read Grep Glob Skill TaskGet TaskList ListAgents GetGoal CronList EnterPlanMode AskUserQuestion BashOutput"), name)
	local := slices.Contains(strings.Fields("TaskCreate TaskUpdate TodoWrite CreateGoal UpdateGoal CronDelete Agent SendMessage TaskStop"), name)
	if (a.S.Plan || a.readOnly) && !read && !local && name != "ExitPlanMode" {
		return "deny"
	}
	if a.readOnly && name == "ExitPlanMode" {
		return "deny"
	}
	values := []string{first(str(in, "file_path"), str(in, "path"), str(in, "url"), str(in, "server"))}
	shell := name == "Bash" || name == "PowerShell"
	if shell {
		values = segments(str(in, "command"))
		if len(values) == 0 {
			return "deny"
		}
	}
	p := a.Config.Permissions
	for i, rules := range [][]string{p.Deny, p.Ask, p.Allow} {
		all := true
		for _, v := range values {
			found := false
			for _, r := range rules {
				if matches(r, name, v) {
					found = true
					break
				}
			}
			if found && i == 0 {
				return "deny"
			}
			if found && i == 1 {
				if a.Mode == "dont_ask" {
					return "deny"
				}
				return "ask"
			}
			all = all && found
		}
		if i == 2 && all {
			return "allow"
		}
	}
	if read || local || a.Mode == "bypass_permissions" || edits && (a.Mode == "accept_edits" || a.Mode == "auto") {
		return "allow"
	}
	if a.Mode == "dont_ask" {
		return "deny"
	}
	if a.Mode == "auto" && shell && !strings.ContainsAny(str(in, "command"), "<>$"+string(rune(96))+"(){}\\\"'") {
		for _, v := range values {
			if !slices.Contains([]string{"pwd", "ls", "dir", "git status", "git diff", "git log"}, strings.TrimSpace(v)) {
				return "ask"
			}
		}
		return "allow"
	}
	return "ask"
}
func (a *agent) approve(name string, in obj) (obj, error) {
	for {
		decision := a.decide(name, in)
		key := filepath.Clean(a.T.Root) + "\n" + name + "\n" + tools.JSON(in)
		if decision == "allow" || decision == "ask" && a.grants[key] {
			return in, nil
		}
		if decision == "deny" || a.ask == nil {
			return nil, fmt.Errorf("permission denied for %s", name)
		}
		answer, e := a.ask(security.Redact(name + " " + tools.JSON(in) + " [y/s/e/n]"))
		if e != nil {
			return nil, e
		}
		switch strings.ToLower(strings.TrimSpace(answer)) {
		case "y", "yes":
			return in, nil
		case "s":
			if a.grants == nil {
				a.grants = map[string]bool{}
			}
			a.grants[key] = true
			return in, nil
		case "e":
			next, e := a.ask("Replacement arguments (JSON)")
			if e != nil {
				return nil, e
			}
			var v obj
			if json.Unmarshal([]byte(next), &v) != nil || v == nil {
				return nil, fmt.Errorf("invalid arguments")
			}
			in = v
		default:
			return nil, fmt.Errorf("permission denied for %s", name)
		}
	}
}

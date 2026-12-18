package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

type descriptor struct {
	ID, Version  string
	CacheVariant string `json:"cacheVariant"`
	Text         string
}

func (d descriptor) key() string { return d.ID + "/" + d.Version + "/" + d.CacheVariant }
func (a *agent) descriptors(prompt string, refs []string) []descriptor {
	mode := "Execute the task and check the outcome."
	if a.S.Plan || a.readOnly {
		mode = "Plan mode. Inspect and propose steps without changing files."
	}
	return []descriptor{
		{"identity", "1", "stable", "You are slim-qoder, a terminal coding assistant. Use available tools to inspect the project, implement the requested outcome and verify changes. Report concrete results and unresolved issues."},
		{"io", "1", "stable", "Paths are relative to the workspace. Read uses one-based line numbers. Supply exact file contents without line numbers to Edit. Use BashOutput for a running shell session. Do not repeat identical failed calls."},
		{"runtime", "1", "dynamic", fmt.Sprintf("Workspace %s, platform %s, shell %s. %s", a.T.Root, runtime.GOOS, tools.ShellName(), mode)},
		{"rules", "1", "dynamic", instructions(a.T, prompt, refs)},
	}
}
func stage(ds []descriptor) (string, string) {
	parts := map[string][]string{}
	seen := map[string]bool{}
	for _, d := range ds {
		if d.Text != "" && !seen[d.key()] {
			seen[d.key()] = true
			parts[d.CacheVariant] = append(parts[d.CacheVariant], d.Text)
		}
	}
	return strings.Join(parts["stable"], "\n\n"), strings.Join(parts["dynamic"], "\n\n")
}
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
func limited(t *tools.Tools, p string, n int) string {
	path, e := t.Resolve(p)
	if e != nil {
		return ""
	}
	st, e := os.Stat(path)
	if e != nil || !st.Mode().IsRegular() {
		return ""
	}
	f, e := os.Open(path)
	if e != nil {
		return ""
	}
	defer f.Close()
	b, _ := io.ReadAll(io.LimitReader(f, int64(n)))
	return strings.ToValidUTF8(string(b), "")
}
func rule(text, name, prompt string, refs []string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	if !strings.HasPrefix(text, "---\n") {
		return text
	}
	header, body, ok := strings.Cut(text[4:], "\n---")
	if !ok {
		return ""
	}
	var mode, key string
	var globs []string
	scan := bufio.NewScanner(strings.NewReader(header))
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		k, v, ok := strings.Cut(line, ":")
		if ok {
			key = strings.ToLower(strings.TrimSpace(k))
		} else if strings.HasPrefix(line, "- ") {
			v = line[2:]
		} else {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), "\"'[]")
		switch key {
		case "type", "trigger", "mode", "activation":
			mode = strings.ToLower(v)
		case "alwaysapply", "always_on":
			if v == "true" {
				mode = "always_on"
			} else if mode == "" {
				mode = "conditional"
			}
		case "paths", "glob", "globs":
			for _, g := range strings.Split(v, ",") {
				if g = strings.Trim(g, " '\""); g != "" {
					globs = append(globs, g)
				}
			}
		}
	}
	if mode == "always_on" || mode == "always" {
		return body
	}
	if mode == "manual" || mode == "conditional" && len(globs) == 0 {
		for _, tok := range strings.Fields(prompt) {
			if tok == "@"+name || tok == "@rule:"+name {
				return body
			}
		}
		return ""
	}
	for _, g := range globs {
		for _, p := range refs {
			if tools.Match(g, p) {
				return body
			}
		}
	}
	if mode == "" && len(globs) == 0 {
		return body
	}
	return ""
}
func instructions(t *tools.Tools, prompt string, refs []string) string {
	dirs := []string{"."}
	refs = slices.Clone(refs)
	for i, p := range refs {
		full, e := t.Resolve(p)
		if e != nil {
			continue
		}
		rel, _ := filepath.Rel(t.Root, full)
		refs[i] = filepath.ToSlash(rel)
		parts := strings.Split(filepath.Dir(rel), string(filepath.Separator))
		dir := "."
		for _, s := range parts {
			dir = filepath.Join(dir, s)
			if !slices.Contains(dirs, dir) {
				dirs = append(dirs, dir)
			}
		}
	}
	var agents, rules strings.Builder
	add := func(b *strings.Builder, p, s string, limit int) {
		if s != "" && b.Len() < limit {
			b.WriteString(truncate("\n["+p+"]\n"+s, limit-b.Len()))
		}
	}
	for _, dir := range dirs {
		for _, file := range []string{"AGENTS.md", "AGENTS.local.md", "AGENTS.override.md"} {
			p := filepath.Join(dir, file)
			add(&agents, p, limited(t, p, 32768-agents.Len()), 32768)
		}
	}
	if dir, e := t.Resolve(".qoder/rules"); e == nil {
		entries, _ := os.ReadDir(dir)
		for _, entry := range entries {
			ext := filepath.Ext(entry.Name())
			if ext != ".md" && ext != ".mdc" {
				continue
			}
			p := filepath.Join(dir, entry.Name())
			add(&rules, entry.Name(), rule(limited(t, p, 32768), strings.TrimSuffix(entry.Name(), ext), prompt, refs), 24576)
			if rules.Len() >= 24576 {
				break
			}
		}
	}
	return agents.String() + rules.String()
}

type breaker struct{ Failures, Rapid, Last, Turns int }

func threshold(w int) int { return w - max(13000, w/20) }

// Compact at a whole user turn boundary. Tool replies always stay with their call.
func (s *session) compact(force bool, w int) error {
	b := &s.Breaker
	if !force {
		if max(s.LastInput, len(tools.JSON(s.Messages))/4) < threshold(w) {
			return nil
		}
		if b.Failures >= 3 || b.Rapid >= 3 {
			return fmt.Errorf("compaction paused, use /compact or /clear")
		}
	}
	cut := 0
	for i := len(s.Messages) - 1; i > 0; i-- {
		m := s.Messages[i]
		if m.Role == "user" && len(m.Content) > 0 && m.Content[0].Type == "text" {
			cut = i
			break
		}
	}
	if cut == 0 {
		b.Failures++
		return fmt.Errorf("no complete earlier turn to compact")
	}
	var summary []string
	for _, m := range s.Messages[:cut] {
		line := m.Plain()
		if line != "" {
			summary = append(summary, m.Role+" "+truncate(line, 320))
		}
		for _, v := range m.Content {
			if v.Type == "tool_use" {
				summary = append(summary, v.Name+" "+truncate(tools.JSON(v.Input), 128))
			}
		}
	}
	text := strings.Join(summary, "\n")
	if len(text) > 6000 {
		text = strings.ToValidUTF8(text[len(text)-6000:], "")
	}
	retained := slices.Clone(s.Messages[cut:])
	retained[0].Content = slices.Clone(retained[0].Content)
	retained[0].Content[0].Text = "Earlier turns (excerpt)\n" + text + "\nCurrent request\n" + retained[0].Content[0].Text
	if !force && len(tools.JSON(retained)) >= len(tools.JSON(s.Messages)) {
		b.Failures++
		return fmt.Errorf("no compression gain")
	}
	s.Messages = retained
	s.LastInput = 0
	if !force && b.Last > 0 && b.Turns-b.Last < 3 {
		b.Rapid++
	} else {
		b.Rapid = 0
	}
	b.Last = b.Turns
	b.Failures = 0
	return nil
}
func attachment(t *tools.Tools, file string) (provider.Block, error) {
	switch strings.ToLower(filepath.Ext(file)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		return t.Image(file)
	}
	text, e := t.Read(file, 1, 2000)
	return provider.Block{Type: "text", Text: file + "\n" + truncate(text, 65536)}, e
}

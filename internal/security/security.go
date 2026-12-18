package security

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

var secrets struct {
	sync.RWMutex
	keys []string
}

func Register(keys ...string) {
	secrets.Lock()
	defer secrets.Unlock()
	for _, k := range keys {
		if k != "" && !slices.Contains(secrets.keys, k) {
			secrets.keys = append(secrets.keys, k)
			b, _ := json.Marshal(k)
			if v := string(b[1 : len(b)-1]); v != k {
				secrets.keys = append(secrets.keys, v)
			}
		}
	}
	slices.SortFunc(secrets.keys, func(a, b string) int { return len(b) - len(a) })
}
func Redact(s string) string {
	secrets.RLock()
	defer secrets.RUnlock()
	for _, key := range secrets.keys {
		s = strings.ReplaceAll(s, key, "[REDACTED]")
	}
	return s
}

// RedactChunk holds any suffix that might be the start of a split key.
func RedactChunk(s string) (ready, pending string) {
	secrets.RLock()
	defer secrets.RUnlock()
	for _, key := range secrets.keys {
		s = strings.ReplaceAll(s, key, "[REDACTED]")
	}
	end := len(s)
	for _, key := range secrets.keys {
		for i := min(len(s), len(key)-1); i > len(s)-end; i-- {
			if strings.HasSuffix(s, key[:i]) {
				end = len(s) - i
				break
			}
		}
	}
	return s[:end], s[end:]
}
func Env() []string {
	var out []string
	for _, line := range os.Environ() {
		k, _, _ := strings.Cut(line, "=")
		k = strings.ToUpper(k)
		if strings.HasSuffix(k, "_KEY") || strings.Contains(k, "TOKEN") || strings.Contains(k, "SECRET") || strings.Contains(k, "PASSWORD") || strings.Contains(k, "CREDENTIAL") {
			continue
		}
		out = append(out, line)
	}
	return out
}

type Auth struct {
	Provider string `json:"provider"`
	Key      string `json:"api_key"`
	Base     string `json:"base_url"`
	Model    string `json:"model"`
}

func (a Auth) Status() Auth {
	if a.Key != "" {
		a.Key = "[REDACTED]"
	}
	return a
}
func first(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
func Resolve(cli Auth, paths ...string) (Auth, error) {
	var saved Auth
	for _, p := range paths {
		data, e := os.ReadFile(p)
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return Auth{}, e
		}
		var c Auth
		if json.Unmarshal(data, &c) != nil {
			return Auth{}, fmt.Errorf("invalid auth file %s", p)
		}
		Register(c.Key)
		if requested := first(cli.Provider, os.Getenv("QODER_PROVIDER")); requested != "" && c.Provider != requested {
			continue
		}
		// Keep each key bound to its own endpoint. Never merge a project URL with a global key.
		if c.Key != "" {
			saved = c
			break
		}
	}
	env := os.Getenv
	o, a, d := env("OPENAI_API_KEY"), env("ANTHROPIC_API_KEY"), env("DEEPSEEK_API_KEY")
	q := env("QODER_API_KEY")
	Register(o, a, d, q, cli.Key)
	cli.Key = first(cli.Key, q)
	cli.Base = first(cli.Base, env("QODER_BASE_URL"))
	cli.Model = first(cli.Model, env("QODER_MODEL"))
	kind := first(cli.Provider, env("QODER_PROVIDER"))
	hint := strings.ToLower(first(cli.Base, env("OPENAI_BASE_URL"), env("ANTHROPIC_BASE_URL")))
	onlyD := d != "" && a == "" && o == ""
	if kind == "" {
		switch {
		case strings.Contains(hint, "anthropic") || strings.HasSuffix(hint, "/messages"):
			kind = "anthropic"
		case strings.Contains(hint, "deepseek") || strings.Contains(hint, "openrouter") || strings.Contains(hint, "/chat/completions"):
			kind = "openai"
		case strings.HasSuffix(hint, "/responses"):
			kind = "responses"
		case a != "" && o == "" && d == "":
			kind = "anthropic"
		case onlyD:
			kind = "openai"
		case o != "" || hint != "":
			kind = "openai"
		default:
			kind = first(saved.Provider, "openai")
		}
	}
	if saved.Provider != "" && saved.Provider != kind || cli.Key != "" || kind == "anthropic" && a != "" || kind != "anthropic" && (o != "" || d != "") {
		saved = Auth{}
	}
	var v Auth
	switch kind {
	case "anthropic":
		fallback := ""
		if strings.Contains(hint, "anthropic") || strings.HasSuffix(hint, "/messages") {
			fallback = env("OPENAI_BASE_URL")
		}
		v = Auth{kind, first(cli.Key, a, saved.Key), first(cli.Base, env("ANTHROPIC_BASE_URL"), fallback, saved.Base, "https://api.anthropic.com"), first(cli.Model, env("ANTHROPIC_MODEL"), saved.Model, "claude-sonnet-4-5")}
	case "openai", "responses":
		deep := kind == "openai" && (strings.Contains(hint, "deepseek") || onlyD)
		key, base, model := o, "https://api.openai.com", "gpt-5"
		if deep {
			key, base, model = first(d, o), "https://api.deepseek.com", "deepseek-chat"
			if d != "" && !strings.Contains(strings.ToLower(saved.Base), "deepseek") {
				saved = Auth{}
			}
		}
		v = Auth{kind, first(cli.Key, key, saved.Key), first(cli.Base, env("OPENAI_BASE_URL"), saved.Base, base), first(cli.Model, env("OPENAI_MODEL"), saved.Model, model)}
	default:
		return Auth{}, fmt.Errorf("invalid provider")
	}
	Register(v.Key)
	return v, nil
}

// Check each existing component, without following symbolic links or junctions.
func Safe(root, path string, internal bool) (string, error) {
	if path == "" {
		path = "."
	}
	if !filepath.IsAbs(path) {
		if !filepath.IsLocal(path) {
			return "", fmt.Errorf("outside workspace: %s", path)
		}
		path = filepath.Join(root, path)
	}
	rel, e := filepath.Rel(root, filepath.Clean(path))
	if e != nil || !filepath.IsLocal(rel) {
		return "", fmt.Errorf("outside workspace: %s", path)
	}
	cur := root
	if rel == "." {
		return cur, nil
	}
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		if invalidComponent(part) || !internal && strings.EqualFold(part, ".slim-qoder") {
			return "", fmt.Errorf("protected path: %s", part)
		}
		cur = filepath.Join(cur, part)
		st, err := os.Lstat(cur)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		if isLink(st) {
			return "", fmt.Errorf("linked path rejected: %s", cur)
		}
	}
	return cur, nil
}

package tools

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/takagisangmie/slim-qoder/internal/overlay"
	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/security"
)

type Object = provider.Object
type Tools struct {
	PrivateWeb bool
	Tracking   Changes
	Root       string

	Sessions Sessions
}

func Str(a Object, k string) string { s, _ := a[k].(string); return s }
func Num(a Object, k string, d int) int {
	switch n := a[k].(type) {
	case float64:
		return int(n)
	case int:
		return n
	case string:
		if v, e := strconv.Atoi(n); e == nil {
			return v
		}
	}
	return d
}
func JSON(x any) string { b, _ := json.Marshal(x); return string(b) }
func Spec(name, description, fields string) provider.Tool {
	props := Object{}
	required := []string{}
	for _, field := range strings.Fields(fields) {
		key, kind, _ := strings.Cut(field, ":")
		if kind == "" {
			kind = "string"
		}
		if strings.HasSuffix(key, "?") {
			key = strings.TrimSuffix(key, "?")
		} else {
			required = append(required, key)
		}
		prop := Object{"type": kind}
		if kind == "array" {
			prop["items"] = Object{"type": "object"}
		}
		props[key] = prop
	}
	return provider.Tool{Name: name, Description: description, Schema: Object{"type": "object", "properties": props, "required": required, "additionalProperties": false}}
}
func (t *Tools) Resolve(p string) (string, error) { return security.Safe(t.Root, p, false) }
func page(a Object) (int, int) {
	return min(10000000, max(1, Num(a, "offset", Num(a, "start_line", 1)))), min(3000, max(1, Num(a, "limit", 200)))
}
func (t *Tools) Read(path string, offset, limit int) (string, error) {
	p, e := t.Resolve(path)
	if e != nil {
		rel := filepath.ToSlash(filepath.Clean(path))
		if !strings.HasPrefix(rel, ".slim-qoder/output/exec-") || strings.Contains(strings.TrimPrefix(rel, ".slim-qoder/output/"), "/") {
			return "", e
		}
		p, e = security.Safe(t.Root, rel, true)
		if e != nil {
			return "", e
		}
	}
	st, e := os.Stat(p)
	if e != nil {
		return "", e
	}
	if !st.Mode().IsRegular() {
		return "", fmt.Errorf("not a regular file")
	}
	f, e := os.Open(p)
	if e != nil {
		return "", e
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 65536), 16<<20)
	var b strings.Builder
	for i := 1; i < offset+limit && sc.Scan(); i++ {
		if i >= offset {
			fmt.Fprintf(&b, "%d: %s\n", i, sc.Text())
			if b.Len() >= 1<<20 {
				break
			}
		}
	}
	return b.String(), sc.Err()
}
func (t *Tools) Search(ctx context.Context, a Object) (string, error) {
	root, e := t.Resolve(Str(a, "path"))
	if e != nil {
		return "", e
	}
	pat := Str(a, "pattern")
	re, e := regexp.Compile(pat)
	if e != nil {
		return "", e
	}
	glob := Str(a, "glob")
	if glob == "" {
		glob = Str(a, "include")
	}
	offset, limit := page(a)
	var files []string
	e = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			return err
		}
		if _, err = t.Resolve(p); err != nil || d.Name() == ".git" {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		if glob != "" {
			rel, _ := filepath.Rel(root, p)
			if !Match(glob, rel) {
				return nil
			}
		}
		files = append(files, p)
		return nil
	})
	if e != nil {
		return "", e
	}
	var lines []string
	rg, _ := overlay.SearchBinary()
	for i := 0; i < len(files); {
		if e = ctx.Err(); e != nil {
			return "", e
		}
		// Pass only vetted files to rg. Keep well below the Windows command line limit.
		if rg != "" {
			end := i
			for size := len(pat); end < len(files) && end-i < 96 && size+len(files[end])+4 < 12000; end++ {
				size += len(files[end]) + 4
			}
			if end > i {
				args := []string{"--no-config", "--sort", "path", "--no-heading", "-n", "--with-filename", "--color=never", "-m", strconv.Itoa(offset + limit), "--", pat}
				cmd := exec.CommandContext(ctx, rg, append(args, files[i:end]...)...)
				cmd.Env = security.Env()
				data, err := cmd.Output()
				var exit *exec.ExitError
				if err == nil || (errors.As(err, &exit) && exit.ExitCode() == 1) {
					for _, line := range strings.Split(strings.TrimSuffix(string(data), "\n"), "\n") {
						if line == "" {
							continue
						}
						lines = append(lines, strings.TrimPrefix(line, t.Root+string(filepath.Separator)))
						if len(lines) >= offset+limit-1 {
							break
						}
					}
					if len(lines) >= offset+limit-1 {
						break
					}
					i = end
					continue
				}
				rg = ""
			}
		}
		p := files[i]
		i++
		rel, _ := filepath.Rel(t.Root, p)
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 65536), 4<<20)
		for i := 1; sc.Scan(); i++ {
			line := sc.Text()
			if strings.IndexByte(line, 0) >= 0 {
				break
			}
			if re.MatchString(line) {
				lines = append(lines, fmt.Sprintf("%s:%d:%s", rel, i, line))
				if len(lines) >= offset+limit-1 {
					break
				}
			}
		}
		f.Close()
		if len(lines) >= offset+limit-1 {
			break
		}
	}
	return strings.Join(lines[min(offset-1, len(lines)):min(offset+limit-1, len(lines))], "\n"), nil
}

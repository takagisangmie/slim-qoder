package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/takagisangmie/slim-qoder/internal/overlay"
	"github.com/takagisangmie/slim-qoder/internal/provider"
	"github.com/takagisangmie/slim-qoder/internal/security"
	"github.com/takagisangmie/slim-qoder/internal/tools"
)

func validMode(m string) bool { return slices.Contains(modes, normalize(m)) }
func plain(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, s)
}
func output(v any) { fmt.Println(security.Redact(tools.JSON(v))) }
func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	e := run(ctx, os.Args[1:])
	cancel()
	if e != nil {
		fmt.Fprintln(os.Stderr, plain(security.Redact(e.Error())))
		os.Exit(1)
	}
}
func splitArgs(f *flag.FlagSet, args []string) ([]string, error) {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		v := args[i]
		if strings.HasPrefix(v, "--print=") || strings.HasPrefix(v, "-p=") {
			_, prompt, _ := strings.Cut(v, "=")
			flags = append(flags, "-p")
			pos = append(pos, prompt)
			continue
		}
		if v == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(v, "-") || v == "-" {
			pos = append(pos, v)
			continue
		}
		flags = append(flags, v)
		k, _, assigned := strings.Cut(strings.TrimLeft(v, "-"), "=")
		if assigned {
			continue
		}
		if item := f.Lookup(k); item != nil {
			if _, ok := item.Value.(interface{ IsBoolFlag() bool }); !ok && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
		}
	}
	return pos, f.Parse(flags)
}
func run(ctx context.Context, args []string) error {
	var cli security.Auth
	var mode, format, resume, dir, settings, mcpConfig string
	var printOnce, acp, cont, plan, global, yolo, showVersion, private bool
	var maxTurns, limit, window int
	n, e := strconv.Atoi(first(os.Getenv("QODER_MAX_TOKENS"), "32768"))
	if e != nil {
		n = 0
	}
	f := flag.NewFlagSet("slim-qoder", flag.ContinueOnError)
	f.Usage = func() {
		fmt.Fprintln(f.Output(), "slim-qoder [options] [prompt] | auth login/status/logout | sessions list | fork [id] | doctor")
		f.PrintDefaults()
	}
	f.BoolVar(&showVersion, "version", false, "print version")
	f.BoolVar(&printOnce, "p", false, "print one result")
	f.BoolVar(&printOnce, "print", false, "print one result")
	f.StringVar(&format, "output-format", "text", "text, json, stream-json")
	f.StringVar(&format, "format", "text", "output format")
	f.StringVar(&cli.Provider, "provider", "", "openai, anthropic, responses")
	f.StringVar(&cli.Model, "model", "", "model ID")
	f.StringVar(&cli.Base, "base-url", "", "inference gateway URL")
	f.StringVar(&cli.Key, "api-key", "", "API key (prefer environment or auth login)")
	f.IntVar(&limit, "max-tokens", n, "output token budget")
	f.IntVar(&window, "context-window", 180000, "effective context window W")
	f.IntVar(&maxTurns, "max-turns", 64, "maximum inference steps")
	f.StringVar(&mode, "permission-mode", first(os.Getenv("QODER_PERMISSION_MODE"), "default"), strings.Join(modes, ", "))
	f.BoolVar(&yolo, "yolo", false, "bypass_permissions")
	f.StringVar(&mode, "approval-mode", first(os.Getenv("QODER_PERMISSION_MODE"), "default"), "permission mode")
	f.BoolVar(&yolo, "dangerously-skip-permissions", false, "bypass_permissions")
	f.BoolVar(&cont, "c", false, "continue latest")
	f.BoolVar(&cont, "continue", false, "continue latest")
	f.StringVar(&resume, "resume", "", "session ID")
	f.BoolVar(&plan, "plan", false, "start in plan mode")
	f.BoolVar(&acp, "acp", false, "stdio JSON-RPC")
	f.BoolVar(&global, "global", false, "use global credentials")
	f.StringVar(&dir, "cwd", ".", "workspace root")
	f.StringVar(&dir, "C", ".", "workspace root")
	f.StringVar(&settings, "settings", "", "trusted settings JSON file")
	f.StringVar(&mcpConfig, "mcp-config", "", "trusted MCP JSON file")
	f.BoolVar(&private, "allow-private-web", os.Getenv("QODER_ALLOW_PRIVATE_WEB") == "1", "allow private WebFetch targets")
	pos, e := splitArgs(f, args)
	if e == flag.ErrHelp {
		return nil
	}
	if e != nil {
		return e
	}
	if showVersion {
		fmt.Println("slim-qoder " + version)
		return nil
	}
	if yolo {
		mode = "bypass_permissions"
	}
	if mode == "plan" {
		mode = "default"
		plan = true
	}
	if !validMode(mode) || maxTurns <= 0 || limit <= 0 || window <= 13000 || !slices.Contains([]string{"text", "json", "stream-json"}, format) {
		return fmt.Errorf("invalid mode, format or budget")
	}
	root, e := filepath.Abs(dir)
	if e != nil {
		return e
	}
	root, e = filepath.EvalSymlinks(root)
	if e != nil {
		return e
	}
	if st, e := os.Stat(root); e != nil || !st.IsDir() {
		return fmt.Errorf("invalid workspace")
	}
	line := strings.TrimSpace(strings.Join(pos, " "))
	if line == "doctor" && !printOnce {
		path, embedded := overlay.SearchBinary()
		output(obj{"version": version, "shell": tools.ShellName(), "search": first(path, "pure-go"), "embedded": embedded, "cache": overlay.CacheDir()})
		return nil
	}
	home := os.Getenv("QODER_HOME")
	if home == "" {
		user, e := os.UserHomeDir()
		if e != nil {
			return e
		}
		home = filepath.Join(user, ".slim-qoder")
	}
	globalFile := filepath.Join(home, "auth.json")
	localFile, e := security.Safe(root, ".slim-qoder/auth.json", true)
	if e != nil {
		return e
	}
	files := []string{localFile, globalFile}
	if global {
		files = files[1:]
	}
	reader := bufio.NewReader(os.Stdin)
	ask := func(q string) (string, error) {
		fmt.Fprint(os.Stderr, plain(security.Redact(q))+" ")
		s, e := reader.ReadString('\n')
		if e == io.EOF && s != "" {
			e = nil
		}
		return strings.TrimSpace(s), e
	}
	if line == "auth logout" && !printOnce {
		e = os.Remove(files[0])
		if os.IsNotExist(e) {
			e = nil
		}
		if e == nil {
			fmt.Println("credentials removed")
		}
		return e
	}
	auth, e := security.Resolve(cli, files...)
	if e != nil {
		return e
	}
	if !printOnce && len(pos) > 0 && pos[0] == "auth" {
		switch line {
		case "auth login":
			if cli.Key == "" {
				key, e := security.ReadKey(ask)
				if e != nil {
					return e
				}
				auth.Key = key
			}
			if e = security.SaveAuth(files[0], auth); e != nil {
				return e
			}
			fmt.Println("credentials saved")
			return nil
		case "auth status":
			output(auth.Status())
			return nil
		default:
			return fmt.Errorf("auth login, status or logout")
		}
	}
	a := &agent{Root: root, T: &tools.Tools{Root: root, PrivateWeb: private}, Mode: normalize(mode), Window: window, MaxTurns: maxTurns, Store: storage(home, root), Client: provider.Client{Provider: auth.Provider, Key: auth.Key, BaseURL: auth.Base, MaxTokens: limit}, S: session{ID: rand.Text(), Model: auth.Model, Plan: plan}}
	defer a.close()
	for _, p := range []string{filepath.Join(home, "settings.json"), settings, mcpConfig} {
		if p == "" {
			continue
		}
		b, e := os.ReadFile(p)
		if os.IsNotExist(e) && p != settings && p != mcpConfig {
			continue
		}
		if e != nil {
			return e
		}
		if e = json.Unmarshal(b, &a.Config); e != nil {
			return e
		}
	}
	if !printOnce && line == "sessions list" {
		output(a.list())
		return nil
	}
	if !printOnce && len(pos) > 0 && pos[0] == "fork" {
		id := "last"
		if len(pos) > 1 {
			id = pos[1]
		}
		if e = a.load(id, true); e != nil {
			return e
		}
		if e = a.save(); e != nil {
			return e
		}
		fmt.Println(a.S.ID)
		return nil
	}
	if cont {
		resume = "last"
	}
	if resume != "" {
		if e = a.load(resume, false); e != nil {
			return e
		}
		if cli.Model != "" {
			a.S.Model = cli.Model
		}
		if plan {
			a.S.Plan = true
		}
	}
	if acp {
		return a.acp(ctx, reader, os.Stdout)
	}
	if format == "stream-json" {
		a.emit = func(v obj) { v["session_id"] = a.S.ID; output(v) }
	}
	if printOnce && line == "" {
		b, e := io.ReadAll(reader)
		if e != nil {
			return e
		}
		line = strings.TrimSpace(string(b))
	}
	if !printOnce {
		a.ask = ask
	}
	read := promptReader(reader, a.T, ask, format != "text")
	for {
		if line == "" {
			if printOnce {
				return fmt.Errorf("missing prompt")
			}
			line, e = read("qoder>")
			if e == io.EOF {
				return nil
			}
			if e != nil {
				return e
			}
			if line == "" {
				continue
			}
		}
		if line == "/exit" || line == "/quit" {
			return nil
		}
		history = append(history, security.Redact(line))
		result, err := a.turn(ctx, line)
		if format == "text" {
			if result != "" {
				fmt.Println(plain(security.Redact(result)))
			}
		} else {
			v := obj{"type": "result", "session_id": a.S.ID, "result": result, "is_error": err != nil, "model": a.S.Model, "plan": a.S.Plan}
			if err != nil {
				v["error"] = err.Error()
			}
			output(v)
		}
		if printOnce {
			return err
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, plain(security.Redact(err.Error())))
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line = ""
	}
}

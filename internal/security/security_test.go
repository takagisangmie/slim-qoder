package security

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAuthAndSecretEnv(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".slim-qoder", "auth.json")
	if e := SaveAuth(path, Auth{Provider: "openai", Key: "stored-secret"}); e != nil {
		t.Fatal(e)
	}
	for _, k := range []string{"QODER_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "CUSTOM_TOKEN", "CI_PASSWORD", "AWS_SECRET_ACCESS_KEY"} {
		t.Setenv(k, "credential-"+k)
	}
	a, e := Resolve(Auth{Provider: "openai"}, path)
	if e != nil || a.Key != "credential-QODER_API_KEY" {
		t.Fatal(e)
	}
	if strings.Contains(strings.Join(Env(), "\n"), "credential-") {
		t.Fatal("child inherited credentials")
	}
	if Redact("stored-secret "+a.Key) != "[REDACTED] [REDACTED]" {
		t.Fatal("redaction")
	}
	head, tail := RedactChunk("x credential-QODER")
	if head != "x " || Redact(tail+"_API_KEY") != "[REDACTED]" {
		t.Fatal(head)
	}
	if _, e = os.Stat(path); e != nil {
		t.Fatal(e)
	}
}

package llm

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func codexReviewFixture(t *testing.T, extra string) (*CodexProvider, string, ChatRequest, string) {
	t.Helper()
	home, record := t.TempDir(), t.TempDir()
	t.Setenv("CODEX_HOME", home)
	if err := os.WriteFile(filepath.Join(home, "auth.json"), []byte(`{"tokens":{"access_token":"fixture"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	script := isolatedCodexScript(record) + `
printf 'run\n' >> "$record/runs"
printf '%s' "$CODEX_SQLITE_HOME" > "$record/scratch"
[ -z "$OPENAI_API_KEY$OPENAI_BASE_URL$CODEX_API_KEY$CODEX_TRACE_DIR$ANTHROPIC_API_KEY" ] || exit 2
printf 'private evidence' >&2
printf 'private evidence'
` + extra
	p := &CodexProvider{cliPath: fakeCLI(t, "codex", script)}
	pin, err := p.IsolatedReviewBinding()
	if err != nil || pin == "" || strings.Contains(pin, home) || strings.Contains(pin, "fixture") {
		t.Fatalf("missing or unsafe binding: %v", err)
	}
	req := ChatRequest{Isolated: true, SingleAttempt: true, Model: "gpt-test", ReasoningEffort: "low",
		SystemPrompt: "Ori rules", Messages: []Message{NewUserMessage("private evidence")}}
	return p, pin, req, record
}

func TestCodexReviewOnlyAcceptsABoundedFinalMessage(t *testing.T) {
	for _, key := range []string{"OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_TRACE_DIR", "ANTHROPIC_API_KEY"} {
		t.Setenv(key, "must-not-inherit")
	}
	for _, tc := range []struct{ name, script, want string }{
		{"at limit", `printf 'done' > "$out"`, "done"},
		{"over limit", `printf 'large' > "$out"`, ""},
		{"missing final message", `rm "$out"`, ""},
		{"failure after output", `printf 'done' > "$out"; exit 1`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, pin, req, record := codexReviewFixture(t, tc.script)
			got, err := p.SendIsolatedReview(t.Context(), pin, req, 4)
			if got != tc.want || (err == nil) != (tc.want != "") || (err != nil && strings.Contains(err.Error(), "private")) {
				t.Fatalf("unexpected response: %q, %v", got, err)
			}
			read := func(name string) string {
				t.Helper()
				b, err := os.ReadFile(filepath.Join(record, name))
				if err != nil {
					t.Fatal(err)
				}
				return strings.TrimSpace(string(b))
			}
			if read("runs") != "run" || read("stdin") != "User:\nprivate evidence" || read("entries") != "0" {
				t.Fatal("expected one call, evidence on stdin and an empty folder")
			}
			args := read("args")
			for _, want := range []string{"--ephemeral", "--ignore-user-config", "--sandbox\nread-only", "--disable\nshell_tool", `model_reasoning_effort="low"`} {
				if !strings.Contains(args, want) || strings.Contains(args, "private evidence") {
					t.Fatalf("unexpected command, wanted %s", want)
				}
			}
			for _, dir := range []string{read("cwd"), read("scratch")} {
				if _, err := os.Stat(dir); dir == "" || !os.IsNotExist(err) {
					t.Fatal("review scratch directory was not removed")
				}
			}
		})
	}
}

func TestCodexReviewRefusesUnapprovedRuns(t *testing.T) {
	p, pin, req, record := codexReviewFixture(t, "")
	for _, alter := range []func(*ChatRequest){
		func(r *ChatRequest) { r.MaxTokens = 20 },
		func(r *ChatRequest) { r.Model = "unlisted" },
		func(r *ChatRequest) { r.Tools = []Tool{{Name: "read"}} },
		func(r *ChatRequest) { r.WorkspaceID = "folder" },
		func(r *ChatRequest) { r.SingleAttempt = false },
		func(r *ChatRequest) { r.Isolated = false },
	} {
		bad := req
		alter(&bad)
		if _, err := p.SendIsolatedReview(t.Context(), pin, bad, 42); !errors.Is(err, ErrIsolationUnsupported) {
			t.Fatalf("unapproved call: %v", err)
		}
	}
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(codexHomeDir(), name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("auth.json", `{"tokens":{"access_token":"different-fixture"}}`)
	if _, err := p.SendIsolatedReview(t.Context(), pin, req, 42); !errors.Is(err, ErrProviderConfigurationChanged) {
		t.Fatal("login change did not invalidate the review")
	}
	write("auth.json", `{"auth_mode":"apikey"}`)
	if _, err := p.IsolatedReviewBinding(); !errors.Is(err, ErrCodexReviewLogin) {
		t.Fatal("review would switch to API billing")
	}
	write("AGENTS.md", "global instructions")
	if _, err := p.IsolatedReviewBinding(); !errors.Is(err, ErrCodexUserInstructions) {
		t.Fatal("review allowed global instructions")
	}
	if _, err := os.Stat(filepath.Join(record, "stdin")); !os.IsNotExist(err) {
		t.Fatal("Codex received evidence")
	}
}

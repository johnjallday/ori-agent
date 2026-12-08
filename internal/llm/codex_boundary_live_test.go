package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// The metadata and rules every probe sends. Synthetic names only.
const (
	boundaryRules    = "RULES-CANARY: return one JSON object, nothing else."
	boundaryMetadata = `{"files":[{"name":"acme-invoice-0412.pdf","type":".pdf"},{"name":"scan-008.pdf","type":".pdf"}],"existing_folders":["Invoices"]}`
)

// codexWireRequest is the part of a Responses API request the boundary is
// about.
type codexWireRequest struct {
	Model string            `json:"model"`
	Tools []json.RawMessage `json:"tools"`
	Input []struct {
		Role    string `json:"role"`
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
	} `json:"input"`
}

// checkCodexWireBoundary asserts the request carries Ori's rules and the
// metadata and nothing else: no tools, and no message beyond those two.
func checkCodexWireBoundary(t *testing.T, body []byte) {
	t.Helper()
	var req codexWireRequest
	if err := json.Unmarshal(body, &req); err != nil {
		t.Fatalf("request body: %v", err)
	}
	// Newer models take tools as an input item (additional_tools) rather than
	// in the tools array, so every input item must be a plain message and no
	// tools key may appear anywhere in the input.
	var items []map[string]json.RawMessage
	var wrapper struct {
		Input json.RawMessage `json:"input"`
	}
	_ = json.Unmarshal(body, &wrapper)
	if err := json.Unmarshal(wrapper.Input, &items); err != nil {
		t.Fatalf("request input: %v", err)
	}
	for _, item := range items {
		var kind string
		_ = json.Unmarshal(item["type"], &kind)
		if _, tools := item["tools"]; kind != "message" || tools {
			t.Errorf("the request input carries a %q item: %s", kind, truncateForLog(item))
		}
	}
	if len(req.Tools) != 0 {
		names := make([]string, 0, len(req.Tools))
		for _, tool := range req.Tools {
			var named struct{ Type, Name string }
			_ = json.Unmarshal(tool, &named)
			names = append(names, named.Type+":"+named.Name)
		}
		t.Errorf("the isolated request offers %d tools: %v", len(req.Tools), names)
	}
	var texts []string
	for _, item := range req.Input {
		for _, part := range item.Content {
			texts = append(texts, item.Role+": "+part.Text)
		}
	}
	want := []string{"developer: " + boundaryRules, "user: User:\n" + boundaryMetadata}
	if strings.Join(texts, "\n---\n") != strings.Join(want, "\n---\n") {
		t.Errorf("the request carries more or other than the rules and the metadata:\n%s", strings.Join(texts, "\n---\n"))
	}
	for _, leak := range []string{"CANARY-USER", "CANARY-PROJECT", "environment_context", "skills_instructions", os.TempDir()} {
		if strings.Contains(string(body), leak) {
			t.Errorf("the request carries %q", leak)
		}
	}
	t.Logf("model=%s tools=%d messages=%d", req.Model, len(req.Tools), len(texts))
}

// TestCodexIsolatedCallWireBoundary_Live runs the installed Codex CLI with
// Ori's isolated posture and checks the request the CLI actually builds, not
// only the flags Ori passes. It sends synthetic names only.
//
//	ORI_CODEX_BOUNDARY_PROBE=1    a loopback stand-in for the Responses API and
//	                              a disposable Codex home; no model is reached.
//	ORI_CODEX_BOUNDARY_PROBE=live the signed-in CLI and a real model
//	                              (ORI_CODEX_BOUNDARY_MODEL, required): one call;
//	                              the request is read from the CLI's own trace.
//
// ORI_CODEX_BOUNDARY_MODEL picks the model (stand-in default: the first listed
// model in the CLI's catalog); ORI_CODEX_BOUNDARY_DUMP names a folder to keep
// the captured request in.
func TestCodexIsolatedCallWireBoundary_Live(t *testing.T) {
	mode := os.Getenv("ORI_CODEX_BOUNDARY_PROBE")
	if mode != "1" && mode != "live" {
		t.Skip("set ORI_CODEX_BOUNDARY_PROBE=1 (loopback stand-in) or live (signed-in CLI, one real call)")
	}
	provider, err := NewCodexProvider()
	if err != nil {
		t.Skipf("no Codex CLI: %v", err)
	}
	model := os.Getenv("ORI_CODEX_BOUNDARY_MODEL")
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	if mode == "live" {
		if model == "" {
			t.Fatal("ORI_CODEX_BOUNDARY_MODEL names the model for a live probe")
		}
		body := liveCodexBoundaryRequest(ctx, t, provider, model)
		dumpBoundary(t, body)
		checkCodexWireBoundary(t, body)
		return
	}

	// A disposable Codex home: no sign-in, settings, memories or sessions of
	// the person running the probe are read or written.
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("CODEX_PROBE_KEY", "synthetic-probe-key")
	// Anything that is not loopback goes to a closed proxy port and fails.
	for _, name := range []string{"HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"} {
		t.Setenv(name, "http://127.0.0.1:9")
	}
	t.Setenv("NO_PROXY", "127.0.0.1,localhost")
	if model == "" {
		model = firstListedCodexModel(ctx, t, provider)
	}

	var mu sync.Mutex
	var bodies [][]byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"models":[],"data":[]}`)
			return
		}
		mu.Lock()
		bodies = append(bodies, body)
		mu.Unlock()
		streamCodexReply(w, `{"acme-invoice-0412.pdf":"Invoices","scan-008.pdf":""}`)
	}))
	defer srv.Close()

	// The user's global instructions cannot be switched off, so their mere
	// presence refuses the call before the CLI is given anything to send.
	userInstructions := filepath.Join(home, "AGENTS.md")
	if err := os.WriteFile(userInstructions, []byte("CANARY-USER"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.prepareIsolated(ctx, model, boundaryRules, ""); !errors.Is(err, ErrCodexUserInstructions) || !errors.Is(err, ErrIsolationUnsupported) {
		t.Fatalf("a global AGENTS.md => %v", err)
	}
	if err := os.Remove(userInstructions); err != nil {
		t.Fatal(err)
	}

	run, err := provider.prepareIsolated(ctx, model, boundaryRules, "")
	if err != nil {
		t.Fatalf("this CLI cannot take the isolated posture: %v", err)
	}
	defer run.cleanup()
	// A project instruction file beside the call must not reach it either.
	if err := os.WriteFile(filepath.Join(run.dir, "AGENTS.md"), []byte("CANARY-PROJECT"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Ori's isolated arguments, unchanged, with only the destination moved to
	// the stand-in. The redirect goes first so it cannot override the posture.
	redirect := []string{
		"-c", `model_provider="probe"`,
		"-c", `model_providers.probe.name="probe"`,
		"-c", `model_providers.probe.base_url="` + srv.URL + `/v1"`,
		"-c", `model_providers.probe.env_key="CODEX_PROBE_KEY"`,
		"-c", `model_providers.probe.wire_api="responses"`,
	}
	content, err := provider.execCodex(ctx, buildCodexPrompt("", []Message{NewUserMessage(boundaryMetadata)}), run.dir, func(outPath string) []string {
		args := run.args(outPath)
		return append(append([]string{args[0]}, redirect...), args[1:]...)
	})
	if err != nil {
		t.Fatalf("isolated call: %v", err)
	}
	if !strings.Contains(content, "acme-invoice-0412.pdf") {
		t.Fatalf("reply = %q", content)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(bodies) != 1 {
		t.Fatalf("the CLI made %d model requests, want exactly 1", len(bodies))
	}
	dumpBoundary(t, bodies[0])
	checkCodexWireBoundary(t, bodies[0])
}

// liveCodexBoundaryRequest makes one real isolated call with the signed-in
// CLI and returns the request body the CLI logged for it. Only the request
// body is read from the trace.
func liveCodexBoundaryRequest(ctx context.Context, t *testing.T, provider *CodexProvider, model string) []byte {
	t.Helper()
	run, err := provider.prepareIsolated(ctx, model, boundaryRules, "low")
	if err != nil {
		t.Fatalf("this CLI cannot take the isolated posture: %v", err)
	}
	defer run.cleanup()
	out := filepath.Join(t.TempDir(), "last-message.txt")
	// The signed-in CLI sends over a WebSocket, whose trace omits the request
	// body. The same sign-in and backend over HTTPS trace it, and the request
	// is built by the same code either way.
	base := os.Getenv("ORI_CODEX_BOUNDARY_BASE_URL")
	if base == "" {
		base = "https://chatgpt.com/backend-api/codex"
	}
	https := []string{
		"-c", `model_provider="ori-boundary-https"`,
		"-c", `model_providers.ori-boundary-https.name="OpenAI over HTTPS"`,
		"-c", `model_providers.ori-boundary-https.base_url="` + base + `"`,
		"-c", `model_providers.ori-boundary-https.wire_api="responses"`,
		"-c", "model_providers.ori-boundary-https.requires_openai_auth=true",
		"-c", "model_providers.ori-boundary-https.supports_websockets=false",
	}
	args := run.args(out)
	// #nosec G204 -- the installed CLI and Ori's own isolated arguments.
	cmd := exec.CommandContext(ctx, provider.cliPath, append(append([]string{args[0]}, https...), args[1:]...)...)
	cmd.Dir = run.dir
	cmd.Env = append(os.Environ(), "RUST_LOG=codex_http_client::transport=trace")
	cmd.Stdin = strings.NewReader(buildCodexPrompt("", []Message{NewUserMessage(boundaryMetadata)}))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("live isolated call failed: %v", err)
	}
	reply, _ := os.ReadFile(out) // #nosec G304 -- a file in this test's temp folder
	t.Logf("live reply: %s", strings.TrimSpace(string(reply)))
	var found []byte
	var where []string
	for _, line := range strings.Split(stderr.String(), "\n") {
		if !strings.Contains(line, "RULES-CANARY") {
			continue
		}
		// Record only the trace target, never the rest of the line.
		if end := strings.Index(line, ": "); end > 0 {
			fields := strings.Fields(line[:end])
			where = append(where, fields[len(fields)-1])
		}
		for _, start := range []string{`{"model":`, `{"type":"response.create"`} {
			at := strings.Index(line, start)
			if at < 0 {
				continue
			}
			var body json.RawMessage
			if json.NewDecoder(strings.NewReader(line[at:])).Decode(&body) == nil {
				if found != nil {
					t.Fatalf("the CLI logged more than one model request")
				}
				found = body
			}
			break
		}
	}
	if found == nil {
		t.Fatalf("the CLI's trace held no request body (rules seen at %v); the live posture is unverified", where)
	}
	t.Logf("request read from %v", where)
	return found
}

func firstListedCodexModel(ctx context.Context, t *testing.T, provider *CodexProvider) string {
	t.Helper()
	raw, err := runCodexDebugModels(ctx, provider.cliPath)
	if err != nil {
		t.Fatalf("codex debug models: %v", err)
	}
	var catalog struct {
		Models []struct{ Slug, Visibility string } `json:"models"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatalf("catalog: %v", err)
	}
	for _, m := range catalog.Models {
		if m.Visibility == "list" {
			return m.Slug
		}
	}
	t.Fatal("the CLI lists no model")
	return ""
}

func streamCodexReply(w http.ResponseWriter, reply string) {
	w.Header().Set("Content-Type", "text/event-stream")
	bw := bufio.NewWriter(w)
	event := func(name string, data any) {
		raw, _ := json.Marshal(data)
		_, _ = fmt.Fprintf(bw, "event: %s\ndata: %s\n\n", name, raw)
	}
	event("response.created", map[string]any{"type": "response.created", "response": map[string]any{"id": "resp_1"}})
	event("response.output_item.done", map[string]any{"type": "response.output_item.done", "output_index": 0, "item": map[string]any{
		"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
		"content": []any{map[string]any{"type": "output_text", "text": reply, "annotations": []any{}}},
	}})
	event("response.completed", map[string]any{"type": "response.completed", "response": map[string]any{
		"id": "resp_1", "usage": map[string]any{"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
	}})
	_ = bw.Flush()
}

func truncateForLog(item map[string]json.RawMessage) string {
	raw, _ := json.Marshal(item)
	if len(raw) > 300 {
		return string(raw[:300]) + "…"
	}
	return string(raw)
}

func dumpBoundary(t *testing.T, body []byte) {
	if dir := os.Getenv("ORI_CODEX_BOUNDARY_DUMP"); dir != "" {
		if err := os.WriteFile(filepath.Join(dir, "codex-request.json"), body, 0o600); err != nil {
			t.Errorf("dump: %v", err)
		}
	}
}

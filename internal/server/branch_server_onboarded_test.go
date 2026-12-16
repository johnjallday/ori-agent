package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The On Boarded branch start (scripts/branch-server.sh, ORI_BRANCH_START=onboarded)
// makes its state by sending requests to the server it started. This test sends
// the script's own requests, from the script's own functions, to this branch's
// real routes behind the real request guard: the data dir seeded by the script,
// an isolated home, and no API key, so no provider is ever reached. A change to
// hiring, the Default model or HQ setup that breaks the replay fails here, in
// CI, before anyone starts a branch with it.

const branchServerReplayTestModel = "ollama/llama3.2"

// branchServerScriptRun sources scripts/branch-server.sh (which then only
// defines its functions) and runs body with the given arguments as $1...
func branchServerScriptRun(t *testing.T, script, home, body string, args ...string) string {
	t.Helper()
	program := `script="$1"; shift; source "$script"; ` + body
	cmdArgs := append([]string{"-c", program, "branch-server-onboarded-test", script}, args...)
	cmd := exec.Command("bash", cmdArgs...) // #nosec G204 -- fixed program; the arguments are this test's own temp paths
	// Only what the script needs: no ORI_BRANCH_* switches, proxies, BASH_ENV
	// or locale settings from the machine running the test.
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + home, "TMPDIR=" + os.TempDir()}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("branch-server.sh %q: %v\n%s", body, err, out)
	}
	return string(out)
}

func branchServerReplayGet(t *testing.T, handler http.Handler, path string, into any) {
	t.Helper()
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status=%d body=%s", path, rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), into); err != nil {
		t.Fatalf("GET %s: %v\n%s", path, err, rec.Body.String())
	}
}

func TestBranchServerOnBoarded_ReplayHiresAndBuildsThroughThisBranchsRoutes(t *testing.T) {
	for _, tool := range []string{"bash", "jq", "curl"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Fatalf("the On Boarded replay needs %s: %v", tool, err)
		}
	}
	script, err := filepath.Abs(filepath.Join("..", "..", "scripts", "branch-server.sh"))
	if err != nil {
		t.Fatal(err)
	}

	// The branch server's layout: the throwaway root is the workspace directory
	// and its hidden .ori-data is the data dir. The fixture database only saves
	// migration time; seed writes the settings and onboarding state as start does.
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "root")
	home := filepath.Join(base, "home")
	for _, dir := range []string{root, home} {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	dataDir := filepath.Join(root, ".ori-data")
	if err := os.Rename(newServerFixtureRoot(t), dataDir); err != nil {
		t.Fatal(err)
	}
	branchServerScriptRun(t, script, home, `root="$1"; seed`, root)

	// The server works from its data dir (cmd/server enters it), which is
	// where it reads the onboarding state seed wrote.
	t.Chdir(dataDir)
	t.Setenv("HOME", home)
	t.Setenv("ORI_DATA_DIR", dataDir)
	t.Setenv("ORI_DISABLE_NATIVE_SECRET_STORE", "1")
	for _, key := range []string{"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
		"WORKSPACE_DIR", "AGENT_STORE_PATH", "ORI_TEMPLATES_DIR", "ORI_VAULT_DIR",
		"CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "CODEX_HOME"} {
		t.Setenv(key, "")
	}
	builder, err := NewServerBuilder()
	if err != nil {
		t.Fatalf("NewServerBuilder: %v", err)
	}
	builder.WithDesktopOpener(discardDesktopOpener{})
	builder.integrationReleases = noReviewedTestReleases{}
	srv, err := builder.Build()
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	closeInjectionTestServer(t, srv)

	listener := httptest.NewUnstartedServer(nil)
	listener.Config.Handler = srv.listenerHandler(listener.Listener.Addr().String())
	listener.Start()
	t.Cleanup(listener.Close)

	// The replay starts only once the server answers for the throwaway root;
	// that read is the script's own too.
	if got := strings.TrimSpace(branchServerScriptRun(t, script, home, `replay_base="$1"; server_root`, listener.URL)); got != root {
		t.Fatalf("server_root = %q, want the throwaway root %q", got, root)
	}

	replay := func(provider, model string) string {
		t.Helper()
		return branchServerScriptRun(t, script, home,
			`root="$1"; replay_base="$2"; if replay_steps "$3" "$4" Pixel; then say "On Boarded: $(replay_state)"; fi`,
			root, listener.URL, provider, model)
	}

	// A Default model whose provider this server lacks is refused before
	// anything is saved, and the line says so from the server's own state.
	out := replay("openai", "gpt-4o-mini")
	for _, want := range []string{
		"On Boarded stopped at hiring the assistant: openai is not available on this server",
		"In place: onboarding. Not in place: the Default model, the assistant, the HQ. The server keeps running.",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("refused provider: output lacks %q:\n%s", want, out)
		}
	}

	provider, model, _ := strings.Cut(branchServerReplayTestModel, "/")
	out = replay(provider, model)
	if want := "branch-server: On Boarded: In place: onboarding, Default model ollama/llama3.2, Pixel hired, the HQ. Not in place: nothing.\n"; out != want {
		t.Fatalf("replay output:\n%s\nwant:\n%s", out, want)
	}

	// The state, read from the routes independently of the script.
	var assistant struct {
		PersonalAssistant struct {
			State         string `json:"state"`
			DisplayName   string `json:"display_name"`
			HQWorkspaceID string `json:"hq_workspace_id"`
			DailyBrief    *struct {
				ScheduleEnabled bool `json:"schedule_enabled"`
			} `json:"daily_brief"`
		} `json:"personal_assistant"`
	}
	branchServerReplayGet(t, srv.Handler(), "/api/personal-assistant", &assistant)
	pa := assistant.PersonalAssistant
	if pa.State != "active" || pa.DisplayName != "Pixel" || pa.HQWorkspaceID == "" {
		t.Fatalf("assistant after the replay: %+v", pa)
	}
	if pa.DailyBrief == nil || pa.DailyBrief.ScheduleEnabled {
		t.Fatalf("the HQ's brief schedule must be off, so no brief catches up on its own: %+v", pa.DailyBrief)
	}
	var systemModel struct {
		Provider   string `json:"provider"`
		Model      string `json:"model"`
		Configured bool   `json:"configured"`
	}
	branchServerReplayGet(t, srv.Handler(), "/api/settings/system-model", &systemModel)
	if !systemModel.Configured || systemModel.Provider+"/"+systemModel.Model != branchServerReplayTestModel {
		t.Fatalf("Default model after the replay: %+v", systemModel)
	}
	var hq struct {
		Status struct {
			Valid     bool `json:"valid"`
			Workspace struct {
				Name string `json:"name"`
			} `json:"workspace"`
		} `json:"status"`
	}
	branchServerReplayGet(t, srv.Handler(), "/api/personal-hq/status", &hq)
	if !hq.Status.Valid || hq.Status.Workspace.Name != "My HQ" {
		t.Fatalf("HQ after the replay: %+v", hq.Status)
	}
	var workspace map[string]any
	branchServerReplayGet(t, srv.Handler(), "/api/workspaces/"+pa.HQWorkspaceID, &workspace)
	shared, _ := workspace["shared_data"].(map[string]any)
	if built, ok := shared["hq_built_stations"].([]any); !ok || len(built) != 0 {
		t.Fatalf("the HQ must record no built stations: %v", shared["hq_built_stations"])
	}

	// Run again on the same server: nothing is hired twice, and the line names
	// the step and what is already in place.
	out = replay(provider, model)
	for _, want := range []string{
		"On Boarded stopped at hiring the assistant: the assistant is active, not waiting to be hired.",
		"In place: onboarding, Default model ollama/llama3.2, Pixel hired, the HQ. Not in place: nothing.",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("second replay: output lacks %q:\n%s", want, out)
		}
	}
}

package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
)

// Full builders still resolve relative files and process-wide paths. Keep them
// sequential: Chdir and Setenv also make testing reject a parallel caller.
func isolateBuilderPaths(t *testing.T, home, dataDir string) {
	t.Helper()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("ORI_DATA_DIR", dataDir)
	for _, key := range []string{
		"WORKSPACE_DIR", "AGENT_STORE_PATH", "WORKFLOW_TEMPLATES_DIR", "ORI_TEMPLATES_DIR", "ORI_VAULT_DIR",
		"CODEX_HOME", "CLAUDE_CONFIG_DIR", "ORI_CLAUDE_CREDENTIALS_DIR", "ORI_VAULT_PASSPHRASE",
		"ORI_BACKUP_RESTIC_EXECUTABLE", "ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE", "ORI_REVIEWED_INTEGRATION_DEV_SOURCE",
		"ORI_DEV_SCRIPTED_TASK_RUNS", "ORI_DEV_BLUEPRINT_INTAKE_STUB",
		"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "BRAVE_API_KEY", "GROK_API_KEY",
		"CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ORI_GOOGLE_CONNECTION_CLIENT_ID", "ORI_GOOGLE_CONNECTION_CLIENT_SECRET",
	} {
		t.Setenv(key, "")
	}
	// A different HOME doesn't isolate the login Keychain. CLI discovery
	// invokes security independently of the vault's native-store setting.
	t.Setenv("ORI_DISABLE_NATIVE_SECRET_STORE", "1")
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "security"), []byte("#!/bin/sh\nexit 44\n"), 0o750); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	// Provider registration lists models. Exercise the normal fallback
	// against a private endpoint rather than a developer's local servers.
	offline := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(offline.Close)
	for _, key := range []string{"OLLAMA_BASE_URL", "LM_STUDIO_BASE_URL", "MLX_LM_BASE_URL"} {
		t.Setenv(key, offline.URL)
	}
}

// newBuiltTestBuilder runs the production phases with a private installation.
// A separate HOME lets a test pick user files outside protected app data.
func newBuiltTestBuilder(t *testing.T, home string, configure ...func(*ServerBuilder)) *ServerBuilder {
	t.Helper()
	root := newServerFixtureRoot(t)
	t.Chdir(root)
	if home == "" {
		home = root
	}
	isolateBuilderPaths(t, home, root)
	b, err := NewServerBuilder()
	if err != nil {
		t.Fatal(err)
	}
	b.WithDesktopOpener(discardDesktopOpener{})
	for _, fn := range configure {
		fn(b)
	}
	buildFixtureServer(t, b)
	return b
}

func buildFixtureServer(t *testing.T, b *ServerBuilder) *Server {
	t.Helper()
	srv, err := tryBuildFixtureServer(t, b)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	return srv
}

func tryBuildFixtureServer(t *testing.T, b *ServerBuilder) (*Server, error) {
	t.Helper()
	// Register before Build: later phases can fail after starting the location
	// manager, session workers or watcher, before publishing the facades.
	built := false
	t.Cleanup(func() {
		if !built {
			b.createDomainFacades()
		}
		drainFixtureServer(t, b.server)
	})
	srv, err := b.Build()
	built = err == nil
	return srv, err
}

func drainFixtureServer(t *testing.T, srv *Server) {
	t.Helper()
	// Cleanup runs after t.Context is cancelled. Stop producers and join
	// admitted work before fencing the disposable instance. Reuse the real
	// lifecycle's checked stream, registry, store and lifetime-owner drain.
	ctx := context.Background()
	if srv.Storage.PersonalAssistantSecondBrain != nil {
		srv.Storage.PersonalAssistantSecondBrain.Wait()
	}
	if err := srv.shutdownBackground(ctx); err != nil {
		t.Errorf("stop fixture workers: %v", err)
		return
	}
	lifecycle := newServerResetLifecycle(srv)
	if err := lifecycle.TryFence(ctx); err != nil {
		t.Errorf("fence fixture: %v", err)
		return
	}
	if err := lifecycle.Drain(ctx); err != nil {
		t.Errorf("drain fixture: %v", err)
	}
}

func TestFailedBuildDrainsUnpublishedFixtureStore(t *testing.T) {
	isolateServerBuildEnv(t)
	b, err := NewServerBuilder()
	if err != nil {
		t.Fatal(err)
	}
	// Fail with a live cache and database before Build publishes its facades.
	failure := errors.New("stop after store creation")
	b.configurationPhase = func() error {
		store, err := session.NewHybridStore(t.Context(), session.DefaultHybridStoreConfig())
		if err != nil {
			return err
		}
		b.sessionStore = store
		return failure
	}
	t.Cleanup(func() {
		if b.sessionStore != nil && b.sessionStore.DB().PingContext(context.Background()) == nil {
			t.Error("failed build left its database open")
		}
	})
	if _, err := tryBuildFixtureServer(t, b); !errors.Is(err, failure) {
		t.Fatalf("expected injected build failure, got %v", err)
	}
}

func TestBuiltServerFixtureIgnoresOperatorPathsAndDrainsBeforeRemoval(t *testing.T) {
	outside := t.TempDir()
	for _, key := range []string{"HOME", "ORI_DATA_DIR", "WORKSPACE_DIR", "ORI_TEMPLATES_DIR", "ORI_VAULT_DIR", "CODEX_HOME",
		"ORI_BACKUP_RESTIC_EXECUTABLE", "ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE", "ORI_REVIEWED_INTEGRATION_DEV_SOURCE"} {
		t.Setenv(key, outside)
	}
	t.Setenv("AGENT_STORE_PATH", filepath.Join(outside, "agents.json"))
	t.Setenv("ORI_DEV_SCRIPTED_TASK_RUNS", "1")
	var b *ServerBuilder
	t.Cleanup(func() {
		if b == nil {
			return
		}
		if got := b.resetWork.Snapshot(); !got.Fenced || got.Active != 0 || got.Owners != 0 || got.Streams != 0 {
			t.Errorf("fixture still admits work or has live owners: %+v", got)
		}
		if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
			t.Errorf("fixture touched operator data: entries=%v err=%v", entries, err)
		}
	})
	b = newBuiltTestBuilder(t, "")
	root := os.Getenv("ORI_DATA_DIR")
	if root == outside || os.Getenv("HOME") != root || b.scriptedTaskHandler != nil {
		t.Fatal("fixture retained operator settings")
	}
	for _, key := range []string{"CODEX_HOME", "ORI_BACKUP_RESTIC_EXECUTABLE", "ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE", "ORI_REVIEWED_INTEGRATION_DEV_SOURCE"} {
		if os.Getenv(key) != "" {
			t.Errorf("fixture retained %s", key)
		}
	}
	for _, path := range []string{b.sessionStore.DB().Path(), b.agentStorePath, b.workspaceFileStore.BasePath(), b.vaultStore.ManagedRoot(), resolveTemplatesRoot(b.configManager)} {
		if rel, err := filepath.Rel(root, path); err != nil || !filepath.IsLocal(rel) {
			t.Errorf("fixture path %q outside private root %q", path, root)
		}
	}
}

func TestServerFixtureRootsKeepDefaultStoragePrivateAndIsolated(t *testing.T) {
	var firstRoot string
	for _, name := range []string{"first", "second"} {
		t.Run(name, func(t *testing.T) {
			root := newServerFixtureRoot(t)
			if root == firstRoot {
				t.Fatal("fixtures shared a root")
			}
			if firstRoot == "" {
				firstRoot = root
			}
			for path, mode := range map[string]os.FileMode{
				root:                               0700,
				filepath.Join(root, "sessions.db"): 0600,
			} {
				info, err := os.Stat(path)
				if err != nil || info.Mode().Perm() != mode {
					t.Fatalf("fixture permissions for %q: info=%v err=%v, want %o", path, info, err, mode)
				}
			}

			// No injected store/factory: exercise the same default constructor
			// the full builder uses, rooted by the fixture's explicit data dir.
			t.Setenv("ORI_DATA_DIR", root)
			store, err := session.NewHybridStore(t.Context(), session.DefaultHybridStoreConfig())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := store.Close(); err != nil {
					t.Errorf("close default fixture store: %v", err)
				}
			})
			if got := store.DB().Path(); got != filepath.Join(root, "sessions.db") {
				t.Fatalf("default store path = %q, want fixture-owned sessions.db", got)
			}
			var sessions int
			if err := store.DB().QueryRowContext(t.Context(), "SELECT COUNT(*) FROM sessions").Scan(&sessions); err != nil {
				t.Fatal(err)
			}
			if sessions != 0 {
				t.Fatalf("fixture inherited %d sessions", sessions)
			}
			// Reusing this identity in both roots proves even later clones do
			// not contain writes made to an earlier, already closed fixture.
			if err := store.CreateSession(t.Context(), &session.Session{
				ID: "fixture-only", AgentName: "Atlas", Title: name,
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

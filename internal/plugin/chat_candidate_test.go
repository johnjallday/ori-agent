package plugin

import (
	"encoding/pem"
	"errors"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/mcp"
)

type chatRepoFixture struct{ root, url, git string }

func serveChatRepos(t *testing.T) chatRepoFixture {
	t.Helper()
	root := t.TempDir()
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("requires Git smart HTTP")
	}
	ep, err := exec.Command(git, "--exec-path").Output()
	if err != nil {
		t.Fatal(err)
	}
	remote := httptest.NewTLSServer(&cgi.Handler{Path: filepath.Join(strings.TrimSpace(string(ep)), "git-http-backend"), Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1"}})
	t.Cleanup(remote.Close)
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err = os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: remote.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSL_CAINFO", ca)
	return chatRepoFixture{root, remote.URL, git}
}
func (f chatRepoFixture) commit(t *testing.T, dir string) {
	t.Helper()
	for _, args := range [][]string{{"init", "-q", "--template="}, {"add", "."}, {"-c", "user.email=fixture@localhost", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + os.DevNull, "commit", "-qm", "fixture"}} {
		cmd := exec.Command(f.git, args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git fixture: %s: %v", out, err)
		}
	}
}
func (f chatRepoFixture) repo(t *testing.T, owner string) string {
	t.Helper()
	repo := filepath.Join(f.root, owner, "same")
	if err := os.MkdirAll(filepath.Join(repo, ".claude-plugin"), 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".claude-plugin", "plugin.json"), []byte(`{"name":"`+owner+`","version":"1","mcpServers":{"one":{"command":"node"},"two":{"command":"node"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	f.commit(t, repo)
	return f.url + "/" + owner + "/same"
}
func prepareCandidate(t *testing.T, m *Manager, source string) *ChatCandidate {
	t.Helper()
	c, err := m.PrepareChatCandidate(t.Context(), source)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestChatPreviewUsesFreshHTTPSCheckoutAndCleansOnlyItsOwnCopy(t *testing.T) {
	f := serveChatRepos(t)
	mgr := NewManager(nil, t.TempDir(), t.TempDir())
	one := prepareCandidate(t, mgr, f.repo(t, "one"))
	two := prepareCandidate(t, mgr, f.repo(t, "two"))
	if one.Review.Name != "one" || two.Review.Name != "two" {
		t.Fatal("same basename reused")
	}
	if err := two.Discard(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(two.root); !os.IsNotExist(err) {
		t.Fatal("declined checkout remains")
	}
	if _, err := os.Stat(one.root); err != nil {
		t.Fatal("removed another card")
	}
	if err := mgr.CleanChatCandidates(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(one.root); !os.IsNotExist(err) {
		t.Fatal("abandoned checkout survived restart")
	}
}

func TestChatConfirmInstallsTheReviewedTreeAndPreservesAnExistingInstall(t *testing.T) {
	f := serveChatRepos(t)
	source := f.repo(t, "fixture")
	reg := &fakeRegistrar{}
	mgr := NewManager(reg, t.TempDir(), t.TempDir())
	first := prepareCandidate(t, mgr, source)
	if err := first.Confirm(t.Context(), func(p InstalledPlugin, configs []mcp.ServerConfig) error {
		if !p.Enabled || p.Source != source || p.InstallDir != first.root || len(configs) != 2 {
			t.Fatal(p, configs)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := mgr.SetEnabled("fixture", false); err != nil {
		t.Fatal(err)
	}
	c := prepareCandidate(t, mgr, source)
	if !c.AlreadyInstalled {
		t.Fatal("pre-existing install not recognized")
	}
	if err := c.Confirm(t.Context(), func(InstalledPlugin, []mcp.ServerConfig) error { return errors.New("no tools") }); err == nil {
		t.Fatal("probe failure ignored")
	}
	if err := mgr.CleanChatCandidates(); err != nil {
		t.Fatal(err)
	}
	p, ok, err := mgr.store.Get("fixture")
	if err != nil || !ok || p.Enabled || p.InstallDir != first.root || len(reg.added) != 2 {
		t.Fatal(p, ok, err)
	}
	if _, err = os.Stat(first.root); err != nil {
		t.Fatal("removed installed tree")
	}
}
func TestChatRejectsUnsupportedBundlesWithoutKeepingAPreview(t *testing.T) {
	for _, kind := range []string{"page", "not a plugin"} {
		t.Run(kind, func(t *testing.T) {
			f := serveChatRepos(t)
			repo := filepath.Join(f.root, "notebook")
			writeFile(t, filepath.Join(repo, "README.md"), "A notebook")
			if kind == "page" {
				writeFile(t, filepath.Join(repo, claudeManifestDir, manifestFile), `{"name":"workspace-surface-demo","version":"0.1.0"}`)
				writeCanonicalSurfaceContribution(t, repo)
			}
			f.commit(t, repo)
			mgr := NewManager(&fakeRegistrar{}, t.TempDir(), t.TempDir())
			_, err := mgr.PrepareChatCandidate(t.Context(), f.url+"/notebook")
			if err == nil || !strings.Contains(err.Error(), "Plugins page") {
				t.Fatal(err)
			}
			dirs, err := os.ReadDir(mgr.chatPool())
			if err != nil || len(dirs) != 0 {
				t.Fatal(dirs, err)
			}
		})
	}
}

func TestConcurrentChatInstallsDoNotUndoEachOther(t *testing.T) {
	f := serveChatRepos(t)
	source := f.repo(t, "fixture")
	mgr := NewManager(&fakeRegistrar{}, t.TempDir(), t.TempDir())
	a := prepareCandidate(t, mgr, source)
	b := prepareCandidate(t, mgr, source)
	inside, release := make(chan struct{}), make(chan struct{})
	result := make(chan error, 1)
	go func() {
		result <- a.Confirm(t.Context(), func(InstalledPlugin, []mcp.ServerConfig) error { close(inside); <-release; return nil })
	}()
	<-inside
	other := make(chan error, 1)
	go func() {
		other <- b.Confirm(t.Context(), func(InstalledPlugin, []mcp.ServerConfig) error { return errors.New("second press should not run") })
	}()
	close(release)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if err := <-other; err == nil || !strings.Contains(err.Error(), "new card") {
		t.Fatal(err)
	}
	if err := b.Discard(); err != nil {
		t.Fatal(err)
	}
	p, ok, err := mgr.store.Get("fixture")
	if err != nil || !ok || !p.Enabled || p.InstallDir != a.root {
		t.Fatal(p, ok, err)
	}
}

func TestChatConfirmRejectsChangedRemoteOrLocalFiles(t *testing.T) {
	for _, which := range []string{"remote", "candidate"} {
		t.Run(which, func(t *testing.T) {
			f := serveChatRepos(t)
			source := f.repo(t, "fixture")
			mgr := NewManager(&fakeRegistrar{}, t.TempDir(), t.TempDir())
			c := prepareCandidate(t, mgr, source)
			dir := c.root
			if which == "remote" {
				dir = filepath.Join(f.root, "fixture", "same")
			}
			if err := os.WriteFile(filepath.Join(dir, "script.js"), []byte("// changed"), 0600); err != nil {
				t.Fatal(err)
			}
			if which == "remote" {
				f.commit(t, dir)
			}
			err := c.Confirm(t.Context(), func(InstalledPlugin, []mcp.ServerConfig) error { t.Fatal("changed candidate ran"); return nil })
			if err == nil || !strings.Contains(err.Error(), "new card") {
				t.Fatal(err)
			}
			ps, _ := mgr.List()
			if len(ps) != 0 {
				t.Fatal(ps)
			}
		})
	}
}

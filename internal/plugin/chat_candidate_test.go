package plugin

import (
	"encoding/pem"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestChatPreviewUsesFreshHTTPSCheckoutAndCleansOnlyItsOwnCopy(t *testing.T) {
	root := t.TempDir()
	git, _ := exec.LookPath("git")
	if git == "" {
		t.Skip("requires Git smart HTTP")
	}
	ep, err := exec.Command(git, "--exec-path").Output()
	if err != nil {
		t.Fatal(err)
	}
	remote := httptest.NewTLSServer(&cgi.Handler{Path: filepath.Join(strings.TrimSpace(string(ep)), "git-http-backend"), Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1"}})
	defer remote.Close()
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err = os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: remote.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSL_CAINFO", ca)
	mgr := NewManager(nil, t.TempDir(), t.TempDir())
	var first *ChatCandidate
	for _, owner := range []string{"one", "two"} {
		repo := filepath.Join(root, owner, "same")
		if err := os.MkdirAll(filepath.Join(repo, ".claude-plugin"), 0750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(repo, ".claude-plugin", "plugin.json"), []byte(`{"name":"`+owner+`","version":"1","mcpServers":{"demo":{"command":"node"}}}`), 0600); err != nil {
			t.Fatal(err)
		}
		for _, args := range [][]string{{"init", "-q", "--template="}, {"add", "."}, {"-c", "user.email=fixture@localhost", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + os.DevNull, "commit", "-qm", "fixture"}} {
			cmd := exec.Command(git, args...)
			cmd.Dir = repo
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git fixture: %s: %v", out, err)
			}
		}
		candidate, err := mgr.PrepareChatCandidate(t.Context(), remote.URL+"/"+owner+"/same")
		if err != nil {
			t.Fatal(err)
		}
		if candidate.Review.Name != owner {
			t.Fatal(candidate.Review.Name)
		}
		if first == nil {
			first = candidate
			continue
		}
		if err = candidate.Discard(); err != nil {
			t.Fatal(err)
		}
		if _, err = os.Stat(candidate.root); !os.IsNotExist(err) {
			t.Fatal("declined checkout remains")
		}
		if _, err = os.Stat(first.root); err != nil {
			t.Fatal("removed another card")
		}
	}
	if err = mgr.CleanChatCandidates(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(first.root); !os.IsNotExist(err) {
		t.Fatal("abandoned checkout survived restart")
	}
}

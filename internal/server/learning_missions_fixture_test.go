package server

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// Full production wiring, but never discover installed credentials or contact
// a developer's local model server. Tests register controlled providers only.
func newLearningTestServer(t *testing.T) (*ServerBuilder, http.Handler) {
	t.Helper()
	bin := t.TempDir()
	for _, name := range []string{"codex", "claude"} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\nexit 44\n"), 0750); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return newDailyBriefTestServer(t)
}

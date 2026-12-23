package server

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
)

func TestStartRemovesPicturesAKilledOriLeft(t *testing.T) {
	if os.PathSeparator != '/' {
		t.Skip("there is no lock on Windows, so nothing is removed at start")
	}
	temp := t.TempDir()
	t.Setenv("TMPDIR", temp)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", home)
	left := filepath.Join(temp, "ori-cli-pictures-1")
	if err := os.Mkdir(left, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"in-use", "picture-1.jpg"} {
		if err := os.WriteFile(filepath.Join(left, name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	b := &ServerBuilder{configManager: config.NewManager(filepath.Join(home, "settings.json"))}
	if err := b.initializeLLMFactory(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(left); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("still there: %v", err)
	}
}

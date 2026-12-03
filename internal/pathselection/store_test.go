package pathselection

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCreationSelectionIsNotAWorkspaceGrantAndKeepsFolderIdentity(t *testing.T) {
	s := NewStore()
	folder := t.TempDir()
	token, err := s.IssueForCreation(folder, "operation")
	if err != nil {
		t.Fatal(err)
	}
	for _, resolve := range []func(string) (string, error){s.Resolve, func(t string) (string, error) { return s.ResolveFor(t, "operation") }, func(t string) (string, error) { return s.ResolveForCreation(t, "other") }} {
		if _, err := resolve(token); err == nil {
			t.Fatal("escaped selection scope")
		}
	}
	ordinary, err := s.IssueFor(folder, "operation")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ResolveForCreation(ordinary, "operation"); err == nil {
		t.Fatal("upgraded workspace grant")
	}
	if _, err := s.ResolveForCreation(token, "operation"); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(folder, folder+"-old"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(folder + "-old") })
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ResolveForCreation(token, "operation"); err == nil {
		t.Fatal("linked replacement directory")
	}
}

func TestStoreIssuesOpaqueExpiringSelection(t *testing.T) {
	store := NewStore()
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }
	selected := filepath.Join(t.TempDir(), "Private Project")
	token, err := store.Issue(selected)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(token, selected) || len(token) < 32 {
		t.Fatalf("selection token is not opaque: %q", token)
	}
	if got, err := store.Resolve(token); err != nil || got != selected {
		t.Fatalf("resolve = %q, %v", got, err)
	}
	now = now.Add(DefaultTTL)
	if _, err := store.Resolve(token); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("expired resolve error = %v", err)
	}
}

func TestStoreBindsScopedSelectionsAndCannotUpgradeUnscopedTokens(t *testing.T) {
	store := NewStore()
	selected := filepath.Join(t.TempDir(), "Private Project")
	scoped, err := store.IssueFor(selected, "workspace-1")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := store.ResolveFor(scoped, "workspace-1"); err != nil || got != selected {
		t.Fatalf("scoped resolve = %q, %v", got, err)
	}
	if _, err := store.Resolve(scoped); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("scoped token downgraded through unscoped Resolve: %v", err)
	}
	if _, err := store.ResolveFor(scoped, "workspace-2"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("cross-workspace resolve error = %v", err)
	}
	unscoped, err := store.Issue(selected)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ResolveFor(unscoped, "workspace-1"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("unscoped upgrade error = %v", err)
	}
	if got, err := store.Resolve(unscoped); err != nil || got != selected {
		t.Fatalf("legacy unscoped selection changed: %q %v", got, err)
	}
}

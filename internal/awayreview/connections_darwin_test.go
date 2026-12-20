package awayreview

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func connectionFixture(t *testing.T) (*Service, map[string]*Scope, *Assistant) {
	t.Helper()
	s, _ := fixture(t)
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fs := filesearch.Service{Options: filesearch.Options{DB: s.db, Policy: func() filesearch.Policy {
		return filesearch.Policy{Home: home, Protected: []string{filepath.Join(home, "Data")}}
	}}}
	scopes := map[string]*Scope{}
	for i, name := range []string{"Documents", "Downloads", "Desktop"} {
		key := keys[i]
		if err := os.Mkdir(filepath.Join(home, name), 0700); err != nil {
			t.Fatal(err)
		}
		root, err := fs.AwayRoot(t.Context(), "me", key, nil)
		if err != nil {
			t.Fatal(err)
		}
		scopes[key] = &Scope{Workspace: key, Slug: key, Reference: "link", Manager: "River", Instance: key, Root: root}
		text := []string{"Estimate. Project: OAK-413", "Invoice. Reference: oak-413", "Floor plan. Ref: OAK-413"}[i]
		if err := os.WriteFile(filepath.Join(root.Path, "Private.txt"), []byte(text+". Secret passage."), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s.resolve = func(_ context.Context, _, key string) (Scope, error) { return *scopes[key], nil }
	return s, scopes, assistantFixture(s)
}

func reviewAll(t *testing.T, s *Service, id string, shallow string) {
	t.Helper()
	run := session{ID: id, State: "complete"}
	for _, key := range keys {
		sel := s.offer(t.Context(), "me", key).Selection
		sel.Contents = key != shallow
		run.Selected = append(run.Selected, sel)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
}

func shareFolders(t *testing.T, s *Service, fields map[string]SharedFields) View {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", shareRequest(historyView(t, s, ""), fields)); err != nil {
		t.Fatal(err)
	}
	return historyView(t, s, "")
}

func TestConnectionsOnlyGroupCitedAuthorizedWorkspaces(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	for _, key := range keys {
		for name, text := range map[string]string{"Estimate.txt": "Estimate on 2030-04-10 OAK-414", "Same.txt": "Reference: OWN-22"} {
			if key != "documents" && name == "Same.txt" {
				continue
			}
			if err := os.WriteFile(filepath.Join(scopes[key].Root.Path, name), []byte(text), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	reviewAll(t, s, "first", "")
	if len(historyView(t, s, "").Discovery.Connections) != 0 {
		t.Fatal("default sharing")
	}
	if len(shareFolders(t, s, map[string]SharedFields{"documents": {Category: true}}).Discovery.Connections) != 0 {
		t.Fatal("only one workspace")
	}
	v := shareFolders(t, s, map[string]SharedFields{"downloads": {}})
	cards := v.Discovery.Connections
	if len(cards) != 1 || cards[0].Reference != "OAK-413" || len(cards[0].Sources) != 2 {
		t.Fatal(cards)
	}
	data, _ := json.Marshal(cards)
	for _, secret := range []string{".txt", "invoice", "desktop", "Secret", "OWN-22", "OAK-414"} {
		if strings.Contains(string(data), secret) {
			t.Fatal(string(data))
		}
	}
	if !strings.Contains(string(data), "estimate") {
		t.Fatal(string(data))
	}
	v = shareFolders(t, s, map[string]SharedFields{"desktop": {Filename: true}})
	data, _ = json.Marshal(v.Discovery.Connections)
	if len(v.Discovery.Connections) != 1 || len(v.Discovery.Connections[0].Sources) != 3 || strings.Count(string(data), "Private.txt") != 1 {
		t.Fatal(string(data))
	}
	endReview(t, s)
	reviewAll(t, s, "again", "")
	if len(historyView(t, s, "").Discovery.Connections) != 0 {
		t.Fatal("sharing carried over")
	}
	v = shareFolders(t, s, map[string]SharedFields{"documents": {}, "downloads": {}, "desktop": {}})
	if len(v.Discovery.Connections) != 1 || len(historyView(t, s, "first").Discovery.Connections) != 1 {
		t.Fatal("duplicate or missing group")
	}
}

func TestConnectionsRefuseMetadataWorkspaceEvenWithOlderText(t *testing.T) {
	s, _, _ := connectionFixture(t)
	connectedReview(t, s, "full")
	endReview(t, s)
	reviewAll(t, s, "mixed", "desktop")
	v := historyView(t, s, "mixed")
	if len(v.Discovery.Eligible) != 2 || v.Folders[2].Contents {
		t.Fatal(v.Discovery)
	}
	r := shareRequest(v, map[string]SharedFields{"desktop": {Filename: true}})
	if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
		t.Fatal("shared an earlier, deeper observation", err)
	}
	v = shareFolders(t, s, map[string]SharedFields{"documents": {}, "downloads": {}})
	if cards := v.Discovery.Connections; len(cards) != 1 || len(cards[0].Sources) != 2 {
		t.Fatal(cards)
	}
}

func TestConnectionsIgnoreSharedNamesAndDatesWithoutMatchingReferences(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	for _, key := range keys {
		if err := os.WriteFile(filepath.Join(scopes[key].Root.Path, "Private.txt"), []byte("Estimate 2030-12-24 OAK-413"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	reviewAll(t, s, "first", "")
	v := shareFolders(t, s, map[string]SharedFields{"documents": {Filename: true}, "downloads": {Filename: true}, "desktop": {Filename: true}})
	if len(v.Discovery.Connections) != 0 {
		t.Fatal(v.Discovery)
	}
}

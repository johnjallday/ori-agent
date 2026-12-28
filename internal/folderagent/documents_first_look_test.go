package folderagent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

type everydayPins struct{ *countingPins }

func (p everydayPins) PinEveryday(EverydayLook) error { p.calls.Add(1); return nil }

func documentsFixture(t *testing.T, folders ...string) (*linkedHarness, *EverydayLook, DocumentsSummary) {
	t.Helper()
	return documentsFixtureWith(t, nil, folders...)
}

func documentsFixtureWith(t *testing.T, prepare func(*Service, *EverydayLook), folders ...string) (*linkedHarness, *EverydayLook, DocumentsSummary) {
	t.Helper()
	return startDocumentsFixture(t, prepare, (*Service).StartEverydayLook, folders...)
}

func startDocumentsFixture(t *testing.T, prepare func(*Service, *EverydayLook), start func(*Service, context.Context, EverydayLook) error, folders ...string) (*linkedHarness, *EverydayLook, DocumentsSummary) {
	t.Helper()
	l := newLinkedHarness(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range folders {
		if err := os.Mkdir(filepath.Join(root, name), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	l.ws.anchors["studio"] = root
	look := &EverydayLook{Owner: "me", WorkspaceID: "studio", Agent: l.host.lead, Instance: "seat", Reference: "ref", Binding: "grant", Root: root, Identity: folderWitness(root)}
	l.svc.deps.Pins = everydayPins{l.pins}
	l.svc.deps.EverydayListing = func(owner, id string) (EverydayLook, bool) { return *look, true }
	l.svc.deps.KnownFolderRoot = func(key string) (string, error) {
		if key == "documents" {
			return root, nil
		}
		return "", os.ErrNotExist
	}
	if prepare != nil {
		prepare(l.svc, look)
	}
	if err := start(l.svc, t.Context(), *look); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	v, err := l.svc.DocumentsFirstLook("me", "studio")
	if err != nil {
		t.Fatal(err)
	}
	return l, look, v
}

func TestDocumentsFirstLookListsOnlyChosenNames(t *testing.T) {
	l, a, v := documentsFixture(t, "UAD Amp", "UAD-Keys", "uad_Pad", "Other")
	if len(v.Members) != 3 || len(v.Listed) != 0 || !strings.Contains(v.Observation, "3 folders") {
		t.Fatalf("%+v", v)
	}
	if err := os.WriteFile(filepath.Join(a.Root, "Other", "Invoice.txt"), []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	choose := func(names ...string) (DocumentsSummary, error) {
		return l.svc.ChooseDocuments(t.Context(), "me", "studio", DocumentsChoice{Action: "list", Revision: v.Revision, Folders: names})
	}
	for _, names := range [][]string{{"../"}, {"Other", "Other"}, {"Other/child"}, {"Missing"}} {
		if _, err := choose(names...); !errors.Is(err, ErrWrongState) {
			t.Fatal(names, err)
		}
	}
	next, err := choose("Other")
	if err != nil || len(next.Listed) != 1 || next.Listed["Other"].Names[0].Name != "Invoice.txt" {
		t.Fatalf("%+v %v", next, err)
	}
	setup, err := l.svc.View(t.Context(), "me", "studio")
	if err != nil || !setup.DocumentsFirstLook || len(setup.NextFolders) != 3 || !strings.Contains(setup.FactsLine, "3 folders not listed") {
		t.Fatalf("setup did not reflect the chosen listing: %v, %v, %q", err, setup.NextFolders, setup.FactsLine)
	}
	if _, err := choose("UAD Amp"); err == nil {
		t.Fatal("accepted stale report")
	}
	if _, err := l.svc.LookFurther(t.Context(), "me", "studio", nil, ""); err == nil {
		t.Fatal("allowed recursive look")
	}
	if l.pins.calls.Load() != 1 || l.memory.calls.Load() != 0 || len(l.tickets.opened) != 1 {
		t.Fatal("unexpected side effects")
	}
	a.Instance = "replacement"
	if _, err := l.svc.DocumentsFirstLook("me", "studio"); err == nil {
		t.Fatal("accepted new seat")
	}
}

func TestDocumentsFirstLookPreferenceIsSeparateFromStation(t *testing.T) {
	l, a, _ := documentsFixture(t, "Invoices")
	s := l.svc
	base := t.TempDir()
	s.deps.OrganizationMemory = workspace.NewMemoryStore(preferenceFolder(func(string) (string, error) { return base, nil }))
	get := func() InterviewPreference {
		t.Helper()
		p, err := s.InterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	old := get()
	if old.Text != "" {
		t.Fatal("inferred rule")
	}
	if err := s.SaveInterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent, old.Revision, "Leave open invoices loose."); err != nil {
		t.Fatal(err)
	}
	p := get()
	if p.Text != "Leave open invoices loose." || s.ForgetInterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent, old.Revision) == nil {
		t.Fatal("stale forget")
	}
	if err := s.ForgetInterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent, p.Revision); err != nil || get().Text != "" {
		t.Fatal("forget", err)
	}
	a.Binding = "replacement"
	if _, err := s.InterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent); err == nil {
		t.Fatal("stale preference")
	}
}

func TestDocumentsFirstLookPartialAndFailedReports(t *testing.T) {
	l, a, v := documentsFixture(t, "Invoices")
	for i := 0; i < 41; i++ {
		name := fmt.Sprintf("invoice-%d.txt", i)
		if err := os.WriteFile(filepath.Join(a.Root, "Invoices", name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	choice := DocumentsChoice{Action: "list", Folders: []string{"Invoices"}, Revision: v.Revision}
	next, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, choice)
	if row := next.Listed["Invoices"]; err != nil || !row.Partial || len(row.Names) != 40 {
		t.Fatal("incomplete listing not identified", err, len(row.Names))
	}
	choice.Revision = next.Revision
	if _, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, choice); err == nil {
		t.Fatal("listed an already listed folder")
	}
	if _, err := l.svc.deps.Store.Update(a.WorkspaceID, func(r *Record) error {
		r.State, r.Map = StateFailed, nil
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := l.svc.DocumentsFirstLook(a.Owner, a.WorkspaceID); err == nil {
		t.Fatal("failed look yielded a report")
	}
}

func TestEverydayLookDoesNotFallBackToARecursiveWalkWhenIdentityIsLost(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Documents")
	l.ws.anchors["studio"] = root
	look := EverydayLook{Owner: "me", WorkspaceID: "studio", Agent: l.host.lead, Root: root, Identity: folderWitness(root)}
	l.svc.deps.Pins = everydayPins{l.pins}
	l.svc.deps.KnownFolderRoot = func(string) (string, error) { return "", os.ErrNotExist }
	if err := l.svc.StartEverydayLook(t.Context(), look); !errors.Is(err, ErrWrongState) || len(l.tickets.opened) != 0 || l.pins.calls.Load() != 0 {
		t.Fatal("lost identity started a look", err)
	}
	l.svc.deps.KnownFolderRoot = func(key string) (string, error) {
		if key == "downloads" {
			return root, nil
		}
		return "", os.ErrNotExist
	}
	if err := l.svc.StartEverydayLook(t.Context(), look); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	r, err := l.svc.Record(look.Owner, look.WorkspaceID)
	if err != nil || r.DocumentsLook != nil || r.State != StateReported {
		t.Fatal("changed the Downloads report", err)
	}
}

func TestDocumentsFirstLookEmptyOrWeakEvidence(t *testing.T) {
	for _, names := range [][]string{nil, {"UAD 1", "UAD 2"}, {"New folder", "New one", "New two"}} {
		_, _, v := documentsFixture(t, names...)
		if len(v.Members) != 0 || v.Observation == "" {
			t.Fatalf("%+v", v)
		}
	}
}

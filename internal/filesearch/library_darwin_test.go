//go:build darwin

package filesearch

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func librarySetup(t *testing.T) (*fixture, LibraryRequest) {
	t.Helper()
	f := setup(t)
	f.Librarian = func(_ context.Context, owner, id string) string {
		if owner == "local" && id == "library" {
			return "Mira"
		}
		return ""
	}
	must(t, os.MkdirAll(filepath.Join(f.docs, "Secret"), 0700))
	must(t, os.WriteFile(filepath.Join(f.docs, "Secret", "hidden.txt"), []byte("cobalt confidential"), 0600))
	must(t, os.WriteFile(filepath.Join(f.docs, "booking.txt"), []byte("Cobalt   lease"), 0600))
	must(t, os.WriteFile(filepath.Join(f.docs, "MEMORY.md"), []byte("private Cobalt"), 0600))
	must(t, os.MkdirAll(filepath.Join(f.docs, "Nested"), 0700))
	must(t, os.WriteFile(filepath.Join(f.docs, "Nested", "workspace.json"), []byte("{}"), 0600))
	must(t, os.WriteFile(filepath.Join(f.docs, "Nested", "notes.txt"), []byte("private Cobalt"), 0600))
	must(t, os.Symlink(filepath.Join(f.docs, "Secret", "hidden.txt"), filepath.Join(f.docs, "alias.txt")))
	_, err := f.choose(t, "documents")
	must(t, err)
	v := f.await(t, "ready")
	return f, LibraryRequest{Workspace: "library", Source: v.ID, Generation: v.Generation, Action: "index", Exclude: []string{"secret"}}
}
func TestLibraryGrantsExclusionsReplacementAndRestart(t *testing.T) {
	f, request := librarySetup(t)
	ctx := t.Context()
	q := LibraryRequest{Workspace: "library", Action: "search", Term: "cobalt"}
	result, err := f.Library(ctx, "local", q)
	must(t, err)
	if len(result.Hits) != 0 || result.Folders[0].Epoch != "" {
		t.Fatal("implicit grant")
	}
	if _, err = f.Library(ctx, "other", request); !errors.Is(err, ErrMissing) {
		t.Fatal("wrong owner", err)
	}
	for _, dir := range []string{"/", "..", "a/../b", "", ".", "a\\b"} {
		bad := request
		bad.Exclude = []string{dir}
		if _, err = f.Library(ctx, "local", bad); !errors.Is(err, ErrRequest) {
			t.Fatal(dir, err)
		}
	}
	indexed, err := f.Library(ctx, "local", request)
	must(t, err)
	if len(indexed.Folders[0].Documents) != 1 {
		t.Fatal(indexed.Folders)
	}
	raw, _ := json.Marshal(indexed)
	if strings.Contains(string(raw), "lease") || strings.Contains(string(raw), "hidden.txt") || strings.Contains(string(raw), f.docs) {
		t.Fatal("leaking snapshot")
	}
	result, err = f.Library(ctx, "local", q)
	must(t, err)
	if len(result.Hits) != 1 || result.Hits[0].Text != "Cobalt lease" || result.Hits[0].Number != 1 {
		t.Fatalf("results: %+v", result)
	}
	request.Epoch = result.Folders[0].Epoch
	must(t, os.Rename(filepath.Join(f.docs, "booking.txt"), filepath.Join(f.docs, "older.txt")))
	must(t, os.WriteFile(filepath.Join(f.docs, "booking.txt"), []byte("Cobalt   lease"), 0600))
	result, err = f.Library(ctx, "local", q)
	must(t, err)
	if len(result.Hits) != 0 || !result.Folders[0].Partial {
		t.Fatal("stale text", result)
	}
	request.Action = "revoke"
	_, err = f.Library(ctx, "local", request)
	must(t, err)
	f.Close()
	reopened, err := New(ctx, f.Options)
	must(t, err)
	defer reopened.Close()
	result, err = reopened.Library(ctx, "local", q)
	must(t, err)
	if len(result.Hits) > 0 || result.Folders[0].Epoch != "" || len(result.Folders[0].Documents) > 0 {
		t.Fatal(result)
	}
	var n int
	must(t, f.DB.QueryRow("SELECT count(*) FROM library_sources").Scan(&n))
	if n != 0 {
		t.Fatal("persisted revoked data")
	}
}

func TestLibraryRevocationWinsAgainstLateCheckAndSourceDeletion(t *testing.T) {
	for _, remove := range []bool{false, true} {
		f, r := librarySetup(t)
		ctx := t.Context()
		f.librarySerial <- struct{}{}
		done := make(chan error, 1)
		go func() { _, err := f.Library(ctx, "local", r); done <- err }()
		for deadline := time.Now().Add(3 * time.Second); ; {
			state, err := f.Library(ctx, "local", LibraryRequest{Action: "state", Workspace: r.Workspace})
			must(t, err)
			if state.Folders[0].Indexing {
				if remove {
					must(t, f.Remove(ctx, "local", r.Source))
				} else {
					_, err = f.Library(ctx, "local", LibraryRequest{Workspace: r.Workspace, Action: "revoke", Source: r.Source, Epoch: state.Folders[0].Epoch})
					must(t, err)
				}
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("index never started")
			}
			time.Sleep(time.Millisecond)
		}
		<-f.librarySerial
		if err := <-done; !errors.Is(err, ErrMissing) {
			t.Fatal("stale publication", err)
		}
		var n int
		must(t, f.DB.QueryRow("SELECT count(*) FROM library_sources").Scan(&n))
		if n != 0 {
			t.Fatal("revoked index reappeared")
		}
	}
}

func TestLibraryAnswersBindExactEvidenceProviderAndSingleApproval(t *testing.T) {
	f, r := librarySetup(t)
	ctx := t.Context()
	state, err := f.Library(ctx, "local", r)
	must(t, err)
	folder := state.Folders[0]
	doc := folder.Documents[0]
	calls := 0
	pin := "a"
	f.LibraryModel = func(id, lead string) LibraryModel {
		return LibraryModel{Provider: "fake", Model: "demo", Pin: pin, Send: func(_ context.Context, system, payload string) (string, error) {
			calls++
			if !strings.Contains(payload, "Cobalt lease") || strings.Contains(payload, "booking.txt") || strings.Contains(payload, "confidential") {
				t.Fatal("wrong disclosure")
			}
			return `{"answer":"A lease.","citations":[{"passage":1,"quote":"Cobalt lease"}]}`, nil
		}}
	}
	q := LibraryRequest{Workspace: r.Workspace, Source: r.Source, Epoch: folder.Epoch, Action: "preview", Document: doc.ID, Version: doc.Version, Question: "What is this?"}
	preview, err := f.Library(ctx, "local", q)
	must(t, err)
	if calls != 0 || preview.Preview.Provider != "fake" {
		t.Fatal(preview)
	}
	q.Action = "answer"
	q.Token = preview.Preview.Token
	pin = "b"
	if _, err = f.Library(ctx, "local", q); !errors.Is(err, ErrChoice) || calls != 0 {
		t.Fatal("destination changed", err)
	}
	pin = "a"
	bad := q
	bad.Question = "Summarize"
	if _, err = f.Library(ctx, "local", bad); !errors.Is(err, ErrChoice) || calls != 0 {
		t.Fatal("question changed", err)
	}
	result, err := f.Library(ctx, "local", q)
	must(t, err)
	if calls != 1 || len(result.Answers) != 1 || result.Answers[0].Citations[0].Text != "Cobalt lease" {
		t.Fatal(result)
	}
	if _, err = f.Library(ctx, "local", q); !errors.Is(err, ErrChoice) || calls != 1 {
		t.Fatal("replayed", err)
	}
	must(t, os.WriteFile(filepath.Join(f.docs, "booking.txt"), []byte("different"), 0600))
	q.Action = "answers"
	result, err = f.Library(ctx, "local", q)
	must(t, err)
	if !result.Answers[0].Stale || len(result.Answers[0].Citations) > 0 {
		t.Fatal(result)
	}
	q.Action = "preview"
	if _, err = f.Library(ctx, "local", q); !errors.Is(err, ErrMissing) {
		t.Fatal(err)
	}
	r.Epoch = folder.Epoch
	r.Action = "revoke"
	_, err = f.Library(ctx, "local", r)
	must(t, err)
	q.Action = "answers"
	result, err = f.Library(ctx, "local", q)
	must(t, err)
	if len(result.Answers) > 0 {
		t.Fatal(result)
	}
}

func TestLibraryCollectionsSpanGrantsWithoutCopyOrWorkspaceAuthority(t *testing.T) {
	f, r := librarySetup(t)
	ctx := t.Context()
	f.LibraryDestinations = func(owner string) []LibraryDestination {
		return []LibraryDestination{{"library", "Documents", "documents"}, {"target", "Album", "album"}}
	}
	f.LibraryPreference = func(context.Context, string, string, string) string { return "Group invoices by studio" }
	_, err := f.Library(ctx, "local", r)
	must(t, err)
	other := filepath.Join(f.home, "Downloads")
	must(t, os.MkdirAll(other, 0700))
	invoice := filepath.Join(other, "Night Drive invoice.txt")
	must(t, os.WriteFile(invoice, []byte("Invoice due 2027-02-14"), 0600))
	v, err := f.choose(t, "downloads")
	must(t, err)
	otherRequest := LibraryRequest{Workspace: "library", Action: "index", Source: v.ID, Generation: v.Generation}
	_, err = f.Library(ctx, "local", otherRequest)
	must(t, err)
	result, err := f.Library(ctx, "local", LibraryRequest{Workspace: "library", Action: "shelves"})
	must(t, err)
	view := &LibraryEdit{Title: "Night Drive", Target: "target"}
	for _, folder := range result.Folders {
		for _, doc := range folder.Documents {
			if strings.Contains(doc.Path, "invoice") && !strings.Contains(doc.Category, "preference") {
				t.Fatal(doc)
			}
			view.Members = append(view.Members, doc.ID)
		}
	}
	if len(view.Members) != 2 {
		t.Fatal(result)
	}
	collect := LibraryRequest{Workspace: "library", Action: "collect", View: view}
	result, err = f.Library(ctx, "local", collect)
	must(t, err)
	if len(result.Views) != 1 || !result.Views[0].Kept {
		t.Fatal(result)
	}
	ref := LibraryRequest{Action: "references", Workspace: "target"}
	links, err := f.Library(ctx, "local", ref)
	must(t, err)
	if len(links.References) != 1 || links.References[0].Name != view.Title || len(links.Folders) != 0 || len(links.Views) != 0 {
		t.Fatal(links)
	}
	ref.Action = "shelves"
	if _, err = f.Library(ctx, "local", ref); !errors.Is(err, ErrMissing) {
		t.Fatal("target inherited access")
	}
	view.ID = result.Views[0].ID
	view.Revision = result.Views[0].Revision
	view.Members = view.Members[1:]
	view.Title = "Corrected"
	result, err = f.Library(ctx, "local", collect)
	must(t, err)
	if len(result.Views[0].Members) != 1 || result.Views[0].Title != "Corrected" {
		t.Fatal(result)
	}
	if _, err = f.Library(ctx, "local", collect); !errors.Is(err, ErrMissing) {
		t.Fatal("accepted outdated view")
	}
	raw, err := os.ReadFile(invoice)
	if err != nil || string(raw) != "Invoice due 2027-02-14" {
		t.Fatal("original changed", err)
	}
}

func TestLibraryCheckRenameDuplicatesAndConfirmedDates(t *testing.T) {
	f, r := librarySetup(t)
	ctx := t.Context()
	result, err := f.Library(ctx, "local", r)
	must(t, err)
	r.Epoch = result.Folders[0].Epoch
	originalID := result.Folders[0].Documents[0].ID
	must(t, os.Rename(filepath.Join(f.docs, "booking.txt"), filepath.Join(f.docs, "moved.txt")))
	for _, name := range []string{"Invoice.txt", "Copy.txt"} {
		must(t, os.WriteFile(filepath.Join(f.docs, name), []byte("Invoice due 2027-02-14. Renewal 2027-02-30."), 0600))
	}
	result, err = f.Library(ctx, "local", r)
	must(t, err)
	folder := result.Folders[0]
	changes := strings.Join(folder.Changes, " ")
	if !strings.Contains(changes, "Moved") || strings.Count(changes, "New") != 2 || strings.Contains(changes, "Missing") {
		t.Fatal(changes)
	}
	for _, d := range folder.Documents {
		if d.Path == "moved.txt" && d.ID != originalID {
			t.Fatal("lost identity")
		}
	}
	f.LibraryHQ = func(context.Context, string) string { return "hq" }
	calls := 0
	f.LibraryTicket = func(_ context.Context, owner, hq string, d LibraryDeadline) (string, error) {
		calls++
		return "ticket", nil
	}
	board, err := f.Library(ctx, "local", LibraryRequest{Workspace: "library", Action: "board"})
	must(t, err)
	if len(board.Deadlines) != 2 || !strings.Contains(strings.Join(board.Health, " "), "duplicate") || calls > 0 {
		t.Fatal(board)
	}
	d := board.Deadlines[0]
	confirm := LibraryRequest{Action: "confirm", Workspace: "library", Source: r.Source, Epoch: folder.Epoch, Document: d.Document.ID, Version: d.Document.Version, HQ: "wrong", Decision: d.ID}
	if _, err = f.Library(ctx, "local", confirm); err == nil || calls > 0 {
		t.Fatal("changed HQ")
	}
	confirm.HQ = "hq"
	result, err = f.Library(ctx, "local", confirm)
	if err != nil || result.Ticket != "ticket" || calls != 1 {
		t.Fatal(err, result)
	}
	must(t, os.WriteFile(filepath.Join(f.docs, d.Document.Path), []byte("Invoice paid"), 0600))
	if _, err = f.Library(ctx, "local", confirm); err == nil || calls != 1 {
		t.Fatal("stale date")
	}
}

package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/directoryid"
)

type testReviewHost struct {
	active func() bool
	hire   ManagerAssignment
	root   string
	calls  int
}

func (f *testReviewHost) ResolveManager(_ *http.Request, _, _ string, a ManagerAssignment) (ReviewManager, bool) {
	f.calls++
	return ReviewManager{Root: f.root, Name: f.hire.Name, Instance: f.hire.Instance, Area: f.hire.Area()}, a == f.hire && (f.active == nil || f.active())
}

func TestManagerReviewSelectsOnlyVerifiedConventionalCopies(t *testing.T) {
	files := []managerFile{{Name: "renamed.pdf"}, {Name: "bill (2).pdf"}, {Name: "Bill.pdf", Modified: time.Now()}, {Name: "bill COPY.pdf"}, {Name: "bill (2026).pdf", Modified: time.Now()}}
	g := suggestCopies(files, []int{0, 1, 2, 3, 4})
	if g.Rows[0] != 2 || !slices.Equal(g.Selected, []int{1, 3}) {
		t.Fatalf("unexpected recommendation %+v", g)
	}
	g = suggestCopies(files, []int{0, 2, 4})
	if g.Rows[0] != 0 || len(g.Selected) != 0 {
		t.Fatalf("unrelated files must stay unchecked %+v", g)
	}
}

func TestManagerReviewBoundsWholeSizeBuckets(t *testing.T) {
	files := []managerFile{{Size: 0, Selection: "a"}, {Size: 10, Selection: "b"}, {Size: 500, Selection: "c"}, {Size: 500, Selection: "d"}, {Size: copyFileLimit + 1, Selection: "e"}}
	if indexes, skipped := comparisonSet(files); skipped != 2 || !slices.Equal(indexes, []int{2, 3}) {
		t.Fatalf("indexes %v skipped %d", indexes, skipped)
	}
	for _, n := range []int{5, 201} {
		files = make([]managerFile, n)
		for i := range files {
			files[i] = managerFile{Size: copyFileLimit, Selection: "valid"}
			if n == 201 {
				files[i].Size = 10
			}
		}
		if indexes, skipped := comparisonSet(files); len(indexes) != 0 || skipped != n {
			t.Fatal("truncated bucket")
		}
	}
}

func TestManagerReviewRestrictsDesktopToOneRequest(t *testing.T) {
	view := desktopView{Writable: true, Rows: []desktopRow{
		{Name: "screenshot", Group: "Screenshots", Capture: true, Selection: "pin", Preview: "private"},
		{Name: "pinned", Kept: true, Selection: "not allowed"},
		{Name: "work", WorkID: "active", Selection: "no"},
		{Name: "old", WorkID: "closed"},
		{Name: "recent capture", Capture: true},
		{Name: "notes", Selection: "keep", Modified: time.Now()},
	}, Work: []deskGroupView{{ID: "active", Missing: []string{"private"}}, {ID: "closed", Finished: true}}}
	shots := desktopRecommendation(view, "shots")
	if len(shots.Rows) != 1 || shots.Rows[0].Name != "screenshot" || shots.Rows[0].Preview != "" || shots.Rows[0].Selection != "" {
		t.Fatal(shots.Rows)
	}
	pin := desktopRecommendation(view, "pin")
	if len(pin.Rows) != 2 || pin.Rows[0].Selection != "keep" || pin.Rows[1].Preview != "" {
		t.Fatal(pin.Rows)
	}
	resume := desktopRecommendation(view, "resume")
	if len(resume.Work) != 1 || len(resume.Work[0].Missing) > 0 || len(resume.Rows) != 2 || resume.Rows[0].Selection != "" || resume.Rows[1].Name != "work" {
		t.Fatal(resume.Rows)
	}
}

func TestManagerReviewDownloadHandoffAndConfirmation(t *testing.T) {
	requireMacMove(t)
	f, _, _ := mailroomFixture(t)
	t.Setenv("HOME", t.TempDir())
	file := filepath.Join(f.root, "brief (1).pdf")
	putDownload(t, file, "private review example")
	putDownload(t, filepath.Join(f.root, "brief.pdf"), "private review example")
	hire := ManagerAssignment{HQ: "home", Link: "project", Name: "Rae", Instance: "one", Idea: "tidy"}
	host := &testReviewHost{hire: hire, root: directoryid.At(f.root)}
	f.h.SetManagerReviews(host)
	wrong := hire
	wrong.Instance = "two"
	out, _ := proposalCall(t, f, f.h.ManagerReview, "", wrong)
	if out.Code != 409 || strings.Contains(out.Body.String(), "brief") {
		t.Fatal("returned another manager's listing")
	}
	out, _ = proposalCall(t, f, f.h.ManagerReview, "", map[string]string{"idea": "tidy", "path": "other"})
	if out.Code != 400 || host.calls != 1 {
		t.Fatal("accepted arbitrary path")
	}
	out, _ = proposalCall(t, f, f.h.ManagerReview, "", hire)
	var response struct {
		Manager ReviewManager
		Result  downloadsReview
	}
	decodeAnswer(t, out, &response)
	if out.Header().Get("Cache-Control") != "no-store" || response.Manager.Instance != hire.Instance || strings.Contains(out.Body.String(), "private review example") || strings.Contains(out.Body.String(), host.root) {
		t.Fatal("incorrect attribution or leaked a private field")
	}
	result := response.Result
	idx := slices.IndexFunc(result.Groups, func(g copySuggestion) bool {
		return len(g.Rows) > 0 && result.Entries[g.Rows[0]].Name == "brief.pdf"
	})
	if idx < 0 || len(result.Groups[idx].Selected) != 1 {
		t.Fatalf("unexpected groups: %+v", result.Groups)
	}
	g := result.Groups[idx]
	keeper, copyFile := result.Entries[g.Rows[0]], result.Entries[g.Selected[0]]
	if keeper.Name != "brief.pdf" || copyFile.Name != "brief (1).pdf" {
		t.Fatal("misidentified keeper")
	}
	item := inboxChoice{Decision: "trash", linkedMoveBodyItem: linkedMoveBodyItem{copyFile.Name, copyFile.Selection}, CopyOf: &linkedMoveBodyItem{keeper.Name, keeper.Selection}}
	req := inboxRequest{Manager: &hire, Action: "preview", Items: []inboxChoice{item}, ID: uuid.NewString()}
	var review struct{ Confirmation string }
	f.inbox(t, req, &review)
	req.Action, req.Confirmation = "confirm", review.Confirmation
	host.hire = wrong
	for _, a := range []*ManagerAssignment{&hire, &wrong, nil} {
		req.Manager = a
		out, _ = proposalCall(t, f, f.h.DownloadBatch, "", req)
		if out.Code != 409 || !exists(t, file) {
			t.Fatalf("transferred a cleanup to another hire: %d", out.Code)
		}
	}
	host.hire = hire
	req.Manager = &hire
	var receipt inboxReceipt
	f.inbox(t, req, &receipt)
	if exists(t, file) || !receipt.CanUndo {
		t.Fatal("expected an undoable move")
	}
	host.hire = wrong
	out, _ = proposalCall(t, f, f.h.DownloadBatch, "", inboxRequest{Action: "undo", ID: req.ID, Manager: &wrong})
	if out.Code != 409 || exists(t, file) {
		t.Fatal("another hire claimed receipt")
	}
	f.inbox(t, inboxRequest{Action: "undo", ID: req.ID}, &receipt)
	if contents, err := os.ReadFile(file); err != nil || string(contents) != "private review example" {
		t.Fatal("manual Undo was unavailable")
	}
}

func TestManagerReviewPDFPermissionCannotTransfer(t *testing.T) {
	f := newDownloadRequest(t)
	putDownload(t, filepath.Join(f.root, "request.pdf"), "not opened")
	f.relist(t)
	hire := ManagerAssignment{HQ: "home", Link: "project", Name: "Avery", Instance: "one", Idea: "summarize"}
	host := &testReviewHost{hire: hire, root: directoryid.At(f.root)}
	f.h.SetManagerReviews(host)
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.ManagerReview, "", hire)
	var response struct{ Result downloadsReview }
	decodeAnswer(t, out, &response)
	if len(response.Result.Entries) != 1 || response.Result.Entries[0].Version == "" || response.Result.Entries[0].Selection != "" || strings.Contains(out.Body.String(), "not opened") {
		t.Fatal("chooser exposed more than PDF metadata")
	}
	req := downloadRequestBody{Manager: &hire, Item: f.items["request.pdf"], Task: downloadAnswer, Request: "Summarize"}
	review := f.ask(t, req, 200)
	if review.Allow == "" {
		t.Fatal("missing permission")
	}
	req = review.allow(req)
	host.hire.Instance = "two"
	f.ask(t, req, 409)
	req.Manager = &host.hire
	f.ask(t, req, 409)
	req.Manager = nil
	f.ask(t, req, 409)
	if f.sent() != 0 {
		t.Fatal("a stale permission reached the model")
	}
}

func TestManagerReviewPinBelongsToOnlyThatHire(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	desktopFile(t, f.root, "notes.txt", "keep")
	hire := ManagerAssignment{HQ: "home", Link: "project", Name: "Pat", Instance: "one", Idea: "pin"}
	host := &testReviewHost{hire: hire, root: directoryid.At(f.root)}
	f.h.SetManagerReviews(host)
	out, _ := proposalCall(t, f, f.h.ManagerReview, "", hire)
	var response struct{ Result desktopView }
	decodeAnswer(t, out, &response)
	q := deskRequest(response.Result, "keep", "notes.txt")
	if len(q.Items) != 1 {
		t.Fatal("file not offered")
	}
	host.hire.Instance = "two"
	for _, a := range []*ManagerAssignment{&hire, &host.hire, nil} {
		q.Manager = a
		sendDesk(t, f, q, 409)
	}
	if desktopRead(t, f, 200).Rows[0].Kept {
		t.Fatal("stale pin applied")
	}
	host.hire = hire
	q.Manager = &hire
	sendDesk(t, f, q, 200)
	if !desktopRead(t, f, 200).Rows[0].Kept {
		t.Fatal("current pin was not applied")
	}
}

func TestManagerReviewProtectsModelSetup(t *testing.T) {
	f := newDownloadRequest(t)
	putDownload(t, filepath.Join(f.root, "example.pdf"), "sample")
	f.relist(t)
	hire := ManagerAssignment{HQ: "home", Link: "project", Name: "Avery", Instance: "one", Idea: "summarize"}
	host := &testReviewHost{hire: hire, root: directoryid.At(f.root)}
	f.h.SetManagerReviews(host)
	f.model.Setup = &InboxModelSetup{DownloadLead: DownloadLead{Lead: "Avery"}, Reason: "no model"}
	body := downloadRequestBody{Item: f.items["example.pdf"], Manager: &hire, Task: downloadAnswer, Request: "Summarize"}
	if err := f.h.store.SaveWorkspaceAgent(f.id, "Avery", &agent.Agent{}); err != nil {
		t.Fatal(err)
	}
	host.hire.Instance = "two"
	f.ask(t, body, 409)
	patch := func(w http.ResponseWriter, r *http.Request) {
		r.Method = http.MethodPatch
		r.SetPathValue("name", "Avery")
		f.h.UpdateWorkspaceAgentModel(w, r)
	}
	save := UpdateWorkspaceAgentModelRequest{Manager: &hire, Model: "new", LLMProvider: "local"}
	out, _ := proposalCall(t, f.linkedOpenFixture, patch, "", save)
	if out.Code != 409 {
		t.Fatalf("stale save: %d %s", out.Code, out.Body.String())
	}
	a, ok, err := f.h.store.GetWorkspaceAgent(f.id, "Avery")
	if err != nil || !ok || a.Settings.Model == "new" {
		t.Fatal("changed a replacement agent")
	}
	host.hire = hire
	out, _ = proposalCall(t, f.linkedOpenFixture, patch, "", save)
	if out.Code != 200 {
		t.Fatalf("valid model edit refused: %d %s", out.Code, out.Body.String())
	}
}

func TestManagerReviewStopsBetweenCleanupItemsAndPreservesManualUndo(t *testing.T) {
	requireMacMove(t)
	for _, action := range []string{"confirm", "undo"} {
		t.Run(action, func(t *testing.T) {
			f, _, _ := mailroomFixture(t)
			t.Setenv("HOME", t.TempDir())
			hire := ManagerAssignment{HQ: "home", Link: "project", Name: "Avery", Instance: "one", Idea: "tidy"}
			host := &testReviewHost{hire: hire, root: directoryid.At(f.root)}
			f.h.SetManagerReviews(host)
			names := []string{"report.pdf", "report (1).pdf", "report (2).pdf"}
			for _, name := range names {
				putDownload(t, filepath.Join(f.root, name), "equal")
			}
			rows, _ := f.listAt(t)
			file := func(i int) linkedMoveBodyItem { return linkedMoveBodyItem{names[i], rows[names[i]].MoveSelection} }
			keeper := file(0)
			req := inboxRequest{ID: uuid.NewString(), Action: "preview", Manager: &hire}
			for i := 1; i <= 2; i++ {
				req.Items = append(req.Items, inboxChoice{linkedMoveBodyItem: file(i), CopyOf: &keeper, Decision: "trash"})
			}
			var review struct{ Confirmation string }
			f.inbox(t, req, &review)
			req.Action, req.Confirmation = "confirm", review.Confirmation
			var receipt inboxReceipt
			present := func(i int) bool { return exists(t, filepath.Join(f.root, names[i])) }
			if action == "confirm" {
				host.active = func() bool { return present(1) }
			}
			f.inbox(t, req, &receipt)
			if action == "undo" {
				if present(1) || present(2) {
					t.Fatal("fixture did not move both files")
				}
				host.active = func() bool { return !present(2) }
				f.inbox(t, inboxRequest{ID: req.ID, Action: "undo", Manager: &hire}, &receipt)
			}
			if !present(0) || present(1) || !present(2) || !receipt.CanUndo {
				t.Fatal("did not stop after one operation", receipt)
			}
			f.inbox(t, inboxRequest{ID: req.ID, Action: "undo"}, &receipt)
			if !present(0) || !present(1) || !present(2) || receipt.CanUndo {
				t.Fatal("incomplete manual recovery", receipt)
			}
		})
	}
}

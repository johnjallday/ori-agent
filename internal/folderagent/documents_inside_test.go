package folderagent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func (f *overviewFixture) inside(t *testing.T, parent string) DocumentsInsidePreview {
	t.Helper()
	p, err := f.s.DocumentsInside(t.Context(), f.a.Owner, f.a.WorkspaceID, f.view.Revision, parent)
	if err != nil || p.Snapshot == "" {
		t.Fatal(err, p)
	}
	return p
}

func addClues(t *testing.T, f *overviewFixture, parent string) DocumentsInsideSelection {
	t.Helper()
	root := filepath.Join(f.a.Root, parent)
	if err := os.Mkdir(filepath.Join(root, "Concert"), 0750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Concert/Deeper.txt", "Mix.md", "Omit.txt", ".hidden"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("private bytes"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(root, "Mix.md"), filepath.Join(root, "Linked.md")); err != nil {
		t.Fatal(err)
	}
	p := f.inside(t, parent)
	if len(p.Names) != 3 || !slices.Contains(p.Names, DocumentsChild{Name: "Concert", Folder: true}) || !slices.Contains(p.Names, DocumentsChild{Name: "Mix.md"}) {
		t.Fatalf("unexpected child names: %+v", p.Names)
	}
	b, _ := json.Marshal(p)
	for _, hidden := range []string{"private bytes", "Deeper", "Linked", ".hidden", "modified", "Identity", root} {
		if strings.Contains(string(b), hidden) {
			t.Fatal("exposed listing metadata", hidden)
		}
	}
	return DocumentsInsideSelection{Folder: parent, Snapshot: p.Snapshot, Names: []string{"Concert", "Mix.md"}}
}

func TestDocumentsInsideOnlySelectedCluesAndTopLevelMembership(t *testing.T) {
	f := overview(t)
	pick := addClues(t, f, "Session notes")
	other := addClues(t, f, "REAPER Media")
	other.Names = []string{"Mix.md"}
	view, err := f.s.DocumentsFirstLook(f.a.Owner, f.a.WorkspaceID)
	if err != nil || view.Revision != f.view.Revision || len(view.Listed) > 0 || f.calls != 0 {
		t.Fatal("listing changed saved state")
	}
	root := f.preview(t)
	if strings.Contains(root.Payload, "Mix.md") || root.Instructions != overviewInstructions {
		t.Fatal("unrequested clues in the preview", root)
	}
	f.selection.Inside = []DocumentsInsideSelection{pick, other}
	p := f.preview(t)
	if !strings.Contains(p.Instructions, "context_by_folder") || !strings.Contains(p.Payload, `"context_by_folder":[{"folder":"Session notes","subfolders":["Concert"],"filenames":["Mix.md"],"partial":true},{"folder":"REAPER Media","filenames":["Mix.md"],"partial":true}]`) {
		t.Fatal(p)
	}
	for _, hidden := range []string{"Omit", "Deeper", "private bytes", f.a.Root, pick.Snapshot, "modified", "snapshot", "Left out"} {
		if strings.Contains(p.Payload, hidden) {
			t.Fatal("unselected or private data in payload", hidden)
		}
	}
	if _, err := f.request(t, root.Approval); err == nil || f.calls != 0 {
		t.Fatal("used the earlier approval")
	}
	f.selection.Inside[0].Names = []string{"Concert"}
	if _, err := f.request(t, p.Approval); err == nil || f.calls != 0 {
		t.Fatal("used approval after unchecking a clue")
	}
	f.selection.Inside[0] = pick
	f.reply = strings.Replace(f.reply, `"groups":[`, `"groups":[{"name":"Wrong","folders":["Concert","Session notes"],"reason":"Concert is a subfolder."},`, 1)
	result, err := f.request(t, p.Approval)
	if err != nil || f.calls != 1 || p.Payload != f.payload || result.Report == nil || result.Report.NamesChecked != 4 || len(result.Report.Suggestions) != 1 || result.Report.Suggestions[0].Name != "Music" {
		t.Fatal(err, result, f.payload)
	}
	if !result.Report.UsedInsideNames || !strings.Contains(result.Report.Basis, "inside folders") {
		t.Fatal("missing disclosure", result.Report.Basis)
	}
	saved, _ := json.Marshal(result.Report)
	if strings.Contains(string(saved), "Concert") || strings.Contains(string(saved), "Mix.md") || strings.Contains(string(saved), pick.Snapshot) {
		t.Fatal("nested selections persisted as report entries")
	}
}

func TestDocumentsInsideRejectsUnwitnessedContext(t *testing.T) {
	f := overview(t)
	for _, name := range []string{"Studio.md", "../other", "REAPER Media/Concert", "unknown", ""} {
		if _, err := f.s.DocumentsInside(t.Context(), f.a.Owner, f.a.WorkspaceID, f.view.Revision, name); err == nil {
			t.Fatal("listed", name)
		}
	}
	if _, err := f.s.DocumentsInside(t.Context(), f.a.Owner, f.a.WorkspaceID, "old", "Session notes"); err == nil {
		t.Fatal("listed from stale report")
	}
	if p := f.inside(t, "REAPER Media"); len(p.Names) != 0 || p.Partial {
		t.Fatal("empty folder", p)
	}
	pick := addClues(t, f, "Session notes")
	omitted := addClues(t, f, "Left out")
	for _, picks := range [][]DocumentsInsideSelection{
		{pick, pick}, {omitted},
		{{Folder: "REAPER Media", Snapshot: pick.Snapshot, Names: pick.Names}},
		{{Folder: pick.Folder, Snapshot: pick.Snapshot}},
		{{Folder: pick.Folder, Snapshot: pick.Snapshot, Names: []string{"Mix.md", "Mix.md"}}},
		{{Folder: pick.Folder, Snapshot: pick.Snapshot, Names: []string{"Concert/Deeper.txt"}}},
		{{Folder: pick.Folder, Snapshot: pick.Snapshot, Names: []string{"Linked.md"}}},
		{{Folder: pick.Folder, Names: pick.Names}},
	} {
		f.selection.Inside = picks
		if _, err := f.request(t, ""); err == nil {
			t.Fatalf("admitted invalid selection: %+v", picks)
		}
	}
	f.selection.Inside = nil
	f.read(t)
	f.selection.Inside = []DocumentsInsideSelection{pick}
	if _, err := f.request(t, ""); err == nil {
		t.Fatal("mixed nested names and approved excerpts")
	}
}

func TestDocumentsInsideDetectsChangesOnBothSidesOfSend(t *testing.T) {
	for _, mode := range []string{"before", "during", "parent", "new snapshot"} {
		t.Run(mode, func(t *testing.T) {
			f := overview(t)
			pick := addClues(t, f, "Session notes")
			f.selection.Inside = []DocumentsInsideSelection{pick}
			p := f.preview(t)
			dir := filepath.Join(f.a.Root, pick.Folder)
			change := func() {
				if err := os.WriteFile(filepath.Join(dir, "Mix.md"), []byte("updated file"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			want := 0
			switch mode {
			case "during":
				want = 1
				f.model.Send = func(context.Context, string, string) (string, error) {
					f.calls++
					change()
					return f.reply, nil
				}
			case "parent":
				if err := os.Rename(dir, dir+" old"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(dir+" old", dir); err != nil {
					t.Fatal(err)
				}
			default:
				change()
				if mode == "new snapshot" {
					f.selection.Inside[0].Snapshot = f.inside(t, pick.Folder).Snapshot
				}
			}
			if _, err := f.request(t, p.Approval); err == nil || f.calls != want {
				t.Fatal("accepted change", err, f.calls)
			}
			view, err := f.s.DocumentsFirstLook(f.a.Owner, f.a.WorkspaceID)
			if err != nil || view.Revision != f.view.Revision {
				t.Fatal("changed report", err)
			}
		})
	}
}

func TestDocumentsInsideBoundsAllSelectedNames(t *testing.T) {
	for _, length := range []int{4, 150} {
		f := overview(t)
		for _, parent := range f.selection.Names[:3] {
			for i := 0; i < 42; i++ {
				name := fmt.Sprintf("%s%02d", strings.Repeat("x", length), i)
				if err := os.WriteFile(filepath.Join(f.a.Root, parent, name), nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			p := f.inside(t, parent)
			if len(p.Names) != 40 || !p.Partial {
				t.Fatal("unbounded listing")
			}
			pick := DocumentsInsideSelection{Folder: parent, Snapshot: p.Snapshot}
			for _, e := range p.Names {
				pick.Names = append(pick.Names, e.Name)
			}
			f.selection.Inside = append(f.selection.Inside, pick)
		}
		f.selection.Inside[2].Names = f.selection.Inside[2].Names[:12]
		if length == 4 {
			f.preview(t)
			f.selection.Inside[2].Names = f.selection.Inside[2].Names[:13]
		}
		if _, err := f.request(t, ""); err == nil {
			t.Fatal("over budget", length)
		}
	}
}

func TestDocumentsInsideBatchChecksEachParentBeforePreview(t *testing.T) {
	f := overview(t)
	pick := addClues(t, f, "Session notes")
	lookup := func(names ...string) (map[string]DocumentsInsidePreview, error) {
		return f.s.DocumentsInsideBatch(t.Context(), f.a.Owner, f.a.WorkspaceID, f.view.Revision, names)
	}
	rows, err := lookup("Session notes", "REAPER Media")
	if err != nil || len(rows) != 2 || rows[pick.Folder].Snapshot != pick.Snapshot || len(rows[pick.Folder].Names) != 3 || rows["REAPER Media"].Names == nil || f.calls != 0 {
		t.Fatal(rows, err, f.calls)
	}
	for _, bad := range [][]string{nil, {"Session notes", "Session notes"}, {"REAPER Media", "Studio.md"}, {"Session notes", "../outside"}, make([]string, maxReviewNames+1)} {
		if got, err := lookup(bad...); err == nil || got != nil {
			t.Fatal("invalid batch", got)
		}
	}
	if err := os.Rename(filepath.Join(f.a.Root, "REAPER Media"), filepath.Join(f.a.Root, "Renamed")); err != nil {
		t.Fatal(err)
	}
	rows, err = lookup("Session notes", "REAPER Media")
	if err != nil || len(rows) != 1 || rows[pick.Folder].Snapshot != pick.Snapshot {
		t.Fatal("unavailable parent was treated as empty", rows, err)
	}
}

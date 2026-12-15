package folderagent

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDocumentsGroupSaveCorrectUndoAndDismiss(t *testing.T) {
	l, _, v := documentsFixture(t, "UAD A", "UAD B", "UAD C", "UAD D", "UAD E", "Other")
	s := l.svc
	change := func(action, name string, folders []string) {
		t.Helper()
		q := DocumentsChoice{Action: action, Name: name, Folders: folders, Revision: v.Revision}
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err != nil {
			t.Fatal(err)
		}
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
			t.Fatal("replay accepted")
		}
		var err error
		v, err = s.DocumentsFirstLook("me", "studio")
		if err != nil {
			t.Fatal(err)
		}
	}
	change("keep", "Studio tools", v.Members[:4])
	change("keep", "Studio", v.Members[:3])
	change("undo", "", nil)
	if v.Group.Name != "Studio tools" || !slices.Equal(v.Group.Folders, v.Members[:4]) || len(v.History) != 2 || !v.History[1].Undone {
		t.Fatalf("%+v", v)
	}
	change("undo", "", nil)
	if v.Group != nil {
		t.Fatal(v.Group)
	}
	change("separate", "", nil)
	if len(v.Members) != 0 {
		t.Fatal("repeated suggestion")
	}
	change("undo", "", nil)
	change("dismiss", "", nil)
	if len(v.Members) != 0 || strings.Contains(v.Observation, "UAD") || l.memory.calls.Load() != 0 || l.pins.calls.Load() != 1 {
		t.Fatal("dismissal changed authority or repeated suggestion")
	}
}

func TestDocumentsGroupRejectsForeignDuplicateAndReplacedMembers(t *testing.T) {
	l, a, v := documentsFixture(t, "UAD A", "UAD B", "UAD C", "Other")
	q := DocumentsChoice{Action: "keep", Name: "Studio", Folders: v.Members, Revision: v.Revision}
	deny := func(owner string, choice DocumentsChoice) {
		t.Helper()
		if _, err := l.svc.ChooseDocuments(t.Context(), owner, "studio", choice); err == nil {
			t.Fatal("accepted", choice)
		}
	}
	deny("other", q)
	for _, bad := range [][]string{{"UAD A", "UAD A"}, {"UAD B"}, {"Other", "UAD C"}} {
		forged := q
		forged.Folders = bad
		deny("me", forged)
	}
	for _, name := range []string{"", "../x", "\n", strings.Repeat("a", 65)} {
		forged := q
		forged.Name = name
		deny("me", forged)
	}
	a.Reference = "new"
	deny("me", q)
	a.Reference = "ref"
	p := filepath.Join(a.Root, "UAD A")
	if err := os.Rename(p, p+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(p, 0o750); err != nil {
		t.Fatal(err)
	}
	deny("me", q)
	deny("me", DocumentsChoice{Action: "list", Revision: v.Revision, Folders: []string{"UAD A"}})
	got, err := l.svc.DocumentsFirstLook("me", "studio")
	if err != nil || got.Revision != v.Revision || got.Group != nil {
		t.Fatal("refusal was not inert")
	}
}

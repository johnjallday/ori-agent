package server

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// hire-starts-look PRD 40, 41, 44: each linked folder has its own ordinary
// Memory entry. Setting one folder up again replaces that folder's entry and
// no other: not another link's (even with the same folder name), not the fed
// folder's "What this folder is", not one the person edited in the Memory
// station (which is theirs from then on).
func TestRememberLinked_ReplacesOnlyThisLinksEntry(t *testing.T) {
	files, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := files.Save(&workspace.Workspace{ID: "studio", Name: "Studio", Status: workspace.StatusActive}); err != nil {
		t.Fatal(err)
	}
	store := workspace.NewMemoryStore(files)
	memory := folderAgentMemory{store: store}
	if err := memory.Remember("studio", folderagent.MemoryTitle+" Songs.", folderlook.SourceFirstLookModel+"/m/t"); err != nil {
		t.Fatal(err)
	}
	if err := store.Append("studio", workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-01", Provenance: "user", Text: "What Demos is: my own words."}); err != nil {
		t.Fatal(err)
	}
	save := func(link, text string) {
		t.Helper()
		if err := memory.RememberLinked("studio", link, text, folderagent.LinkedMemoryPrefix(link)+"claude-sonnet-5-5"); err != nil {
			t.Fatal(err)
		}
	}
	save("a", "What Demos is: Three songs in progress.")
	save("b", "What Demos is: A second Demos folder of stems.")
	save("a", "What Demos is: Four songs now.")
	doc, err := store.Read("studio")
	if err != nil {
		t.Fatal(err)
	}
	var texts []string
	for _, e := range doc.Entries() {
		texts = append(texts, e.Provenance+" | "+e.Text)
		if strings.HasPrefix(e.Provenance, folderagent.LinkedMemorySource) && e.Type != workspace.MemoryTypeFact {
			t.Fatalf("a linked entry is not an ordinary fact: %+v", e)
		}
	}
	want := []string{
		"first_look_model/m/t | What this folder is: Songs.",
		"user | What Demos is: my own words.",
		"linked_look/b/claude-sonnet-5-5 | What Demos is: A second Demos folder of stems.",
		"linked_look/a/claude-sonnet-5-5 | What Demos is: Four songs now.",
	}
	if strings.Join(texts, "\n") != strings.Join(want, "\n") {
		t.Fatalf("memory =\n%s", strings.Join(texts, "\n"))
	}
	// An entry that does not name its link is refused, and nothing changes.
	if err := memory.RememberLinked("studio", "a", "What Demos is: x.", "first_look_model/m"); err == nil {
		t.Fatal("an entry without its link's provenance was saved")
	}
}

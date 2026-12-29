package sessionhttp

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func exampleBaseReport() *projectGuide {
	return &projectGuide{
		Name: "North", Scope: "context",
		guideReport: guideReport{
			Overview:    "Make a journal and print it.",
			Connections: "Beacon prints the journal from Atlas.",
			First:       2, Reason: "Print a short trip.",
		},
		Projects: []guideProject{{"Atlas", "Map a journey."}, {"Beacon", "Print a booklet."}},
	}
}

func TestBaseGuideMarkdownIsReadableEditableAndReversible(t *testing.T) {
	guide := exampleBaseReport()
	data := string(guide.markdown())
	for _, part := range []string{"# Base guide · North", "## Projects", "### Atlas", "Map a journey.", "## How they connect", "## Start with Beacon"} {
		if !strings.Contains(data, part) {
			t.Fatal(data)
		}
	}
	edited := strings.ReplaceAll(strings.Replace(data, "Map a journey.", "Chart a hike.", 1), "\n", "\r\n")
	if g := parseGuideMarkdown([]byte(edited)); g == nil || g.Projects[0].Description != "Chart a hike." {
		t.Fatal(g)
	}
	for _, bad := range []string{"unrelated file", data + "\n## Private\n", strings.Replace(data, "Start with Beacon", "Start with X", 1), strings.Replace(data, "### Atlas", "### Beacon", 1), strings.Replace(data, "Map a journey.", strings.Repeat("x", 241), 1)} {
		if parseGuideMarkdown([]byte(bad)) != nil {
			t.Fatal(bad)
		}
	}
	guide.Name = "Field *notes*"
	guide.Projects[1].Title = "A [book] & _photos_"
	guide.Projects[0].Description = "![poster](https://example.org) <img src=x> \\* & text"
	for _, scope := range []string{"context", "all", "ask", "one"} {
		guide.Scope = scope
		if scope == "one" {
			guide.Primary = 2
		}
		raw := guide.markdown()
		if !bytes.Contains(raw, []byte(`!\[poster\]`)) || !bytes.Contains(raw, []byte(`\<img src=x\>`)) || !reflect.DeepEqual(parseGuideMarkdown(raw), guide) {
			t.Fatalf("failed to round-trip %s", raw)
		}
	}
	guide.guideReport = guideReport{}
	if !reflect.DeepEqual(parseGuideMarkdown(guide.markdown()), guide) {
		t.Fatal("legacy guide did not round-trip")
	}
}

func TestBaseGuideFileRequiresDisclosureAndTracksOnlyApprovedContent(t *testing.T) {
	h, ws, _ := newGuidedBase(t)
	guide := exampleBaseReport()
	g := seedProjectGuide(t, h, ws, guide)
	folder, err := h.workspaceStore.GetFolderPath(ws.ID)
	if err != nil || g.FileStatus != "new" || g.FilePath != filepath.Join(folder, "BASE.md") {
		t.Fatal(g, err)
	}
	a := guideAction{Action: "edit_guide", Revision: g.Revision, Guide: guide}
	welcomePost(t, ws.ID, h.BaseGuide, a, 400, nil)
	if _, err = os.Lstat(g.FilePath); !os.IsNotExist(err) {
		t.Fatal("opened or saved a legacy guide without disclosure")
	}
	a.WriteFile = true
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, nil)
	g = getGuide(t, h, ws.ID, 200)
	if g.FileStatus != "saved" || !g.FileApproved || !reflect.DeepEqual(g.Guide, guide) {
		t.Fatal(g)
	}
	info, err := os.Stat(g.FilePath)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal(info, err)
	}
	var stored string
	if err := h.store.DB().QueryRowContext(t.Context(), "SELECT state FROM base_guides WHERE base_id=?", ws.ID).Scan(&stored); err != nil || strings.Contains(stored, "Beacon") || !strings.Contains(stored, "approved_base_md") {
		t.Fatal(stored, err)
	}
	a.Guide.Overview = "Stale edit."
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	read, err := os.ReadFile(g.FilePath)
	if err != nil || !bytes.Equal(read, g.Guide.markdown()) {
		t.Fatal(string(read), err)
	}
	chat := func() string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, "Alex", guideInstance(ws, ws.OwnerUserID))
	}
	changed := bytes.Replace(read, []byte("Map a journey."), []byte("Map a holiday."), 1)
	if err = os.WriteFile(g.FilePath, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(g.FilePath, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	a.Revision = g.Revision
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	g = getGuide(t, h, ws.ID, 200)
	if g.Guide != nil || g.FileStatus != "changed" || chat() != "" {
		t.Fatal(g, chat())
	}
	a.Revision = g.Revision
	welcomePost(t, ws.ID, h.BaseGuide, a, 400, nil)
	var preview struct {
		Guide  *projectGuide
		Review string
	}
	a = guideAction{Action: "preview_guide_file", Revision: g.Revision}
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	if preview.Guide.Projects[0].Description != "Map a holiday." || preview.Review == "" || chat() != "" {
		t.Fatal(preview)
	}
	a.Action = "approve_guide_file"
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Review = preview.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, nil)
	if !strings.Contains(chat(), "Map a holiday.") {
		t.Fatal(chat())
	}
	if err := os.Rename(g.FilePath, g.FilePath+".moved"); err != nil {
		t.Fatal(err)
	}
	g = getGuide(t, h, ws.ID, 200)
	if g.Guide != nil || g.FileStatus != "missing" || chat() != "" {
		t.Fatal(g)
	}
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "forget_guide", Revision: g.Revision}, 200, nil)
	if err := os.Rename(g.FilePath+".moved", g.FilePath); err != nil {
		t.Fatal(err)
	}
	if chat() != "" || getGuide(t, h, ws.ID, 200).FileStatus != "found" {
		t.Fatal("forgotten file restored manager approval")
	}
}

func TestBaseGuideFileNeverPublishesAnUnclaimedVersion(t *testing.T) {
	h, ws, _ := newGuidedBase(t)
	guide := exampleBaseReport()
	g := seedProjectGuide(t, h, ws, guide)
	path := g.FilePath
	other := []byte("This file belongs to me.")
	if err := os.WriteFile(path, other, 0600); err != nil {
		t.Fatal(err)
	}
	save := guideAction{Action: "edit_guide", Guide: guide, Revision: g.Revision, WriteFile: true}
	welcomePost(t, ws.ID, h.BaseGuide, save, 409, nil)
	g = getGuide(t, h, ws.ID, 200)
	if g.FileStatus != "found" || g.Guide == nil {
		t.Fatal(g)
	}
	save.Revision = g.Revision
	welcomePost(t, ws.ID, h.BaseGuide, save, 409, nil)
	a := guideAction{Action: "preview_guide_file", Revision: g.Revision}
	welcomePost(t, ws.ID, h.BaseGuide, a, 400, nil)
	if raw, err := os.ReadFile(path); err != nil || !bytes.Equal(raw, other) {
		t.Fatal(string(raw), err)
	}
	if err := os.WriteFile(path, guide.markdown(), 0600); err != nil {
		t.Fatal(err)
	}
	var preview struct{ Review string }
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	guide.Overview = "A new version never approved."
	if err := os.WriteFile(path, guide.markdown(), 0600); err != nil {
		t.Fatal(err)
	}
	a.Action, a.Review = "approve_guide_file", preview.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error { w.AgentInstances[0].ID = "new-instance"; return nil }); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	fresh := getGuide(t, h, ws.ID, 200)
	if fresh.Guide != nil || fresh.FileApproved || fresh.FileStatus != "found" {
		t.Fatal("copied or unapproved guide became manager context")
	}
}

func TestBaseGuideFileBlocksLinksAndOversizedCopies(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	target := filepath.Join(t.TempDir(), "guide")
	if err := os.WriteFile(target, exampleBaseReport().markdown(), 0600); err != nil {
		t.Fatal(err)
	}
	for _, link := range []func(string, string) error{os.Symlink, os.Link} {
		if err := link(target, g.FilePath); err != nil {
			t.Fatal(err)
		}
		fresh := getGuide(t, h, ws.ID, 200)
		if fresh.Guide != nil || fresh.FileStatus != "unavailable" {
			t.Fatal(fresh)
		}
		welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "preview_guide_file", Revision: fresh.Revision}, 409, nil)
		if err := os.Remove(g.FilePath); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(g.FilePath, bytes.Repeat([]byte("x"), 33<<10), 0600); err != nil {
		t.Fatal(err)
	}
	if fresh := getGuide(t, h, ws.ID, 200); fresh.FileStatus != "unavailable" {
		t.Fatal(fresh)
	}
}

func TestBaseGuideFileIsNotWrittenAfterDatabaseRefusal(t *testing.T) {
	h, ws, _ := newGuidedBase(t)
	guide := exampleBaseReport()
	g := seedProjectGuide(t, h, ws, guide)
	if _, err := h.store.DB().ExecContext(t.Context(), "CREATE TRIGGER reject_guide BEFORE UPDATE ON base_guides BEGIN SELECT RAISE(ABORT, 'refused'); END"); err != nil {
		t.Fatal(err)
	}
	guide.Overview = "Refused version."
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "edit_guide", WriteFile: true, Revision: g.Revision, Guide: guide}, 500, nil)
	if _, err := os.Lstat(g.FilePath); !os.IsNotExist(err) {
		t.Fatal("file created despite failed approval")
	}
	if read := getGuide(t, h, ws.ID, 200); read.Guide.Overview != g.Guide.Overview {
		t.Fatal("lost previous guide")
	}
}

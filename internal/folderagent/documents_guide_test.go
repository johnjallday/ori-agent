package folderagent

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

const guideReply = `{"overview":"These names suggest recording projects.","sections":[{"title":"Audio software","names":["REAPER Media"],"observation":"REAPER Media may be application managed.","guidance":"Leave REAPER Media where it is."},{"title":"Studio notes","names":["Session notes","Studio.md"],"observation":"The names suggest session records.","guidance":"Look in Session notes for past sessions."}],"questions":[{"section":"Presets","about":["Audio presets"],"question":"Are the Audio presets yours or bought?","choices":[{"label":"Mine","guidance":"Treat Audio presets as your own work."},{"label":"Bought","guidance":"Treat Audio presets as bought, never as your own work."}]}]}`

func TestDocumentsGuideBoundApprovalAndTransientDraft(t *testing.T) {
	f := overview(t)
	tag := f.preview(t)
	f.selection.Guide = true
	if _, err := f.request(t, tag.Approval); err == nil || f.calls != 0 {
		t.Fatal("reused tag approval")
	}
	p := f.preview(t)
	if p.Instructions != guideInstructions || p.Payload != tag.Payload || strings.Contains(p.Payload, studioQuote) {
		t.Fatal(p)
	}
	f.reply = guideReply
	result, err := f.request(t, p.Approval)
	if err != nil || f.calls != 1 || result.Report != nil || result.Guide == nil || len(result.Guide.Sections) != 2 || len(result.Guide.Questions) != 1 {
		t.Fatal(result, err)
	}
	if _, err = f.request(t, p.Approval); err == nil || f.calls != 1 {
		t.Fatal("replayed guide")
	}
	record, err := f.s.deps.Store.Read(f.a.WorkspaceID)
	if err != nil || record.documentsSummary().Revision != f.view.Revision || record.DocumentsLook.Advice != nil {
		t.Fatal("guide changed report", err)
	}
	f.reply = `{"groups":[]}`
	if _, err = f.request(t, f.preview(t).Approval); !errors.Is(err, ErrDocumentsReply) {
		t.Fatal(err)
	}
	f.selection = DocumentsSelection{Guide: true, Excerpts: []DocumentsExcerpt{{Name: "Studio.md"}}}
	if _, err = f.request(t, ""); err == nil {
		t.Fatal("guide accepted excerpts")
	}
}

func TestDocumentsGuideRejectsUngroundedSections(t *testing.T) {
	in := documentsNamesInput{Folders: []string{"REAPER Media", "Session notes", "Audio presets"}, Files: []string{"Studio.md"}}
	caution := strings.Replace(guideReply, "Leave REAPER Media where it is.", "Never move app folders.", 1)
	if g := in.parseGuide(caution, nil); g == nil || g.Sections[0].Guidance != "Never move app folders." {
		t.Fatal(g)
	}
	unsafe := strings.Replace(guideReply, "Leave REAPER Media where it is.", "Move everything to a new location.", 1)
	if g := in.parseGuide(unsafe, nil); g == nil || len(g.Sections) != 1 || g.Sections[0].Title != "Studio notes" {
		t.Fatal(g)
	}
	for _, bad := range []string{
		strings.Replace(guideReply, `"REAPER Media"`, `"REAPER Media","Left out"`, 1),
		strings.Replace(guideReply, "Audio software", "link.example", 1),
		strings.Replace(guideReply, "Audio software", "studio notes", 1),
		strings.Replace(guideReply, "Leave REAPER", "<script>", 1),
	} {
		if g := in.parseGuide(bad, nil); g == nil || len(g.Sections) != 1 {
			t.Fatal(bad, g)
		}
	}
	if g := (documentsNamesInput{}).parseGuide(guideReply, nil); g != nil {
		t.Fatal(g)
	}
}

func TestDocumentsGuideAfterSavedTagReview(t *testing.T) {
	f := overview(t)
	f.read(t)
	before := f.view
	if len(before.GuideNames) != 5 {
		t.Fatal(before.GuideNames)
	}
	f.selection = DocumentsSelection{Guide: true, Names: before.GuideNames}
	f.reply = guideReply
	draft, err := f.request(t, f.preview(t).Approval)
	if err != nil || draft.Guide == nil {
		t.Fatal(err, draft)
	}
	record, err := f.s.deps.Store.Read(f.a.WorkspaceID)
	if err != nil || record.documentsSummary().Revision != before.Revision {
		t.Fatal("replaced tag report", err)
	}
}

func TestDocumentsGuideAllowsLongerDraftThanTags(t *testing.T) {
	f := overview(t)
	for _, cli := range []bool{false, true} {
		f.selection.Guide = true
		f.model.CodexCLI = cli
		want := 150 * time.Second
		f.model.Send = func(ctx context.Context, _, _ string) (string, error) {
			deadline, ok := ctx.Deadline()
			if left := time.Until(deadline); !ok || left < want-time.Second || left > want {
				t.Fatalf("CLI=%v: got %v remaining, want about %v", cli, left, want)
			}
			return guideReply, nil
		}
		if _, err := f.request(t, f.preview(t).Approval); err != nil {
			t.Fatal(err)
		}
	}
}

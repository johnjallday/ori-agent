package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDesktopPreferenceRequiresAnExactMemoryReview(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	const name = "Screenshot 2025-03-04 at 14.15.16.png"
	desktopFile(t, f.root, name, "image")
	old := time.Now().Add(-15 * 24 * time.Hour)
	if err := os.Chtimes(filepath.Join(f.root, name), old, old); err != nil {
		t.Fatal(err)
	}
	memory := NewMemoryStore(f.h.folderResolver)
	v := desktopRead(t, f, 200)
	if v.Preference.Saved || v.Preference.Days != 7 || v.Suggestions != 1 {
		t.Fatal(v.Preference)
	}
	q := deskRequest(v, "preference")
	q.Days = 14
	sendDesk(t, f, q, 400)
	q.Days = 30
	sendDesk(t, f, q, 200)
	sendDesk(t, f, q, 409)
	next := desktopRead(t, f, 200)
	if !next.Preference.Saved || next.Preference.Days != 30 || next.Suggestions != 0 || !next.Rows[0].Capture || v.ScreenshotRevision == next.ScreenshotRevision {
		t.Fatal(next)
	}
	stale := deskRequest(next, "forget")
	if err := memory.Append(f.id, MemoryEntry{Type: MemoryTypeFeedback, Provenance: "other", Text: "Keep this", Date: "2025-01-03"}); err != nil {
		t.Fatal(err)
	}
	sendDesk(t, f, stale, 409)
	q = deskRequest(desktopRead(t, f, 200), "preference")
	q.Days = 7
	sendDesk(t, f, q, 200)
	if v = desktopRead(t, f, 200); v.Suggestions != 1 || !v.Preference.Saved || v.Preference.Days != 7 {
		t.Fatal(v)
	}
	sendDesk(t, f, deskRequest(v, "forget"), 200)
	raw, err := memory.ReadRaw(f.id)
	if err != nil || !strings.Contains(raw, "Keep this") || strings.Contains(raw, "desktop-review:") {
		t.Fatal(raw, err)
	}
	if v = desktopRead(t, f, 200); v.Preference.Saved || len(v.History) != 3 {
		t.Fatal(v)
	}
}

func TestDesktopFinishedMoveRequiresFreshReviewAndKeepsReceiptAfterUndo(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	docs := t.TempDir()
	f.link(t, "docs", "Documents", docs)
	const name = "Recording.wav"
	desktopFile(t, f.root, name, "mix")
	v := desktopRead(t, f, 200)
	q := deskRequest(v, "group", name)
	q.Title = "Recording"
	sendDesk(t, f, q, 200)
	change := func(action string) {
		t.Helper()
		v = desktopRead(t, f, 200)
		q = deskRequest(v, action)
		q.WorkID = v.Work[0].ID
		sendDesk(t, f, q, 200)
	}
	change("finish")
	review := desktopPreview(t, f, "move")
	desktopExpect(t, f.root, name, "mix")
	change("resume")
	sendDesk(t, f, review, 409)
	change("finish")
	sendDesk(t, f, review, 409)
	answer := sendDesk(t, f, desktopPreview(t, f, "move"), 200)
	desktopExpect(t, docs, name, "mix")
	v = desktopRead(t, f, 200)
	if v.Undo == nil || len(v.History[0].Outcomes) != 1 || len(v.Work[0].Missing) != 1 {
		t.Fatal(v)
	}
	if _, answer := undo(t, f, answer["move_id"].(string)); answer.Back != 1 {
		t.Fatal(answer)
	}
	v = desktopRead(t, f, 200)
	if v.Undo != nil || len(v.History[0].Outcomes) != 1 || len(v.Work[0].Missing) != 0 || v.Rows[0].WorkID != v.Work[0].ID {
		t.Fatal(v)
	}
	desktopExpect(t, f.root, name, "mix")
}

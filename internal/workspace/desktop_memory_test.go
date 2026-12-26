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
	desktopAge(t, f.root, name, 40*time.Minute)
	memory := NewMemoryStore(f.h.folderResolver)
	v := desktopRead(t, f, 200)
	if v.Preference.Saved || v.Preference.Wait != "30 minutes" || v.Suggestions != 1 {
		t.Fatal(v.Preference)
	}
	if raw, err := memory.ReadRaw(f.id); err != nil || strings.Contains(raw, "desktop-") {
		t.Fatal("opening wrote to Memory", raw, err)
	}
	q := deskRequest(v, "preference")
	for _, minutes := range []int{0, 7, 45, 14 * 24 * 60, -30} {
		q.Minutes = minutes
		sendDesk(t, f, q, 400)
	}
	q.Minutes = 24 * 60
	sendDesk(t, f, q, 200)
	sendDesk(t, f, q, 409)
	next := desktopRead(t, f, 200)
	if !next.Preference.Saved || next.Preference.Wait != "1 day" || next.Suggestions != 0 || !next.Rows[0].Capture || v.ScreenshotRevision == next.ScreenshotRevision {
		t.Fatal(next)
	}
	// Any Memory edit since the panel opened ends that Save.
	stale := deskRequest(next, "preference")
	stale.Minutes = 60
	if err := memory.Append(f.id, MemoryEntry{Type: MemoryTypeFeedback, Provenance: "other", Text: "Keep this", Date: "2025-01-03"}); err != nil {
		t.Fatal(err)
	}
	if body := sendDesk(t, f, stale, 409); !strings.Contains(body["message"].(string), "nothing was saved") {
		t.Fatal(body)
	}
	// Saving what is already saved writes neither Memory nor history.
	before, _ := memory.ReadRaw(f.id)
	q = deskRequest(desktopRead(t, f, 200), "preference")
	q.Minutes = 24 * 60
	sendDesk(t, f, q, 200)
	if after, _ := memory.ReadRaw(f.id); after != before || !strings.Contains(after, "Keep this") {
		t.Fatal(after)
	}
	q.Minutes = 30
	sendDesk(t, f, q, 200)
	if v = desktopRead(t, f, 200); v.Suggestions != 1 || !v.Preference.Saved || len(v.History) != 2 {
		t.Fatal(v)
	}
}

func desktopAge(t *testing.T, root, name string, age time.Duration) {
	t.Helper()
	at := time.Now().Add(-age)
	if err := os.Chtimes(filepath.Join(root, name), at, at); err != nil {
		t.Fatal(err)
	}
}

func desktopMemoryPath(t *testing.T, f *linkedOpenFixture) string {
	t.Helper()
	folder, err := f.h.folderResolver.GetFolderPath(f.id)
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(folder, MemoryFileName)
}

// The scope is private to the board, so take it from a line Ori saved itself.
func savedDeskMemory(t *testing.T, f *linkedOpenFixture, minutes int) string {
	t.Helper()
	q := deskRequest(desktopRead(t, f, 200), "preference")
	q.Minutes = minutes
	sendDesk(t, f, q, 200)
	raw, err := NewMemoryStore(f.h.folderResolver).ReadRaw(f.id)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestDesktopWaitKeepsLinesSavedBeforeShorterWaits(t *testing.T) {
	f := desktopFixture(t)
	raw := savedDeskMemory(t, f, 60)
	for _, wait := range []string{"7 days", "30 days"} {
		old := strings.Replace(raw, desktopPreferenceText(60), "Suggest Desktop screenshots for review after "+wait+" without changes. Never move them automatically.", 1)
		if old == raw {
			t.Fatal(raw)
		}
		desktopWriteMemory(t, f, old)
		if v := desktopRead(t, f, 200); !v.Preference.Saved || v.Preference.Wait != wait {
			t.Fatal(v.Preference)
		}
		if got := f.h.DesktopWait(t.Context(), f.id, "project"); got != wait {
			t.Fatal(got)
		}
		if after, _ := NewMemoryStore(f.h.folderResolver).ReadRaw(f.id); after != old {
			t.Fatal("reading rewrote Memory")
		}
	}
}

func desktopWriteMemory(t *testing.T, f *linkedOpenFixture, raw string) {
	t.Helper()
	if err := os.WriteFile(desktopMemoryPath(t, f), []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestDesktopWaitIsNeverGuessedAndASavePutsItRight(t *testing.T) {
	f := desktopFixture(t)
	const name = "Screenshot 2025-03-04 at 14.15.16.png"
	desktopFile(t, f.root, name, "image")
	desktopAge(t, f.root, name, 90*24*time.Hour)
	raw := savedDeskMemory(t, f, 60)
	line := raw[strings.LastIndex(strings.TrimRight(raw, "\n"), "\n")+1:]
	for label, damaged := range map[string]string{
		"edited": strings.Replace(raw, "after 1 hour", "after 2 hours", 1),
		"twice":  strings.TrimRight(raw, "\n") + "\n" + line,
	} {
		t.Run(label, func(t *testing.T) {
			desktopWriteMemory(t, f, "Mine, by hand.\n"+damaged)
			v := desktopRead(t, f, 200)
			if !v.Preference.Unavailable || v.Preference.Unreadable || v.Preference.Wait != "" || v.Suggestions != 0 {
				t.Fatal(v.Preference, v.Suggestions)
			}
			if f.h.DesktopWait(t.Context(), f.id, "project") != "" {
				t.Fatal("guessed a wait")
			}
			if got := f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root)(name); got.Title != "" {
				t.Fatal(got)
			}
			fixed := savedDeskMemory(t, f, 60)
			if strings.Count(fixed, "desktop-review:") != 1 || !strings.HasPrefix(fixed, "Mine, by hand.\n") {
				t.Fatal(fixed)
			}
			if v = desktopRead(t, f, 200); v.Preference.Wait != "1 hour" || v.Suggestions != 1 {
				t.Fatal(v.Preference)
			}
		})
	}
	// Memory that cannot be read has nothing to put right.
	path := desktopMemoryPath(t, f)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(t.TempDir(), "elsewhere"), path); err != nil {
		t.Fatal(err)
	}
	v := desktopRead(t, f, 200)
	if !v.Preference.Unreadable || v.Suggestions != 0 {
		t.Fatal(v.Preference)
	}
	q := deskRequest(v, "preference")
	q.Minutes = 30
	sendDesk(t, f, q, 409)
}

func TestAwayDesktopStatesTheSavedWaitInItsOwnUnit(t *testing.T) {
	f := desktopFixture(t)
	const name = "Screenshot 2025-03-04 at 14.15.16.png"
	desktopFile(t, f.root, name, "image")
	advice := func(age time.Duration) string {
		desktopAge(t, f.root, name, age)
		return f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root)(name).Reason
	}
	if got := advice(40 * time.Minute); !strings.Contains(got, "more than 30 minutes") {
		t.Fatal(got)
	}
	savedDeskMemory(t, f, 24*60)
	if got := advice(40 * time.Minute); got != "" {
		t.Fatal(got)
	}
	if got := advice(25 * time.Hour); !strings.Contains(got, "more than 1 day") || strings.Contains(got, "days") {
		t.Fatal(got)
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

package workspace

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const day = 24 * time.Hour

func saveDeskStyle(t *testing.T, f *linkedOpenFixture, style string, minutes int) {
	t.Helper()
	q := deskRequest(desktopRead(t, f, 200), "preference")
	q.Style, q.Minutes = style, minutes
	sendDesk(t, f, q, 200)
}

func suggested(v desktopView) []string {
	names := []string{}
	for _, r := range v.Rows {
		if r.Suggest {
			names = append(names, r.Name)
		}
	}
	slices.Sort(names)
	if len(names) != v.Suggestions {
		names = append(names, "count differs from rows")
	}
	return names
}

func expectSuggested(t *testing.T, f *linkedOpenFixture, want ...string) desktopView {
	t.Helper()
	v := desktopRead(t, f, 200)
	slices.Sort(want)
	if got := suggested(v); !slices.Equal(got, want) {
		t.Fatalf("suggested %q, want %q", got, want)
	}
	return v
}

func desktopRowNamed(t *testing.T, v desktopView, name string) desktopRow {
	t.Helper()
	i := slices.IndexFunc(v.Rows, func(r desktopRow) bool { return r.Name == name })
	if i < 0 {
		t.Fatalf("no row %q", name)
	}
	return v.Rows[i]
}

const (
	deskShot   = "Screenshot 2025-03-04 at 14.15.16.png"
	deskFolder = "Old website"
	deskDoc    = "Budget.xlsx"
)

// The acceptance Desktop, plus an empty folder made just now.
func styledDesktop(t *testing.T) *linkedOpenFixture {
	t.Helper()
	f := desktopFixture(t)
	desktopFile(t, f.root, deskShot, "image")
	desktopAge(t, f.root, deskShot, 40*time.Minute)
	folder := desktopFolderAt(t, f.root, deskFolder)
	desktopFile(t, folder, "index.html", "page")
	desktopAge(t, folder, "index.html", 21*day)
	desktopAge(t, f.root, deskFolder, 21*day)
	desktopFile(t, f.root, deskDoc, "yesterday")
	desktopAge(t, f.root, deskDoc, day)
	for _, name := range []string{"Ticket.pdf", "Session.wav"} {
		desktopFile(t, f.root, name, name)
		desktopAge(t, f.root, name, 60*day)
	}
	v := desktopRead(t, f, 200)
	keep := deskRequest(v, "keep", "Ticket.pdf")
	keep.Revision = ""
	sendDesk(t, f, keep, 200)
	group := deskRequest(desktopRead(t, f, 200), "group", "Session.wav")
	group.Title = "Recording"
	sendDesk(t, f, group, 200)
	return f
}

func TestDesktopStyleDecidesWhatElseGetsASuggestion(t *testing.T) {
	requireMacMove(t)
	f := styledDesktop(t)
	v := expectSuggested(t, f, deskShot, deskFolder)
	if v.Preference.Style != "now" || v.Preference.StyleSaved {
		t.Fatal(v.Preference)
	}
	if r := desktopRowNamed(t, v, deskShot); r.Group != "Screenshots" || !strings.Contains(r.Reason, "more than 30 minutes ago") {
		t.Fatal(r)
	}
	if r := desktopRowNamed(t, v, deskFolder); r.Group != "Untouched for two weeks" ||
		r.Reason != "Nothing at its top level changed since "+time.Now().Add(-21*day).Format("2 Jan 2006") {
		t.Fatal(r.Group, r.Reason)
	}
	saveDeskStyle(t, f, "pile", 30)
	expectSuggested(t, f, deskShot)
	saveDeskStyle(t, f, "", 24*60)
	expectSuggested(t, f)
	// A screenshot younger than the wait stays, even here.
	saveDeskStyle(t, f, "empty", 0)
	v = expectSuggested(t, f, deskFolder, deskDoc)
	if r := desktopRowNamed(t, v, deskDoc); r.Group != "Everything else" || !strings.Contains(r.Reason, "keep your Desktop empty") {
		t.Fatal(r)
	}
	// An empty folder is suggested in every style, whatever its age.
	desktopFolderAt(t, f.root, "New Folder")
	expectSuggested(t, f, deskFolder, deskDoc, "New Folder")
	for _, style := range []string{"now", "pile"} {
		saveDeskStyle(t, f, style, 0)
		v = desktopRead(t, f, 200)
		if r := desktopRowNamed(t, v, "New Folder"); !r.Suggest || r.Group != "Empty folders" {
			t.Fatal(style, r)
		}
	}
	raw, err := NewMemoryStore(f.h.folderResolver).ReadRaw(f.id)
	if err != nil || strings.Count(raw, "desktop-review:") != 1 || strings.Count(raw, "desktop-style:") != 1 {
		t.Fatal(raw, err)
	}
}

func TestDesktopStyleOnAnEmptyOrFullyKeptDesktop(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	for _, style := range []string{"now", "empty", "pile"} {
		saveDeskStyle(t, f, style, 0)
		if v := expectSuggested(t, f); v.Status != "Clear" {
			t.Fatal(style, v.Status)
		}
	}
	saveDeskStyle(t, f, "empty", 0)
	desktopFile(t, f.root, "a.pdf", "a")
	desktopFile(t, f.root, "b.wav", "b")
	keep := deskRequest(desktopRead(t, f, 200), "keep", "a.pdf")
	keep.Revision = ""
	sendDesk(t, f, keep, 200)
	group := deskRequest(desktopRead(t, f, 200), "group", "b.wav")
	group.Title = "Set"
	sendDesk(t, f, group, 200)
	if v := expectSuggested(t, f); v.Status != "In use" {
		t.Fatal(v.Status)
	}
}

func TestDesktopFolderDateFollowsItsTopLevel(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	folder := desktopFolderAt(t, f.root, "Site")
	desktopFile(t, folder, "index.html", "page")
	settle := func(entry time.Duration) {
		desktopAge(t, folder, "index.html", entry)
		desktopAge(t, f.root, "Site", 21*day)
	}
	settle(21 * day)
	expectSuggested(t, f, "Site")
	// An edit does not move the folder's own date.
	settle(day)
	expectSuggested(t, f)
	settle(21 * day)
	// Neither does an addition once the folder's date is set back; a file
	// added with an old date moves only the folder's.
	desktopFile(t, folder, "new.html", "added")
	desktopAge(t, folder, "new.html", 90*day)
	expectSuggested(t, f)
	desktopAge(t, f.root, "Site", 21*day)
	expectSuggested(t, f, "Site")
	// Looking at a folder in Finder is not work.
	desktopFile(t, folder, ".DS_Store", "view")
	desktopAge(t, f.root, "Site", 21*day)
	expectSuggested(t, f, "Site")
}

func TestDesktopStyleNeverSuggestsAFolderAWorkspaceUsesOrOneNotFullyRead(t *testing.T) {
	f := desktopFixture(t)
	saveDeskStyle(t, f, "empty", 0)
	f.link(t, "song", "Song", desktopFolderAt(t, f.root, "Song"))
	locked := desktopFolderAt(t, f.root, "Locked")
	desktopFile(t, locked, "a", "a")
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0700) })
	if v := expectSuggested(t, f); v.Status != "Check incomplete" {
		t.Fatal(v.Status)
	}
}

func TestDesktopStyleChangeEndsAnOpenReviewAndOldNameRulesDecideNothing(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	for _, name := range []string{"Export-poster.pdf", "clip.mov"} {
		desktopFile(t, f.root, name, name)
	}
	// Neither a document extension nor an "Export" name adds one.
	v := expectSuggested(t, f)
	fresh := deskRequest(v, "trash", "Export-poster.pdf")
	fresh.Revision = ""
	sendDesk(t, f, fresh, 409)
	// Nor does an unknown extension hold one back.
	saveDeskStyle(t, f, "empty", 0)
	v = expectSuggested(t, f, "Export-poster.pdf", "clip.mov")
	open := deskRequest(v, "trash", "clip.mov")
	open.Revision = ""
	open.Approval = sendDesk(t, f, open, 200)["approval"].(string)
	saveDeskStyle(t, f, "pile", 0)
	sendDesk(t, f, open, 409)
	desktopExpect(t, f.root, "clip.mov", "clip.mov")
}

func TestDesktopChoicesAreVerifiedApartAndSavedTogether(t *testing.T) {
	requireMacMove(t)
	f := styledDesktop(t)
	saveDeskStyle(t, f, "empty", 60)
	memory := NewMemoryStore(f.h.folderResolver)
	good, err := memory.ReadRaw(f.id)
	if err != nil {
		t.Fatal(err)
	}
	desktopFolderAt(t, f.root, "New Folder")
	desktopAge(t, f.root, deskShot, 2*time.Hour)
	expectSuggested(t, f, deskShot, deskFolder, deskDoc, "New Folder")

	desktopWriteMemory(t, f, strings.Replace(good, "Keep the Desktop empty", "Keep the Desktop tidy", 1))
	v := expectSuggested(t, f, deskShot, "New Folder")
	if !v.Preference.StyleUnavailable || v.Preference.Unavailable || v.Preference.Wait != "1 hour" {
		t.Fatal(v.Preference)
	}
	// Changing only the wait leaves the damaged style line exactly as it is.
	saveDeskStyle(t, f, "", 24*60)
	if raw, _ := memory.ReadRaw(f.id); !strings.Contains(raw, "Keep the Desktop tidy") || !strings.Contains(raw, "after 1 day") {
		t.Fatal(raw)
	}

	desktopWriteMemory(t, f, strings.Replace(good, "after 1 hour", "after 2 hours", 1))
	v = expectSuggested(t, f, deskFolder, deskDoc, "New Folder")
	if v.Preference.StyleUnavailable || !v.Preference.Unavailable || v.Preference.Style != "empty" {
		t.Fatal(v.Preference)
	}
	saveDeskStyle(t, f, "pile", 30)
	v = expectSuggested(t, f, deskShot, "New Folder")
	if v.Preference.Style != "pile" || v.Preference.Minutes != 30 || !v.Preference.Saved || !v.Preference.StyleSaved {
		t.Fatal(v.Preference)
	}
	if !strings.Contains(v.History[0].Text, "keeping your pile · done with a screenshot after 30 minutes") {
		t.Fatal(v.History[0])
	}

	// One refused half refuses the whole.
	before, _ := memory.ReadRaw(f.id)
	q := deskRequest(v, "preference")
	for _, bad := range []struct {
		style   string
		minutes int
	}{{"tidy", 60}, {"now", 45}, {"", 0}} {
		q.Style, q.Minutes = bad.style, bad.minutes
		sendDesk(t, f, q, 400)
	}
	q.Style, q.Minutes = "now", 60
	desktopWriteMemory(t, f, before+"\nA line of mine.\n")
	sendDesk(t, f, q, 409)
	if raw, _ := memory.ReadRaw(f.id); raw != before+"\nA line of mine.\n" {
		t.Fatal(raw)
	}
	// A failed write leaves both choices as they were.
	folder := filepath.Dir(desktopMemoryPath(t, f))
	q = deskRequest(desktopRead(t, f, 200), "preference")
	q.Style, q.Minutes = "now", 60
	if err := os.Chmod(folder, 0500); err != nil { // #nosec G302 -- a folder needs the search bit
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(folder, 0700) }) // #nosec G302 -- test folder
	sendDesk(t, f, q, 409)
	if v = desktopRead(t, f, 200); v.Preference.Style != "pile" || v.Preference.Minutes != 30 {
		t.Fatal(v.Preference)
	}
}

// The Memory station marks what it saves as the person's own words. An edited
// choice must still be seen as edited, and a save must put it right.
func TestDesktopChoicesEditedInTheMemoryStationAreNotForgotten(t *testing.T) {
	requireMacMove(t)
	f := styledDesktop(t)
	saveDeskStyle(t, f, "pile", 30*24*60)
	memory := NewMemoryStore(f.h.folderResolver)
	for i, text := range []string{"My own words.", "More of them."} {
		if err := memory.EditAt(f.id, i, MemoryEntry{Type: MemoryTypeDecision, Date: "2026-12-26", Provenance: "user", Text: text}); err != nil {
			t.Fatal(err)
		}
	}
	v := expectSuggested(t, f)
	if !v.Preference.Unavailable || !v.Preference.StyleUnavailable {
		t.Fatal(v.Preference)
	}
	saveDeskStyle(t, f, "pile", 30)
	expectSuggested(t, f, deskShot)
	if raw, err := memory.ReadRaw(f.id); err != nil || strings.Contains(raw, "own words") || strings.Contains(raw, "More of them") {
		t.Fatal(raw, err)
	}
}

// Only the screenshot surfaces outside the workbench follow the wait. None of
// them gains a style.
func TestDesktopStyleStaysInTheWorkbench(t *testing.T) {
	requireMacMove(t)
	f := styledDesktop(t)
	revision := desktopRead(t, f, 200).ScreenshotRevision
	saveDeskStyle(t, f, "empty", 30)
	v := desktopRead(t, f, 200)
	if v.ScreenshotRevision != revision {
		t.Fatal("a style ended HQ's screenshot review")
	}
	if shots := desktopRecommendation(v, "shots"); len(shots.Rows) != 1 || shots.Rows[0].Name != deskShot || shots.Preference.Wait != "30 minutes" {
		t.Fatal(shots.Rows)
	}
	if got := f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root)(deskDoc); !got.CanGroup || got.Title != "" {
		t.Fatal(got)
	}
}

package workspace

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

// trackedFolder is a pretend Downloads with a clock, for the tracker alone.
type trackedFolder struct {
	t     *testing.T
	track *arrivalTracker
	at    time.Time
	files map[string]DirectoryEntry
	parts []string
	left  map[string]bool
	once  bool
	asks  func(DirectoryEntry) bool
}

func newTrackedFolder(t *testing.T) *trackedFolder {
	return &trackedFolder{t: t, track: newArrivalTracker(), at: time.Unix(1_000_000, 0), files: map[string]DirectoryEntry{},
		left: map[string]bool{}, asks: func(DirectoryEntry) bool { return true }}
}

// put writes a file: the same identity grows, a new one replaces.
func (f *trackedFolder) put(name, id string, size int64) {
	at := f.at.UnixNano()
	f.files[name] = DirectoryEntry{Name: name, RelativePath: name, Kind: "file", Size: size, downloadID: id,
		Version: SourceVersion{Identity: id, Bytes: size, Modified: at, Changed: at, Links: 1}}
}

func (f *trackedFolder) list() {
	listing := downloadsListing{partials: f.parts}
	for _, file := range f.files {
		listing.files = append(listing.files, file)
	}
	asOf := func(DirectoryEntry) time.Time { return f.at }
	if f.once {
		asOf = settledAt(f.at)
	}
	f.track.list(listing, f.at, func(id string) bool { return f.left[id] }, asOf)
}

func (f *trackedFolder) settle() {
	f.track.settle(f.at, downloadSettle, f.once, func(file arrivedFile) (DirectoryEntry, bool) {
		now, ok := f.files[file.Name]
		return now, ok && now.downloadID == file.downloadID
	}, f.asks)
}

func (f *trackedFolder) pass(d time.Duration) { f.at = f.at.Add(d) }

func (f *trackedFolder) expect(when string, want ...string) {
	f.t.Helper()
	var got []string
	for _, file := range f.track.open {
		got = append(got, file.Name)
	}
	if !slices.Equal(got, want) {
		f.t.Fatalf("%s: notice names %v, want %v", when, got, want)
	}
}

func TestArrivalsAnnounceOnlyFilesThatFinishWhileWatching(t *testing.T) {
	f := newTrackedFolder(t)
	f.put("Old.pdf", "1:1:1", 10)
	f.put("Report.pdf", "1:2:2", 0) // Firefox holds the name, then replaces it
	f.parts = []string{"Report.x1Yz.pdf.part", "Song.wav.crdownload"}
	f.list()
	if _, waiting := f.track.due(downloadSettle); waiting {
		t.Fatal("the backlog is waiting to be announced")
	}
	// Two downloads in flight when watching began finish now.
	f.pass(time.Minute)
	f.put("Report.pdf", "1:3:3", 900)
	f.put("Song.wav", "1:4:4", 900)
	f.parts = nil
	f.list()
	f.put("Growing.zip", "1:5:5", 1)
	f.list()
	f.settle()
	f.expect("at once")
	for range 5 {
		f.pass(10 * time.Second)
		f.put("Growing.zip", "1:5:5", f.files["Growing.zip"].Size+1)
		f.settle()
	}
	f.expect("while one still grows", "Report.pdf", "Song.wav")
	f.pass(29 * time.Second)
	f.settle()
	f.expect("just under 30 seconds after its last change", "Report.pdf", "Song.wav")
	f.pass(time.Second)
	f.settle()
	f.expect("once it stopped", "Report.pdf", "Song.wav", "Growing.zip")
}

func TestArrivalsLeaveWithTheirFileAndNeverRepeat(t *testing.T) {
	f := newTrackedFolder(t)
	f.list()
	for i, name := range []string{"A.pdf", "B.pdf", "Gone.pdf"} {
		f.put(name, fmt.Sprintf("1:%d:%d", i+1, i+1), 5)
	}
	f.list()
	f.pass(5 * time.Second)
	delete(f.files, "Gone.pdf") // moved away before it was ready
	f.pass(25 * time.Second)
	f.settle()
	f.expect("after 30 seconds", "A.pdf", "B.pdf")
	renamed := f.files["A.pdf"]
	delete(f.files, "A.pdf")
	renamed.Name, renamed.RelativePath = "A renamed.pdf", "A renamed.pdf"
	f.files["A renamed.pdf"] = renamed
	b := f.files["B.pdf"]
	delete(f.files, "B.pdf")
	f.list()
	f.expect("a rename stays and a move leaves", "A renamed.pdf")
	f.files["B.pdf"] = b // the person, or Ori's Undo, put the same file back
	f.list()
	f.pass(time.Minute)
	f.settle()
	f.expect("the same file returning", "A renamed.pdf")
	delete(f.files, "A renamed.pdf")
	f.list()
	f.expect("the last file moved away")
}

func TestArrivalsIgnoreADocumentSavedInPlace(t *testing.T) {
	f := newTrackedFolder(t)
	f.put("Draft.docx", "1:1:700", 5)
	f.list()
	// An app saves to a new file that keeps the creation date (the last part).
	f.put("Draft.docx", "1:9:700", 6)
	f.put("New.docx", "1:10:800", 6)
	f.list()
	f.pass(downloadSettle)
	f.settle()
	f.expect("after a save and one arrival", "New.docx")
	f.put("New.docx", "1:11:800", 7)
	f.list()
	f.expect("saving the file in the notice", "New.docx")
	// Another download under a taken name is a file of its own.
	f.put("Draft.docx", "1:12:900", 8)
	f.list()
	f.pass(downloadSettle)
	f.settle()
	f.expect("a replacement", "New.docx", "Draft.docx")
}

func TestArrivalsSkipFilesLeftOrDecidedBefore(t *testing.T) {
	f := newTrackedFolder(t)
	f.list()
	f.left["1:1:1"] = true
	f.put("Left.pdf", "1:1:1", 5)
	f.put("Kept.pdf", "1:2:2", 5)
	f.asks = func(file DirectoryEntry) bool { return file.downloadID != "1:2:2" }
	f.list()
	f.pass(downloadSettle)
	f.settle()
	f.expect("nothing the Inbox would not ask about")
}

func TestArrivalsThatFinishTogetherAreOneAnnouncement(t *testing.T) {
	f := newTrackedFolder(t)
	f.list()
	f.put("First.pdf", "1:1:1", 5)
	f.list()
	f.pass(2 * time.Second)
	f.put("Second.pdf", "1:2:2", 5)
	f.list()
	f.pass(10 * time.Second)
	f.put("Later.pdf", "1:3:3", 5)
	f.list()
	due, ok := f.track.due(downloadSettle)
	if !ok || !due.Equal(time.Unix(1_000_000, 0).Add(downloadSettle+2*time.Second)) {
		t.Fatalf("next look at %v", due)
	}
	f.at = due
	f.settle()
	f.expect("the burst", "First.pdf", "Second.pdf")
}

func TestACheckOnReturnWaitsForAFileThatStillChanges(t *testing.T) {
	f := newTrackedFolder(t)
	f.once = true
	f.list() // the first check is the backlog
	f.put("Finished.pdf", "1:1:1", 5)
	f.pass(time.Minute)
	f.put("Arriving.zip", "1:2:2", 5)
	f.put("Just done.pdf", "1:3:3", 5)
	f.list()
	f.settle()
	f.expect("what had settled before the return", "Finished.pdf")
	f.pass(downloadSettle)
	f.put("Arriving.zip", "1:2:2", 6)
	f.settle()
	f.expect("what stayed unchanged since", "Finished.pdf", "Just done.pdf")
	f.pass(time.Hour)
	f.settle()
	f.expect("no more looks before the next return", "Finished.pdf", "Just done.pdf")
	f.list()
	f.settle()
	f.expect("the next return", "Finished.pdf", "Just done.pdf", "Arriving.zip")
}

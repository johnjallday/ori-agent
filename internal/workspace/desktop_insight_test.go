package workspace

import (
	"testing"
	"time"
)

func TestDesktopObservationRequiresSharedRecentEvidence(t *testing.T) {
	now := time.Now()
	file := func(name string) DirectoryEntry { return DirectoryEntry{Name: name, Kind: "file", ModTime: now} }
	old := file("Studio Recording v0.wav")
	old.ModTime = now.Add(-8 * 24 * time.Hour)
	entries := []DirectoryEntry{file("Studio Recording v1.wav"), file("Studio Schedule.pdf"), old, file("Screenshot 2025-01-01 at 12.10.10.png")}
	for i := 0; i <= len(entries); i++ {
		if got := SuggestDesktop(entries[:i], now); got.Observation == "" || len(got.Members) != 0 {
			t.Fatal(got)
		}
	}
	entries = append(entries, file("Studio Recording v2.wav"), file("Studio Recording Notes.txt"))
	if got := SuggestDesktop(entries, now); got.Name != "Studio Recording" || len(got.Members) != 3 {
		t.Fatal(got)
	}
}

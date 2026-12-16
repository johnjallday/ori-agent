package workspace

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func learnedAt(day int) time.Time { return time.Date(2026, 12, day, 9, 0, 0, 0, time.UTC) }

// Examples are sent changed first, then newest first, each kind of file once
// per destination, only where the ask can write the destination, at most 40.
func TestFolderLearningPicksChangedFirstThenNewestOncePerKind(t *testing.T) {
	docs := &LinkedMoveInto{LinkID: "documents", Label: "Documents"}
	other := &LinkedMoveInto{LinkID: "other", Label: "Other"}
	l := learnedFolder{Examples: []folderExample{
		{Name: "Screenshot 2026-12-01 at 10.31.png", Type: ".png", Into: docs, Folder: "Screens", At: learnedAt(1)},
		{Name: "hotel-receipt.pdf", Type: ".pdf", Into: docs, Folder: "Travel/Receipts", Changed: true, At: learnedAt(2)},
		{Name: "Screenshot 2026-12-02 at 11.00.png", Type: ".png", Into: docs, Folder: "Screens", At: learnedAt(3)},
		{Name: "notes.txt", Type: ".txt", At: learnedAt(4)}, // kept in Downloads
		{Name: "plan.pdf", Type: ".pdf", Into: other, Folder: "Plans", At: learnedAt(5)},
		{Name: "hotel-receipt-april.pdf", Type: ".pdf", Into: docs, Folder: "Travel/Receipts", Changed: true, At: learnedAt(6)},
	}}
	label := func(e folderExample) (string, bool) {
		if e.Into == nil {
			return "", true
		}
		return e.Folder, e.Into.LinkID == "documents"
	}
	got := l.sendable(label)
	var names []string
	for _, p := range got {
		names = append(names, p.example.Name)
	}
	want := []string{"hotel-receipt-april.pdf", "hotel-receipt.pdf", "notes.txt", "Screenshot 2026-12-02 at 11.00.png"}
	if !slices.Equal(names, want) {
		t.Fatalf("picked %q, want %q", names, want)
	}
	if got[0].example != (FolderSuggestionExample{Name: "hotel-receipt-april.pdf", Type: ".pdf", Folder: "Travel/Receipts", Changed: true}) || got[2].example.Folder != "" {
		t.Fatalf("examples %+v", got)
	}
	l.Off = true
	if l.sendable(label) != nil {
		t.Fatal("sent examples while learning is off")
	}
	l.Off = false
	for i := range 60 {
		l.Examples = append(l.Examples, folderExample{Name: fmt.Sprintf("file-%c%c%c.txt", 'a'+i%26, 'a'+i/26, 'x'), Type: ".txt", At: learnedAt(7)})
	}
	if n := len(l.sendable(label)); n != maxSentExamples {
		t.Fatalf("sent %d examples, want at most %d", n, maxSentExamples)
	}
}

func TestFolderLearningTallyWindows(t *testing.T) {
	var l learnedFolder
	add := func(result string, n int) {
		for range n {
			l.learn("m", learnedAt(1), &learnedMove{outcomes: []string{result}})
		}
	}
	add(outcomeKept, 4)
	if l.tally() != (learnedTally{}) {
		t.Fatal("a tally under 5 outcomes")
	}
	add(outcomeChanged, 1)
	if got := l.tally(); got.Line != "Last 5 suggestions: 4 kept, 1 changed, 0 left in place." || got.Before != "" {
		t.Fatalf("%+v", got)
	}
	add(outcomeLeft, 25) // 30 in all
	add(outcomeKept, 29) // 59
	if got := l.tally(); got.Line != "Last 30 suggestions: 29 kept, 0 changed, 1 left in place." || got.Before != "" {
		t.Fatalf("%+v", got)
	}
	add(outcomeKept, 1) // 60: the earlier 30 are 4 kept, 1 changed, 25 left
	if got := l.tally(); got.Line != "Last 30 suggestions: 30 kept, 0 changed, 0 left in place." || got.Before != "Before that: 4 of 30 kept." {
		t.Fatalf("%+v", got)
	}
	add(outcomeKept, 100)
	if len(l.Outcomes) != maxSuggestionOutcomes {
		t.Fatalf("kept %d outcomes", len(l.Outcomes))
	}
}

// Learning off records outcomes but no examples; a name that looks like a
// secret is never stored; the oldest go first past 200.
func TestFolderLearningRecordsOnlyWhatMayBeKept(t *testing.T) {
	var l learnedFolder
	l.learn("m1", learnedAt(1), &learnedMove{examples: []folderExample{{Name: "sk-abcdefghijklmnop.txt", Type: ".txt"}, {Name: "bad\x00name.txt"}, {Name: "plan.pdf", Type: ".pdf"}}, outcomes: []string{outcomeKept}})
	if len(l.Examples) != 1 || l.Examples[0].Name != "plan.pdf" || l.Examples[0].Move != "m1" || l.Examples[0].ID == "" {
		t.Fatalf("examples %+v", l.Examples)
	}
	l.Off = true
	l.learn("m2", learnedAt(2), &learnedMove{examples: []folderExample{{Name: "other.pdf"}}, outcomes: []string{outcomeChanged}})
	if len(l.Examples) != 1 || len(l.Outcomes) != 2 {
		t.Fatalf("off: %+v", l)
	}
	l.Off = false
	for i := range maxStoredExamples + 5 {
		l.learn("m3", learnedAt(3), &learnedMove{examples: []folderExample{{Name: fmt.Sprintf("doc-%d.pdf", i)}}})
	}
	if len(l.Examples) != maxStoredExamples || l.Examples[0].Name != "doc-5.pdf" {
		t.Fatalf("kept %d, oldest %q", len(l.Examples), l.Examples[0].Name)
	}
	l.unlearn("m3")
	if len(l.Examples) != 0 || len(l.Outcomes) != 2 {
		t.Fatalf("unlearn: %+v", l)
	}
}

// With nothing learned the input is byte for byte what it was; over the limit,
// the oldest examples go and every file, folder and rule stays.
func TestFolderLearningInputFitsTheLimit(t *testing.T) {
	input := FolderSuggestionInput{Files: []FolderSuggestionFile{{"a.pdf", ".pdf"}}, Folders: []string{"Albums"}}
	before, _ := json.Marshal(input)
	after, _ := json.Marshal(withLearned(input, nil, nil))
	if string(before) != string(after) {
		t.Fatalf("changed an ask with nothing learned:\n%s\n%s", before, after)
	}
	for i := range 190 {
		input.Files = append(input.Files, FolderSuggestionFile{Name: fmt.Sprintf("%s-%03d.pdf", strings.Repeat("long name ", 30), i), Type: ".pdf"})
	}
	var picks []learnedPick
	for i := range 40 {
		picks = append(picks, learnedPick{FolderSuggestionExample{Name: fmt.Sprintf("%s-%02d.pdf", strings.Repeat("earlier ", 30), i), Type: ".pdf", Folder: "Albums"}, learnedAt(1).Add(time.Duration(i) * time.Hour), ""})
	}
	rules := []string{"Never use the Albums folder for invoices."}
	got := withLearned(input, rules, picks)
	data, _ := json.Marshal(got)
	if len(data) > FolderSuggestionInputMax || len(got.Files) != len(input.Files) || !slices.Equal(got.Rules, rules) || len(got.Examples) == 0 || len(got.Examples) == len(picks) {
		t.Fatalf("%d bytes, %d files, %d examples", len(data), len(got.Files), len(got.Examples))
	}
	if last := got.Examples[len(got.Examples)-1]; last != picks[len(picks)-1].example || got.Examples[0] == picks[0].example {
		t.Fatalf("dropped the newest instead of the oldest: first %q", got.Examples[0].Name)
	}
}

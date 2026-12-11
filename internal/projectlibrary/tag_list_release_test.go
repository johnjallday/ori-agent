package projectlibrary

import (
	"reflect"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// A later release appends starter words (tags-by-kind R34): they appear in
// each Base's list unless the owner removed that word earlier or already has
// it under another kind, and no Base loses a word because of a release.
func TestTagList_ALaterReleasesAppendedWordsKeepTheOwnersChoices(t *testing.T) {
	list := &TagList{Revision: 4,
		Words:   []TagListWord{{Value: "drill", Kind: "type"}, {Value: "for-sam", Kind: "mood"}},
		Removed: []string{"trap"}}
	later := musicKinds()
	(*later)[0].Words = append((*later)[0].Words, "drill", "trap", "afrobeats")
	*later = append(*later, projecttemplates.ProjectCardTagKind{ID: "era", Label: "Era", Words: []string{"90s"}})
	uses := []TagUse{{Value: "lofi", Count: 2}}
	got := listRows(drawTagList(list, later, uses))
	want := []string{
		// drill stays under Type, where the owner put it; trap stays removed;
		// afrobeats arrives.
		"genre: hiphop r&b pop rock electronic house ambient jazz afrobeats",
		"type: beat song instrumental remix cover sketch drill",
		"mood: dark melodic upbeat chill heavy for-sam",
		"era: 90s",
		"other: lofi",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("rows = %q, want %q", got, want)
	}
	// Every word once, and the release before it lost nothing the owner had.
	before := listRows(drawTagList(list, musicKinds(), uses))
	for _, word := range []string{"drill", "for-sam", "lofi"} {
		seen := 0
		for _, row := range append(got, before...) {
			for _, value := range splitRow(row) {
				if value == word {
					seen++
				}
			}
		}
		if seen != 2 {
			t.Fatalf("%q appears %d times across the two releases' lists, want once in each", word, seen)
		}
	}
}

func splitRow(row string) []string {
	var values []string
	current := ""
	started := false
	for _, r := range row {
		switch {
		case !started && r == ':':
			started = true
		case started && r == ' ':
			if current != "" {
				values = append(values, current)
			}
			current = ""
		case started:
			current += string(r)
		}
	}
	if current != "" {
		values = append(values, current)
	}
	return values
}

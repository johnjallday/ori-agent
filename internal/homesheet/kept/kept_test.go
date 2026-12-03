package kept

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func TestSavedNeedsTheKnownIDAndItsType(t *testing.T) {
	for _, c := range []homesheet.Column{
		{ID: Tempo, Type: homesheet.TypeNumber}, {ID: Varies, Type: homesheet.TypeFlag},
		{ID: Length, Type: homesheet.TypeNumber}, {ID: Tracks, Type: homesheet.TypeInteger},
		{ID: Names, Type: homesheet.TypeTextList}, {ID: Markers, Type: homesheet.TypeTimedTextList},
	} {
		if !Saved(c) {
			t.Errorf("Saved(%+v) = false", c)
		}
	}
	for _, c := range []homesheet.Column{
		{ID: Tempo, Type: homesheet.TypeTextList}, {ID: Tracks, Type: homesheet.TypeNumber},
		{ID: "key", Type: homesheet.TypeNumber}, {},
	} {
		if Saved(c) {
			t.Errorf("Saved(%+v) = true", c)
		}
	}
}

func TestShelfKindIsOnlyTheShelfsOwnColumns(t *testing.T) {
	details := homesheet.GroupDetails
	for c, want := range map[homesheet.Column]string{
		{ID: Tempo, Type: homesheet.TypeNumber, ConsentGroup: details}:   KindTempo,
		{ID: Length, Type: homesheet.TypeNumber, ConsentGroup: details}:  KindLength,
		{ID: Tracks, Type: homesheet.TypeInteger, ConsentGroup: details}: KindTracks,
		// Written inside Tempo, never a column of its own.
		{ID: Varies, Type: homesheet.TypeFlag, ConsentGroup: details}: "",
		// Never shown in a row.
		{ID: Names, Type: homesheet.TypeTextList, ConsentGroup: homesheet.GroupNames}:        "",
		{ID: Markers, Type: homesheet.TypeTimedTextList, ConsentGroup: homesheet.GroupNames}: "",
		// A kept column declared in the other group, or with another type.
		{ID: Tempo, Type: homesheet.TypeNumber, ConsentGroup: homesheet.GroupNames}: "",
		{ID: Tracks, Type: homesheet.TypeNumber, ConsentGroup: details}:             "",
		// One the library keeps nothing for.
		{ID: "key_number", Type: homesheet.TypeNumber, ConsentGroup: details}: "",
	} {
		if got := ShelfKind(c); got != want {
			t.Errorf("ShelfKind(%+v) = %q, want %q", c, got, want)
		}
	}
}

// The shelf's kinds are the ones a Home's project card words already name.
func TestShelfKindsAreTheProjectCardFactKinds(t *testing.T) {
	if KindTempo != projecttemplates.ProjectCardFactTempo || KindLength != projecttemplates.ProjectCardFactLength ||
		KindTracks != projecttemplates.ProjectCardFactTrackCount {
		t.Fatal("the shelf's fact kinds drifted from the project card's")
	}
}

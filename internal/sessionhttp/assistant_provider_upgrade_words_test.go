package sessionhttp

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
)

// home-songs-style: a field appended to the card is one review line in the
// package's own label and noun; tags are added, other kinds filled in.
func TestProviderUpgradeProjectCardFieldAdditionLine(t *testing.T) {
	tags := homeupgrade.PlanProjectCardField{ID: "tags", Label: "Tags", Kind: "tags"}
	if got := providerUpgradeProjectCardFieldAddition(tags, "Song"); got != "Adds the field “Tags” to each song. Nothing is set until you add some." {
		t.Fatalf("tags line = %q", got)
	}
	lyrics := homeupgrade.PlanProjectCardField{ID: "lyrics", Label: "Lyrics", Kind: "list"}
	if got := providerUpgradeProjectCardFieldAddition(lyrics, " "); got != "Adds the field “Lyrics” to each project. It stays empty until you fill it in." {
		t.Fatalf("list line = %q", got)
	}
}

// PRD #792 FR10: the upgrade review names an added words section in the
// package's own plural, lower case, and promises nothing else.
func TestProviderUpgradeProjectCardAdditionLine(t *testing.T) {
	if got := providerUpgradeProjectCardAddition("Songs"); got != "Adds the package's words for the songs card and roster. Nothing else changes." {
		t.Fatalf("line = %q", got)
	}
	if got := providerUpgradeProjectCardAddition("  "); got != "Adds the package's words for the projects card and roster. Nothing else changes." {
		t.Fatalf("blank plural = %q", got)
	}
}

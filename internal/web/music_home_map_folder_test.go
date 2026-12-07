package web

import (
	"strings"
	"testing"
)

func TestMapFolderOfferMountBelongsOnlyToConvertedHome(t *testing.T) {
	renderer := NewTemplateRenderer()
	if err := renderer.LoadTemplates(); err != nil {
		t.Fatal(err)
	}
	for _, converted := range []bool{false, true} {
		data := GetDefaultData()
		data.Extra = map[string]any{"WorkspaceSlug": "demo", "WorkspaceID": "ws", "SongSetup": converted}
		html, err := renderer.RenderTemplate("workspace-detail", data)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(html, `id="musicHomeMapFolder" hidden`); got != converted {
			t.Fatalf("converted=%t: hidden Map folder offer mount present=%t", converted, got)
		}
		if got := strings.Contains(html, `data-song-setup-home="1"`); got != converted {
			t.Fatalf("converted=%t: song setup mark present=%t", converted, got)
		}
	}
}

// The Home has one song list, the Songs dialog. No page of its own lists the
// songs a second time, and nothing on the Home's page links to one.
func TestHomePageHasNoSecondSongList(t *testing.T) {
	renderer := NewTemplateRenderer()
	if err := renderer.LoadTemplates(); err != nil {
		t.Fatal(err)
	}
	if _, err := renderer.RenderTemplate("music-home-shelf", GetDefaultData()); err == nil {
		t.Fatal("the retired song shelf page still renders")
	}
	data := GetDefaultData()
	data.Extra = map[string]any{"WorkspaceSlug": "demo", "WorkspaceID": "ws", "SongSetup": true}
	html, err := renderer.RenderTemplate("workspace-detail", data)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(html), "song shelf") {
		t.Fatal("the Home page still names a song shelf")
	}
	if strings.Count(html, `id="projectLibraryRows"`) != 1 {
		t.Fatal("the Home page should hold the song list once, in the Songs dialog's template")
	}
}

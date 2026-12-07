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
		data.Extra = map[string]any{"WorkspaceSlug": "demo", "WorkspaceID": "ws", "SongShelf": converted}
		html, err := renderer.RenderTemplate("workspace-detail", data)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(html, `id="musicHomeMapFolder" hidden`); got != converted {
			t.Fatalf("converted=%t: hidden Map folder offer mount present=%t", converted, got)
		}
	}
}

func TestConvertedHomeLandingUsesOneCatalogAndKeepsExplicitMapAndSettings(t *testing.T) {
	renderer := NewTemplateRenderer()
	if err := renderer.LoadTemplates(); err != nil {
		t.Fatal(err)
	}
	data := GetDefaultData()
	data.Extra = map[string]any{"WorkspaceSlug": "original", "WorkspaceID": "ws", "ShelfLanding": true}
	for _, workspaces := range []bool{false, true} {
		data.Extra["ShelfWorkspaces"] = workspaces
		html, err := renderer.RenderTemplate("music-home-shelf", data)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Count(html, `id="projectLibraryRows"`) != 1 || strings.Contains(html, `id="projectLibraryDialog"`) || !strings.Contains(html, `href="?mode=map"`) || !strings.Contains(html, `href="/workspaces/original/assistant"`) {
			t.Fatal("shelf lost the catalog or a workspace destination")
		}
		active := `href="/workspaces/original" aria-current="page"`
		if workspaces {
			active = `href="?shelf=workspaces" aria-current="page"`
		}
		if !strings.Contains(html, active) {
			t.Fatalf("missing current destination %s", active)
		}
	}
}

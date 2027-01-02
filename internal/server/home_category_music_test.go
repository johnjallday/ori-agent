package server

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

func TestCategoryIdeasMusicRequiresIntent(t *testing.T) {
	s := new(Server)
	d := homecategories.Document{Created: []string{"Music"}, Review: homecategories.Review{Categories: []string{"Music", "Music Production"}}}
	if s.musicIdea("one", d, false) != nil {
		t.Fatal("inferred")
	}
	if v := s.musicIdea("one", d, true); v == nil || v.Confirmed || v.Category != "" {
		t.Fatal(v)
	}
	d.Created = append(d.Created, "Music Production")
	if v := s.musicIdea("one", d, false); v == nil || !v.Confirmed || v.Music != "unavailable" {
		t.Fatal(v)
	}
}

func TestCategoryIdeasMusicReadinessIsLocal(t *testing.T) {
	provider, _ := reviewedintegration.HomeProviderFor("music-project-management")
	p := musicHomeCarrierPlugin(t)
	p.Version, p.Source, p.Format = provider.MinimumVersion, provider.ReleaseEntry().FallbackSource(), provider.SourceFormat
	check := func(want string, entries ...plugin.InstalledPlugin) {
		t.Helper()
		if got := localMusicState(fixedPluginList{installed: entries}); got != want {
			t.Fatalf("want %s, got %s", want, got)
		}
	}
	check("install")
	check("ready", p)
	check("unavailable", p, p)
	p.Enabled = false
	check("enable", p)
	p.Version = "0.1.0"
	check("update", p)
	p.Source = "unknown"
	check("unavailable", p)
	if localMusicState(fixedPluginList{err: errors.New("offline")}) != "unavailable" {
		t.Fatal("assumed absent")
	}
}

package projectlibrary

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// plainSongTeamSong is one song folder of the plain-song-team demo: its
// format and its project entries (a folder for a Logic project).
type plainSongTeamSong struct {
	rel     string
	format  string
	entries []string
	folder  bool
	tags    []string
	key     string
	setUp   bool
	passed  bool
	// extra are files written beside the entries that the row does not list:
	// saved after the Base listed it.
	extra []string
}

// TestExportPlainSongTeamFixture exports the plain-song-team acceptance demo's
// Base for the real import API (scripts/plain-song-team-demo.sh): REAPER
// songs, Ableton sets, one Logic project in its own folder and one folder of
// Logic projects side by side, none on the map. The sandbox must already have
// the music candidate (and, for the both-teams journey, REAPER's plugin)
// installed; the Base is pinned to the installed music release.
func TestExportPlainSongTeamFixture(t *testing.T) {
	raw := os.Getenv("ORI_PLAIN_SONG_TEAM_SANDBOX")
	if raw == "" {
		t.Skip("disposable plain-song-team demo only")
	}
	owner, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sandbox, err := browserFixtureSandbox(raw, owner)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(sandbox, "plain-song-team-fixture")
	if err = os.Mkdir(root, 0o750); err != nil {
		t.Fatal(err)
	}
	plugins, err := plugin.NewStore(filepath.Join(sandbox, "plugins")).List()
	if err != nil {
		t.Fatal(err)
	}
	var music *plugin.InstalledPlugin
	for i := range plugins {
		if plugins[i].Name == "music-project-management" && plugins[i].Enabled {
			music = &plugins[i]
		}
	}
	if music == nil || music.WorkspaceSurfaces == nil || len(music.WorkspaceSurfaces.AssistantProgramHomes) != 1 {
		t.Fatal("stage the music candidate first")
	}
	decl := music.WorkspaceSurfaces.AssistantProgramHomes[0]
	scope := Scope{HomeID: "songs-home", OwnerUserID: "local", ProgramID: decl.ID, ProviderID: music.Name}
	pin := &workspace.AssistantProgramHomeOwner{PluginID: music.Name, PluginVersion: music.Version, ProgramID: decl.ID,
		HomeSchemaVersion: decl.SchemaVersion, HomeVersion: decl.Version, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(decl),
		PluginGeneration: music.EvidenceGeneration(), ComponentFingerprint: music.ComponentFingerprint}
	if !plugin.IndependentHomeProviderEvidenceAvailable(plugins, pin) {
		t.Fatal("provider receipt unavailable")
	}
	folders, err := workspace.NewFileStore(filepath.Join(root, "exports"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = folders.Close() }()
	now := time.Now().UTC().Truncate(time.Second)
	key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID, PluginID: music.Name, ProgramID: decl.ID}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production"})
	home.ID, home.OwnerUserID, home.Kind = scope.HomeID, "local", "group"
	home.SetAssistantProgramState(&workspace.AssistantProgramState{SchemaVersion: workspace.AssistantProgramStateSchemaVersion, Key: key, StateRevision: 1,
		PluginAvailable: true, Declaration: decl.AssistantProgram(), HomeProvider: pin, StageID: "helper", Level: 1, PrimaryName: decl.DefaultPrimaryName,
		ProjectCardWords: WordsSnapshot(music.Name, music.Version, decl.ProjectCard)})
	if err = folders.Save(home); err != nil {
		t.Fatal(err)
	}
	library := NewStore(folders)
	initializeLibrary(t, library, scope)
	doc, err := library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(root, "Song Library")
	identity := func(path string) string {
		t.Helper()
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		id, err := directoryIdentity(info)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	if err = os.MkdirAll(source, 0o750); err != nil {
		t.Fatal(err)
	}
	doc.Roots = []Root{{ID: "songs", Path: source, FileIdentity: identity(source), Revision: 1, ApprovedAt: now}}
	doc.Scans = []Scan{{ID: "listed", RootID: "songs", RootRevision: 1, RootDigest: strings.Repeat("0", 64),
		ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now, FinishedAt: &now}}
	songs := []plainSongTeamSong{
		{rel: "Night Drive", format: "reaper", entries: []string{"Night Drive.rpp"}},
		{rel: "Harbor Lights", format: "reaper", entries: []string{"Harbor Lights.rpp"}},
		{rel: "Glass Hours", format: "ableton", entries: []string{"Glass Hours.als"}},
		{rel: "Paper Moons", format: "ableton", entries: []string{"Paper Moons.als"}},
		{rel: "Low Tide", format: "logic", entries: []string{"Low Tide.logicx"}, folder: true},
		{rel: "Logic Sessions", format: "logic", entries: []string{"Second Wind.logicx", "Summer Rain.logicx", "Velvet Echoes.logicx"}, folder: true},
	}
	// The update journey's Base (journey 3): REAPER songs in an album folder,
	// one of them on the map, and songs with tags and a key, on the release
	// the sandbox installed (music 0.13.0) before it takes the candidate.
	if os.Getenv("ORI_PLAIN_SONG_TEAM_JOURNEY") == "update" {
		songs = []plainSongTeamSong{
			{rel: "Album One/Night Drive", format: "reaper", entries: []string{"Night Drive.rpp"}, tags: []string{"rock", "pop"}, key: "A minor", setUp: true},
			{rel: "Album One/Harbor Lights", format: "reaper", entries: []string{"Harbor Lights.rpp"}, tags: []string{"rock"}},
			{rel: "Glass Hours", format: "ableton", entries: []string{"Glass Hours.als"}, tags: []string{"electronic", "house"}, key: "F major"},
			{rel: "Paper Moons", format: "ableton", entries: []string{"Paper Moons.als"}},
		}
	}
	// The side-by-side journeys (side-by-side-songs acceptance demo): a Base as
	// PR 6a left it, whose one row for a folder of Logic projects carries tags,
	// a Key and a pass (journey 2); a tagged Logic song with a Key in its own
	// folder, not on the map, and one on the map (journey 3); REAPER and
	// Ableton songs (journey 4). Journey 1's new folder is made outside the
	// linked folder, for the owner to link.
	if os.Getenv("ORI_PLAIN_SONG_TEAM_JOURNEY") == "side-by-side" {
		songs = []plainSongTeamSong{
			{rel: "Harbor Lights", format: "logic", entries: []string{"Harbor Lights.logicx"}, folder: true, setUp: true},
			{rel: "Logic Sessions", format: "logic", entries: []string{"Second Wind.logicx", "Summer Rain.logicx", "Velvet Echoes.logicx"},
				folder: true, tags: []string{"synthwave", "night"}, key: "D minor", passed: true},
			{rel: "Low Tide", format: "logic", entries: []string{"Low Tide.logicx"}, folder: true, tags: []string{"ambient"}, key: "F major"},
			{rel: "Night Drive", format: "reaper", entries: []string{"Night Drive.rpp"}},
			{rel: "Glass Hours", format: "ableton", entries: []string{"Glass Hours.als", "Glass Hours v2.als"}},
		}
		fresh := filepath.Join(sandbox, "side-by-side-new", "New Sessions")
		for i := 1; i <= 7; i++ {
			project := filepath.Join(fresh, fmt.Sprintf("Song %d.logicx", i))
			if err = os.MkdirAll(filepath.Join(project, "Alternatives", "000"), 0o750); err != nil {
				t.Fatal(err)
			}
			saved := now.Add(-time.Duration(i) * time.Hour)
			if err = os.Chtimes(project, saved, saved); err != nil {
				t.Fatal(err)
			}
		}
		for path, body := range map[string]string{
			filepath.Join(fresh, "Song 1.logicx", "Alternatives", "000", "planted-secret-take.txt"): "never named\n",
			filepath.Join(fresh, "bounce.wav"): "a bounce beside the projects\n",
		} {
			if err = os.WriteFile(path, []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	// The FL Studio and Pro Tools journeys (fl-studio-pro-tools-songs
	// acceptance demo). The Base as an older Ori left it: a REAPER song, a Live
	// song whose own "Backup" its Scan folder and subfolders listed as a song
	// and the owner tagged (journey 4), a tagged Live song an FL Studio project
	// was saved beside since, and a folder named "Backup" of Live sets beside
	// the songs (both must hold). On disk only, for journey 3: a folder of loose
	// FL Studio projects with FL Studio's "Backup". Journey 1's new folder is
	// made outside the linked folder, for the owner to link: five Pro Tools
	// session folders with their backups and two FL Studio song folders.
	if os.Getenv("ORI_PLAIN_SONG_TEAM_JOURNEY") == "fl-pro-tools" {
		songs = []plainSongTeamSong{
			{rel: "Night Drive", format: "reaper", entries: []string{"Night Drive.rpp"}},
			{rel: "Glass Hours", format: "ableton", entries: []string{"Glass Hours.als"}},
			{rel: "Glass Hours/Backup", format: "ableton", entries: []string{"Glass Hours [2026-12-01 101010].als",
				"Glass Hours [2026-12-02 101010].als"}, tags: []string{"keeper"}},
			{rel: "Paper Moons", format: "ableton", entries: []string{"Paper Moons.als"}, tags: []string{"ambient"},
				extra: []string{"Paper Moons.flp"}},
			{rel: "Backup", format: "ableton", entries: []string{"Old Mix.als"}},
		}
		files := []string{"Loose Beats/Beat 1.flp", "Loose Beats/Beat 2.flp", "Loose Beats/Beat 3.flp",
			"Loose Beats/Backup/Beat 1 (autosave).flp", "Loose Beats/Backup/Beat 2 (overwritten at 1203h41).flp"}
		fresh := filepath.Join(sandbox, "fl-pro-tools-new", "Sessions")
		for _, name := range []string{"Blue Hour", "Cold Open", "Dust Road", "Echo Park", "Fever Line"} {
			files = append(files, filepath.Join(fresh, name, name+".ptx"),
				filepath.Join(fresh, name, "Session File Backups", name+".bak.001.ptx"),
				filepath.Join(fresh, name, "Session File Backups", name+".bak.002.ptx"))
		}
		files = append(files, filepath.Join(fresh, "Gold Rush", "Gold Rush.flp"),
			filepath.Join(fresh, "Harbor", "Harbor.flp"), filepath.Join(fresh, "Harbor", "Harbor v2.flp"))
		for i, file := range files {
			path := file
			if !filepath.IsAbs(path) {
				path = filepath.Join(source, filepath.FromSlash(file))
			}
			if err = os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(path, []byte("project bytes; never parsed\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			// Harbor v2 is the newest of its song's two projects.
			saved := now.Add(-time.Duration(len(files)-i) * time.Hour)
			if err = os.Chtimes(path, saved, saved); err != nil {
				t.Fatal(err)
			}
		}
	}
	var linked []string
	for i, song := range songs {
		dir := filepath.Join(source, song.rel)
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		saved := now.Add(-time.Duration(i+1) * 24 * time.Hour)
		for _, entry := range song.entries {
			path := filepath.Join(dir, entry)
			if song.folder {
				// A Logic project is a folder; Ori never reads inside it.
				if err = os.MkdirAll(filepath.Join(path, "Alternatives", "000"), 0o750); err != nil {
					t.Fatal(err)
				}
				if err = os.WriteFile(filepath.Join(path, "Alternatives", "000", "ProjectData"), []byte("never read"), 0o600); err != nil {
					t.Fatal(err)
				}
			} else if err = os.WriteFile(path, []byte("project bytes; never parsed\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err = os.Chtimes(path, saved, saved); err != nil {
				t.Fatal(err)
			}
		}
		for _, name := range song.extra {
			if err = os.WriteFile(filepath.Join(dir, name), []byte("saved since; never parsed\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		observed := Observation{RootID: "songs", RelativeFolder: song.rel, FileIdentity: identity(dir), Format: song.format,
			Alternates: append([]string(nil), song.entries...), ScanID: "listed", ScannedAt: now, FileModifiedAt: saved, Availability: "available"}
		name := filepath.Base(song.rel)
		entry := Entry{ID: fmt.Sprintf("song-%03d", i), Revision: 1, Fields: Fields{DisplayName: name}, Observations: []Observation{observed}}
		if len(song.tags) > 0 || song.key != "" {
			entry.Fields.Extra = map[string][]string{}
			if len(song.tags) > 0 {
				entry.Fields.Extra["tags"] = song.tags
			}
			if song.key != "" {
				entry.Fields.Extra["key"] = []string{song.key}
			}
		}
		if song.passed {
			passed := now.Add(-time.Hour)
			entry.TagsPassedAt = &passed
		}
		if song.setUp {
			// On the map, as a real Set up leaves it (the seed script parents
			// the song's workspace to the Base).
			childID := entry.ID + "-workspace"
			link := workspace.AssistantProjectLinkID(home.ID, childID)
			child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: name})
			child.ID, child.OwnerUserID = childID, scope.OwnerUserID
			child.SetAssistantProjectLink(&workspace.AssistantProjectLink{SchemaVersion: workspace.AssistantProjectLinkSchemaVersion,
				ID: link, StationWorkspaceID: home.ID, Key: key, StateRevision: 1})
			if err = attachFixtureProject(child, "Project folder", dir, song.entries[0], "project-source"); err != nil {
				t.Fatal(err)
			}
			if err = folders.Save(child); err != nil {
				t.Fatal(err)
			}
			entry.Link = &ExactLink{WorkspaceID: childID, LinkID: link, Revision: 1}
			linked = append(linked, childID)
		}
		doc.Entries = append(doc.Entries, entry)
	}
	doc.Revision++
	if !doc.valid(scope) {
		t.Fatal("invalid fixture")
	}
	data, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err = folders.Update(home.ID, func(ws *workspace.Workspace) error {
		s := ws.GetAssistantProgramState()
		s.ProjectLibrary = data
		s.LinkedProjectIDs = linked
		ws.SetAssistantProgramState(s)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

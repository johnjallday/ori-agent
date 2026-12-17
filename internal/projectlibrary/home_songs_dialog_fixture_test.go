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

// homeSongsDialogFixtureSongs are the Songs dialog demo's songs
// (home-songs-list, home-songs-group): two albums of six under one linked
// folder and two songs loose in it (no group), saves staggered over at least
// three years (400 and 750 days back), the numbers learned for all but one,
// and three songs set up, one of them saved a year or more ago.
var homeSongsDialogFixtureSongs = []struct {
	group, name            string
	tempo, length          float64
	tracks, daysAgo        int
	setUp, noFacts, varies bool
}{
	{group: "Album One", name: "Night Drive", tempo: 124, length: 221, tracks: 38, daysAgo: 0, setUp: true},
	{group: "Album One", name: "Glass Hours", tempo: 98, length: 130, tracks: 12, daysAgo: 1},
	{group: "Album One", name: "Low Tide", tempo: 112, length: 245, tracks: 22, daysAgo: 3, varies: true},
	{group: "Album Two", name: "Paper Moons", tempo: 132, length: 188, tracks: 18, daysAgo: 6, setUp: true},
	{group: "Album Two", name: "Static Bloom", tempo: 87, length: 301, tracks: 41, daysAgo: 12},
	{group: "Album Two", name: "Late Signal", tempo: 140, length: 176, tracks: 9, daysAgo: 30},
	{group: "Album Two", name: "Rough Sketch", daysAgo: 45, noFacts: true},
	{group: "Album One", name: "Second Wind", tempo: 105, length: 3725, tracks: 27, daysAgo: 90},
	{group: "Album One", name: "Harbor Lights", tempo: 118, length: 204, tracks: 24, daysAgo: 400, setUp: true},
	{group: "Album Two", name: "Neon Rain", tempo: 126, length: 233, tracks: 30, daysAgo: 410},
	{group: "Album One", name: "Old Radio", tempo: 92, length: 198, tracks: 16, daysAgo: 750},
	{group: "Album Two", name: "Dust Motes", tempo: 101, length: 262, tracks: 20, daysAgo: 760},
	// Both loose songs are below 100 BPM, so a Tempo range of 100 to 130
	// leaves "Not in a folder" with none (home-songs-group acceptance step 7).
	{name: "Loose Idea", tempo: 96, length: 95, tracks: 6, daysAgo: 2},
	{name: "Voice Memo", tempo: 84, length: 61, tracks: 3, daysAgo: 420},
}

// TestExportHomeSongsDialogFixture exports a Music Production Home for the
// Songs dialog's demos as ordinary portable workspaces for the real import API
// (scripts/home-songs-demo.sh). Nothing reads a project file and no model is
// called: the numbers are written as a scan would have saved them, under the
// Home's song-details switch, and a confirmed reading names each song's group.
// The set-up songs have their folders attached, so Open reaches the app (in a
// sandbox the request is verified and the launch is suppressed). The provider
// pin comes from the sandbox's actual install.
func TestExportHomeSongsDialogFixture(t *testing.T) {
	raw := os.Getenv("ORI_HOME_SONGS_DIALOG_SANDBOX")
	if raw == "" {
		t.Skip("disposable Music Home demo only")
	}
	owner, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sandbox, err := browserFixtureSandbox(raw, owner)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(sandbox, "home-songs-dialog-fixture")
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
		t.Fatal("stage the Music Home demo package first")
	}
	decl := music.WorkspaceSurfaces.AssistantProgramHomes[0]
	scope := Scope{HomeID: "songs-home", OwnerUserID: "local", ProgramID: decl.ID, ProviderID: music.Name}
	pin := &workspace.AssistantProgramHomeOwner{PluginID: music.Name, PluginVersion: music.Version, ProgramID: decl.ID, HomeSchemaVersion: decl.SchemaVersion, HomeVersion: decl.Version, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(decl), PluginGeneration: music.EvidenceGeneration(), ComponentFingerprint: music.ComponentFingerprint}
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
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production Home"})
	home.ID, home.OwnerUserID, home.Kind = scope.HomeID, "local", "group"
	home.SetAssistantProgramState(&workspace.AssistantProgramState{SchemaVersion: workspace.AssistantProgramStateSchemaVersion, Key: key, StateRevision: 1,
		PluginAvailable: true, Declaration: decl.AssistantProgram(), HomeProvider: pin, StageID: "helper", Level: 1, PrimaryName: decl.DefaultPrimaryName,
		ProjectCardWords:   WordsSnapshot(music.Name, music.Version, decl.ProjectCard),
		SongDetailsConsent: &workspace.SongDetailsConsent{GrantedAt: now, Source: workspace.SongDetailsConsentLearnSongs, Scope: workspace.SongDetailsScopeNumbers, ReaderNoticeAt: &now}})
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
	doc.Scans = []Scan{{ID: "listed", RootID: "songs", RootRevision: 1, RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now, FinishedAt: &now}}
	doc.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "songs", Revision: 1,
		Rulings: []Ruling{{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1, ConfirmedAt: now}}}}
	// The studio interview needs a mixed library, without prior song learning
	// or any linked workspaces. Keep the existing dialog fixture unchanged.
	interview := os.Getenv("ORI_STUDIO_SETUP_FIXTURE") == "1"
	songs := homeSongsDialogFixtureSongs
	if interview {
		songs = songs[:8]
	}
	var linked []string
	for i, song := range songs {
		rel := filepath.Join("Albums", song.group, song.name)
		if song.group == "" {
			rel = song.name // loose in the linked folder, under no album
		}
		dir := filepath.Join(source, rel)
		file, format := song.name+".rpp", "reaper"
		if interview {
			song.setUp, song.noFacts = false, true
			if i == len(songs)-1 {
				file, format = song.name+".logicx", "logic"
			}
		}
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		body := []byte("<REAPER_PROJECT 0.1 \"7.27\" 0\n>\n")
		if format == "logic" {
			err = os.Mkdir(filepath.Join(dir, file), 0o750)
		} else {
			err = os.WriteFile(filepath.Join(dir, file), body, 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
		saved := now.Add(-time.Duration(song.daysAgo)*24*time.Hour - time.Duration(i)*time.Minute)
		if err = os.Chtimes(filepath.Join(dir, file), saved, saved); err != nil {
			t.Fatal(err)
		}
		observed := Observation{RootID: "songs", RelativeFolder: rel, FileIdentity: identity(dir), Format: format,
			Alternates: []string{file}, ScanID: "listed", ScannedAt: now, FileModifiedAt: saved, Availability: "available"}
		if !song.noFacts {
			observed.Facts = &ObservedFacts{
				SongFacts: SongFacts{TempoBPM: song.tempo, TempoVaries: song.varies, LengthSeconds: song.length, TrackCount: song.tracks},
				ReadFrom:  FactsSource{File: file, Identity: fmt.Sprintf("fixture-%d", i), Size: int64(len(body)), ModifiedAt: saved}}
		}
		id := strings.ToLower(strings.ReplaceAll(song.name, " ", "-"))
		entry := Entry{ID: id, Revision: 1, Fields: Fields{DisplayName: song.name}, Observations: []Observation{observed}}
		if song.setUp {
			childID := id + "-song"
			link := workspace.AssistantProjectLinkID(home.ID, childID)
			child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: song.name})
			child.ID, child.OwnerUserID = childID, scope.OwnerUserID
			child.SetAssistantProjectLink(&workspace.AssistantProjectLink{SchemaVersion: workspace.AssistantProjectLinkSchemaVersion, ID: link, StationWorkspaceID: home.ID, Key: key, StateRevision: 1})
			if err = attachFixtureProject(child, "Project folder", dir, file, "project-source"); err != nil {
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
		if interview {
			s.SongDetailsConsent = nil
		}
		s.ProjectLibrary = data
		s.LinkedProjectIDs = linked
		ws.SetAssistantProgramState(s)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

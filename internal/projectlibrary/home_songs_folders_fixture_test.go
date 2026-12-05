package projectlibrary

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// foldersScaleSongs is a linked folder of n loose songs saved over five years,
// for the measured move (home-songs-folders 2.0 b), with no albums and no
// older versions, every one read in a review.
func foldersScaleSongs(n int) []foldersSong {
	songs := make([]foldersSong, 0, n)
	names := map[string]bool{}
	for i := 0; len(songs) < n; i++ {
		name := habitsWords[i%len(habitsWords)] + " " + habitsNouns[(i/len(habitsWords))%len(habitsNouns)]
		if i >= len(habitsWords)*len(habitsNouns) {
			name += " " + strconv.Itoa(i/(len(habitsWords)*len(habitsNouns))+1)
		}
		if names[name] {
			continue
		}
		names[name] = true
		songs = append(songs, foldersSong{folder: name, saved: savedIn(2021+i%5, 1+i%12, 1+i%28), reviewed: true})
	}
	return songs
}

// TestExportHomeSongsFoldersFixture exports a Music Production Home for the
// home-songs-folders demos as ordinary portable workspaces for the real import
// API (scripts/home-songs-folders-demo.sh): its linked folder, Music Projects,
// is the anchor of a station Files browses, and holds the acceptance demo's
// forty project folders on disk (fifteen under Albums, six under Clients,
// thirteen loose songs over 2023 to 2025, one set up, and six older versions
// the owner confirmed in a review), or ORI_HOME_SONGS_FOLDERS_SCALE loose
// songs. Nothing reads a project file and no model is called.
func TestExportHomeSongsFoldersFixture(t *testing.T) {
	raw := os.Getenv("ORI_HOME_SONGS_FOLDERS_SANDBOX")
	if raw == "" {
		t.Skip("disposable Music Home demo only")
	}
	songs := foldersAcceptanceSongs()
	if scale, _ := strconv.Atoi(os.Getenv("ORI_HOME_SONGS_FOLDERS_SCALE")); scale > 0 {
		songs = foldersScaleSongs(scale)
	}
	owner, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sandbox, err := browserFixtureSandbox(raw, owner)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(sandbox, "home-songs-folders-fixture")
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
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production Home"})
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
	source := filepath.Join(root, "Music Projects")
	if err = os.MkdirAll(source, 0o750); err != nil {
		t.Fatal(err)
	}
	// The station whose anchor is the linked folder: what Files browses.
	station := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Projects"})
	station.ID, station.OwnerUserID, station.Kind, station.ParentID = "songs-station", scope.OwnerUserID, "group", home.ID
	station.DirectoryReferences = []workspace.DirectoryReference{{ID: "songs-station-anchor", WorkspaceID: station.ID,
		Name: "Music Projects", Path: source, CreatedAt: now, UpdatedAt: now}}
	station.SharedData = map[string]any{workspace.AnchorDirectoryReferenceIDKey: "songs-station-anchor"}
	if err = folders.Save(station); err != nil {
		t.Fatal(err)
	}
	doc.Roots = []Root{{ID: "music", Path: source, FileIdentity: identity(source), Revision: 1, ApprovedAt: now.Add(-48 * time.Hour)}}
	scan := Scan{ID: "scan-music", RootID: "music", RootRevision: 1, RootDigest: strings.Repeat("0", 64),
		ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now.Add(-time.Hour), FinishedAt: &now}
	reading := FolderReading{SchemaVersion: readingSchemaVersion, RootID: "music", Revision: 1,
		LastConfirm: &ReadingConfirmation{Key: "fixture-review", SuggestionID: reviewSuggestionID, PairsLeft: 6, At: now}}
	known := map[string]bool{}
	var linked []string
	for i, song := range songs {
		dir := filepath.Join(source, filepath.FromSlash(song.folder))
		name := filepath.Base(dir)
		file := name + ".rpp"
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, file), []byte("<REAPER_PROJECT 0.1 \"7.27\" 0\n>\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err = os.Chtimes(filepath.Join(dir, file), song.saved, song.saved); err != nil {
			t.Fatal(err)
		}
		parts := strings.Split(song.folder, "/")
		for depth := 1; depth <= min(2, len(parts)); depth++ {
			rel := strings.Join(parts[:depth], "/")
			if !known[rel] {
				known[rel] = true
				scan.KnownScopes = append(scan.KnownScopes, ScanScope{ID: fmt.Sprintf("scope-%03d", len(scan.KnownScopes)),
					RelativeFolder: rel, FileIdentity: identity(filepath.Join(source, filepath.FromSlash(rel)))})
			}
		}
		observed := Observation{RootID: "music", RelativeFolder: song.folder, FileIdentity: identity(dir), Format: "reaper",
			Alternates: []string{file}, ScanID: scan.ID, ScannedAt: now, FileModifiedAt: song.saved, Availability: "available"}
		id := fmt.Sprintf("song-%03d", i)
		entry := Entry{ID: id, Revision: 1, Fields: Fields{DisplayName: name}, Observations: []Observation{observed}}
		if song.setUp {
			childID := id + "-workspace"
			link := workspace.AssistantProjectLinkID(home.ID, childID)
			child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: name})
			child.ID, child.OwnerUserID, child.ParentID = childID, scope.OwnerUserID, station.ID
			child.SetAssistantProjectLink(&workspace.AssistantProjectLink{SchemaVersion: workspace.AssistantProjectLinkSchemaVersion,
				ID: link, StationWorkspaceID: home.ID, Key: key, StateRevision: 1})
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
		switch {
		case song.older:
			reading.Rulings = append(reading.Rulings, Ruling{Branch: song.folder, Verdict: VerdictLeftOut, Reason: ReasonBackup,
				SuggestedBy: "Ori", ConfirmedAt: now})
		case song.reviewed:
			reading.Pins = append(reading.Pins, ReadingPin{Branch: song.folder, Kind: pinKept, At: now})
		}
	}
	doc.Scans = []Scan{scan}
	doc.Readings = []FolderReading{reading}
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

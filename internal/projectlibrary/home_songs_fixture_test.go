package projectlibrary

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// homeSongsFixtureSong is one song folder of the songs-first demo library.
type homeSongsFixtureSong struct {
	root, rel, name string
	tempo, length   float64
	tracks          int
	daysAgo         int
	availability    string
	workspace       string // set up: the song workspace's ID
}

// Export ordinary portable workspaces for the real import API: a Music
// Production Home whose two linked folders are anchored by stations, with two
// songs set up, saved numbers, a song whose folder is unavailable, one from a
// disconnected folder, one from a folder no station links, two groups named
// "Albums" and plain folders beside the songs (home-songs-first demos). No
// running database is edited; the provider pin comes from the sandbox's
// actual install. Run by scripts/home-songs-fixture.sh.
func TestExportHomeSongsFixture(t *testing.T) {
	raw := os.Getenv("ORI_HOME_SONGS_SANDBOX")
	if raw == "" {
		t.Skip("disposable songs-first demo only")
	}
	owner, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sandbox, err := browserFixtureSandbox(raw, owner)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(sandbox, "home-songs-fixture")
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
	if music == nil || music.WorkspaceSurfaces == nil || len(music.WorkspaceSurfaces.AssistantProgramHomes) != 1 ||
		!music.WorkspaceSurfaces.Dashboard.HasFileTree() {
		t.Fatal("stage a Music package that declares a file tree first")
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
	key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID, PluginID: music.Name, ProgramID: decl.ID}
	now := time.Now().UTC()
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Production Home"})
	home.ID, home.OwnerUserID, home.Kind = scope.HomeID, "local", "group"
	home.SetAssistantProgramState(&workspace.AssistantProgramState{SchemaVersion: workspace.AssistantProgramStateSchemaVersion,
		Key: key, StateRevision: 1, PluginAvailable: true, Declaration: decl.AssistantProgram(), HomeProvider: pin,
		StageID: "helper", Level: 1, PrimaryName: decl.DefaultPrimaryName,
		SongDetailsConsent: &workspace.SongDetailsConsent{GrantedAt: now, Source: workspace.SongDetailsConsentLearnSongs}})
	if err = folders.Save(home); err != nil {
		t.Fatal(err)
	}
	library := NewStore(folders)
	initializeLibrary(t, library, scope)
	doc, err := library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	mkdir := func(path string) {
		t.Helper()
		if err := os.MkdirAll(path, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path, body string, at time.Time) {
		t.Helper()
		mkdir(filepath.Dir(path))
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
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
	paths := map[string]string{
		"library": filepath.Join(root, "Song Library"),
		"second":  filepath.Join(root, "Second Drive"),
		"gone":    filepath.Join(root, "Disconnected"),
		"loose":   filepath.Join(root, "Loose Root"),
	}
	// Plain folders beside the songs: a template, a backup and stems.
	write(filepath.Join(paths["library"], "Templates", "Band Session.rpp"), "<REAPER_PROJECT>\n", now)
	write(filepath.Join(paths["library"], "Backups", "2025 copies", "Album-2 copy.rpp"), "<REAPER_PROJECT>\n", now)
	write(filepath.Join(paths["second"], "Stems", "bass.wav"), "RIFF", now)
	mkdir(paths["gone"])
	mkdir(paths["loose"])
	revoked := now.Add(-time.Hour)
	doc.Roots = nil
	doc.Scans = nil
	for _, id := range []string{"library", "second", "gone", "loose"} {
		r := Root{ID: id, Path: paths[id], FileIdentity: identity(paths[id]), Revision: 1, ApprovedAt: now.Add(-48 * time.Hour)}
		if id == "gone" {
			r.RevokedAt = &revoked
		}
		doc.Roots = append(doc.Roots, r)
		doc.Scans = append(doc.Scans, Scan{ID: "scan-" + id, RootID: id, RootRevision: 1, RootDigest: strings.Repeat("0", 64),
			ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now.Add(-2 * time.Hour), FinishedAt: &now})
	}
	songs := []homeSongsFixtureSong{
		{root: "library", rel: "Albums/Album-1", name: "Album-1", tempo: 124, length: 221, tracks: 38, daysAgo: 1, workspace: "songs-album-1"},
		{root: "library", rel: "Albums/Album-2", name: "Album-2", tempo: 98, length: 130, tracks: 12, daysAgo: 6},
		{root: "library", rel: "Albums/Album-3", name: "Album-3", tempo: 140, length: 187, tracks: 22, daysAgo: 9, availability: "unavailable"},
		{root: "library", rel: "Albums/Album-4", name: "Album-4", tempo: 88, length: 305, tracks: 41, daysAgo: 30},
		{root: "library", rel: "Albums/Album-5", name: "Album-5", tempo: 110, length: 244, tracks: 17, daysAgo: 60},
		{root: "library", rel: "Singles/Night Drive", name: "Night Drive", tempo: 92, length: 199, tracks: 14, daysAgo: 0, workspace: "songs-night-drive"},
		{root: "library", rel: "Singles/Loose Idea", name: "Loose Idea", tempo: 174, length: 95, tracks: 6, daysAgo: 3},
		{root: "library", rel: "Sketch", name: "Sketch", daysAgo: 120},
		{root: "second", rel: "Albums/B-Side", name: "B-Side", tempo: 100, length: 260, tracks: 20, daysAgo: 14},
		{root: "gone", rel: "Older/Away Song", name: "Away Song", tempo: 128.5, length: 210, tracks: 9, daysAgo: 400},
		{root: "loose", rel: "Elsewhere", name: "Elsewhere", tempo: 90, length: 180, tracks: 8, daysAgo: 21},
	}
	// The two stations anchor the two connected folders; a member workspace
	// that is not a song stays among the Home's own.
	for _, station := range []struct{ id, name, root string }{{"songs-station", "Song Library", "library"}, {"songs-station-2", "Second Drive", "second"}} {
		ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: station.name})
		ws.ID, ws.OwnerUserID, ws.Kind, ws.ParentID = station.id, scope.OwnerUserID, "group", home.ID
		ws.DirectoryReferences = []workspace.DirectoryReference{{ID: station.id + "-anchor", WorkspaceID: station.id,
			Name: station.name, Path: paths[station.root], CreatedAt: now, UpdatedAt: now}}
		if ws.SharedData == nil {
			ws.SharedData = map[string]any{}
		}
		ws.SharedData[workspace.AnchorDirectoryReferenceIDKey] = station.id + "-anchor"
		if err := folders.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	notes := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Session notes"})
	notes.ID, notes.OwnerUserID, notes.ParentID = "songs-session-notes", scope.OwnerUserID, home.ID
	if err := folders.Save(notes); err != nil {
		t.Fatal(err)
	}
	linkedIDs := []string{}
	for _, song := range songs {
		dir := filepath.Join(paths[song.root], filepath.FromSlash(song.rel))
		file := song.name + ".rpp"
		saved := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 0, time.UTC).AddDate(0, 0, -song.daysAgo)
		if song.daysAgo == 0 {
			saved = now.Add(-time.Minute).Truncate(time.Second)
		}
		write(filepath.Join(dir, file), "<REAPER_PROJECT 0.1>\n", saved)
		write(filepath.Join(dir, "Media", "take-1.wav"), "RIFF", saved)
		write(filepath.Join(dir, "Lyrics.txt"), "Verse one.\n", saved)
		info, err := os.Stat(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(err)
		}
		availability := song.availability
		if availability == "" {
			availability = "available"
		}
		observed := Observation{RootID: song.root, RelativeFolder: song.rel, FileIdentity: identity(dir), Format: "reaper",
			Alternates: []string{file}, ScanID: "scan-" + song.root, ScannedAt: now.Add(-time.Hour), FileModifiedAt: saved,
			Availability: availability}
		if song.tempo > 0 {
			observed.Facts = &ObservedFacts{SongFacts: SongFacts{TempoBPM: song.tempo, LengthSeconds: song.length, TrackCount: song.tracks},
				ReadFrom: FactsSource{File: file, Identity: identity(filepath.Join(dir, file)), Size: info.Size(), ModifiedAt: saved}}
		}
		entry := Entry{ID: strings.ToLower(strings.ReplaceAll(song.name, " ", "-")), Revision: 1,
			Fields: Fields{DisplayName: song.name}, Observations: []Observation{observed}}
		if song.workspace != "" {
			child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: song.name})
			child.ID, child.OwnerUserID, child.ParentID = song.workspace, scope.OwnerUserID, "songs-station"
			link := workspace.AssistantProjectLinkID(home.ID, child.ID)
			child.SetAssistantProjectLink(&workspace.AssistantProjectLink{SchemaVersion: workspace.AssistantProjectLinkSchemaVersion,
				ID: link, StationWorkspaceID: home.ID, Key: key, StateRevision: 1})
			if err := attachFixtureProject(child, "Project folder", dir, file, "project-source"); err != nil {
				t.Fatal(err)
			}
			if err := folders.Save(child); err != nil {
				t.Fatal(err)
			}
			entry.Link = &ExactLink{WorkspaceID: child.ID, LinkID: link, Revision: 1}
			linkedIDs = append(linkedIDs, child.ID)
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
		s.LinkedProjectIDs = linkedIDs
		ws.SetAssistantProgramState(s)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

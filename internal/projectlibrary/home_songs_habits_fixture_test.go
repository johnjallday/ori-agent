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

// habitsSong is one song folder of the home-songs-habits demo library.
type habitsSong struct {
	rel     string // the folder, relative to the linked folder
	daysAgo int
	setUp   bool
}

var (
	habitsWords = []string{"Amber", "Silver", "Glass", "Paper", "Static", "Northern", "Velvet", "Hollow", "Golden",
		"Quiet", "Distant", "Broken", "Electric", "Faded", "Frozen", "Lunar", "Midnight", "Neon", "Open", "Pale",
		"Restless", "Salt", "Scarlet", "Summer", "Wild"}
	habitsNouns = []string{"Harbor", "Hours", "Tide", "Moons", "Signal", "Wind", "Drive", "Radio", "Motes", "Rain",
		"Lights", "River", "Garden", "Mirror", "Window", "Engine", "Letters", "Island", "Station", "Bridge",
		"Avenue", "Echoes", "Fields", "Shadows", "Waves"}
	// habitsMarks are the ways an older version is named, in turn.
	habitsMarks = []string{" v1", " old", " copy", " backup", " (2)", " 2024-05-01"}
)

// habitsLibrary is the acceptance demo's forty songs, or with scale 200 or 500
// a larger library of the same shape: albums of songs, clients' folders, older
// versions beside loose songs (22 at 200, 55 at 500) and other loose songs over
// three years. pairs is how many older versions it holds.
func habitsLibrary(scale int) (songs []habitsSong, pairs int) {
	if scale == 0 {
		return habitsAcceptanceSongs(), 6
	}
	albums, clients, perAlbum, perClient := 10, 4, 6, 4
	pairs = 22
	if scale >= 500 {
		albums, clients, pairs = 25, 10, 55
	}
	names := make([]string, 0, len(habitsWords)*len(habitsNouns))
	for _, noun := range habitsNouns {
		for _, word := range habitsWords {
			names = append(names, word+" "+noun)
		}
	}
	next := 0
	name := func() string {
		next++
		return names[next-1]
	}
	years := []int{20, 450, 800}
	for a := range albums {
		for s := range perAlbum {
			songs = append(songs, habitsSong{rel: fmt.Sprintf("Albums/Album %c/%s", 'A'+a, name()), daysAgo: years[(a+s)%3] + s})
		}
	}
	for c := range clients {
		for s := range perClient {
			songs = append(songs, habitsSong{rel: fmt.Sprintf("Clients/Client %c/%s", 'A'+c, name()), daysAgo: years[c%3] + s})
		}
	}
	for p := range pairs {
		song := name()
		saved := years[p%3] + p
		songs = append(songs, habitsSong{rel: song, daysAgo: saved},
			habitsSong{rel: song + habitsMarks[p%len(habitsMarks)], daysAgo: saved + 30})
	}
	for len(songs) < scale {
		songs = append(songs, habitsSong{rel: name(), daysAgo: years[len(songs)%3] + len(songs)%40})
	}
	return songs, pairs
}

// habitsAcceptanceSongs are the acceptance demo's: fifteen in three albums,
// six in two clients' folders, six older versions of loose songs and thirteen
// loose songs saved over three years. "Interlude Part 2" only looks like a
// version, and "Old Radio" starts with a version word.
func habitsAcceptanceSongs() []habitsSong {
	var songs []habitsSong
	for a, album := range []string{"Blue Hour", "Static Bloom", "Northern Line"} {
		for s := range 5 {
			songs = append(songs, habitsSong{rel: "Albums/" + album + "/" + habitsWords[a*5+s] + " " + habitsNouns[a*5+s],
				daysAgo: []int{12, 420, 780}[a] + s, setUp: a == 0 && s == 0})
		}
	}
	for c, client := range []string{"Acme Studio", "Nova Records"} {
		for s := range 3 {
			songs = append(songs, habitsSong{rel: "Clients/" + client + "/" + habitsWords[15+c*3+s] + " " + habitsNouns[15+c*3+s],
				daysAgo: []int{40, 500}[c] + s})
		}
	}
	loose := []struct {
		name, older string
		daysAgo     int
	}{
		{"Glass Hours", "Glass Hours v1", 5}, {"Low Tide", "Low Tide old", 410}, {"Paper Moons", "Paper Moons copy", 30},
		{"Night Drive v2", "Night Drive v1", 760}, {"Late Signal", "Late Signal backup", 450},
		{"Second Wind", "Second Wind 2024-05-01", 60},
		{name: "Interlude Part 1", daysAgo: 800}, {name: "Interlude Part 2", daysAgo: 790}, {name: "Voice Memo", daysAgo: 430},
		{name: "Loose Idea", daysAgo: 2}, {name: "Dust Motes", daysAgo: 900}, {name: "Neon Rain", daysAgo: 470},
		{name: "Old Radio", daysAgo: 850},
	}
	for _, song := range loose {
		songs = append(songs, habitsSong{rel: song.name, daysAgo: song.daysAgo})
		if song.older != "" {
			songs = append(songs, habitsSong{rel: song.older, daysAgo: song.daysAgo + 45})
		}
	}
	return songs
}

// habitsSuggestion is the scripted suggestion a demo without a model starts
// from: the albums and the clients' folders as groups, each with its sentence.
func habitsSuggestion(doc Document, rootID string, at time.Time) *ReadingSuggestion {
	rulings := []SuggestedRuling{
		{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1,
			Note: "Each folder in Albums is an album, and the folders inside it are its songs."},
		{Branch: "Clients", Verdict: VerdictKept, GroupLevel: 1, Note: "Each folder in Clients holds one client's songs."},
	}
	for i := range rulings {
		rulings[i].Fingerprint = doc.branchFingerprint(rootID, rulings[i].Branch)
	}
	return &ReadingSuggestion{ID: "habits-demo", AgentInstanceID: "habits-demo-manager", AgentName: "Portfolio Manager",
		CreatedAt: at, Rulings: rulings}
}

// TestExportHomeSongsHabitsFixture exports a Music Production Home for the
// home-songs-habits demos as ordinary portable workspaces for the real import
// API (scripts/home-songs-habits-demo.sh): the acceptance demo's forty songs,
// or ORI_HOME_SONGS_HABITS_SCALE songs (200 or 500), and no confirmed reading.
// ORI_HOME_SONGS_HABITS_SUGGEST=1 adds a scripted suggestion, for a demo with
// no model. Nothing reads a project file and no model is called.
func TestExportHomeSongsHabitsFixture(t *testing.T) {
	raw := os.Getenv("ORI_HOME_SONGS_HABITS_SANDBOX")
	if raw == "" {
		t.Skip("disposable Music Home demo only")
	}
	scale, _ := strconv.Atoi(os.Getenv("ORI_HOME_SONGS_HABITS_SCALE"))
	songs, _ := habitsLibrary(scale)
	exportSongsHomeFixture(t, raw, "home-songs-habits-fixture", songs, func(doc Document, at time.Time) []FolderReading {
		if os.Getenv("ORI_HOME_SONGS_HABITS_SUGGEST") != "1" {
			return nil
		}
		return []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: "songs", Revision: 1,
			Suggestion: habitsSuggestion(doc, "songs", at)}}
	})
}

// exportSongsHomeFixture writes a Music Production Home ("songs-home") whose
// one linked folder holds songs, under the sandbox's folder dirName, as
// ordinary portable workspaces for the real import API. readings, when set,
// gives the library its readings. Nothing reads a project file and no model
// is called.
func exportSongsHomeFixture(t *testing.T, raw, dirName string, songs []habitsSong,
	readings func(Document, time.Time) []FolderReading) {
	t.Helper()
	owner, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sandbox, err := browserFixtureSandbox(raw, owner)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(sandbox, dirName)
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
	var linked []string
	for i, song := range songs {
		dir := filepath.Join(source, filepath.FromSlash(song.rel))
		name := filepath.Base(dir)
		file := name + ".rpp"
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, file), []byte("<REAPER_PROJECT 0.1 \"7.27\" 0\n>\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		saved := now.Add(-time.Duration(song.daysAgo)*24*time.Hour - time.Duration(i)*time.Minute)
		if err = os.Chtimes(filepath.Join(dir, file), saved, saved); err != nil {
			t.Fatal(err)
		}
		observed := Observation{RootID: "songs", RelativeFolder: song.rel, FileIdentity: identity(dir), Format: "reaper",
			Alternates: []string{file}, ScanID: "listed", ScannedAt: now, FileModifiedAt: saved, Availability: "available"}
		id := fmt.Sprintf("song-%03d", i)
		entry := Entry{ID: id, Revision: 1, Fields: Fields{DisplayName: name}, Observations: []Observation{observed}}
		if song.setUp {
			childID := id + "-workspace"
			link := workspace.AssistantProjectLinkID(home.ID, childID)
			child := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: name})
			child.ID, child.OwnerUserID = childID, scope.OwnerUserID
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
	}
	if readings != nil {
		doc.Readings = readings(doc, now)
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

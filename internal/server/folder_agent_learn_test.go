package server

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// fakeLearnLibrary records the listings a reading asks for.
type fakeLearnLibrary struct {
	mu        sync.Mutex
	rootID    string
	stateErr  error
	rootErr   error
	rootKeys  []string
	scopeKeys []string
	folders   []string // folders PortfolioLibraryState was asked about
	// scopes are what FolderAgentScopes issues, or fails with scopesErr.
	scopes    []projectlibrary.ScanScopeChoice
	scopesErr error
	// songs are what FolderAgentSongs returns; songAsks records each call as
	// "owner|home|root".
	songs    []projectlibrary.LearnedSong
	songsErr error
	songAsks []string
}

func (f *fakeLearnLibrary) FolderAgentSongs(owner, home, root string) ([]projectlibrary.LearnedSong, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.songAsks = append(f.songAsks, owner+"|"+home+"|"+root)
	return f.songs, f.songsErr
}

func (f *fakeLearnLibrary) FolderAgentScopes(string, string, string) ([]projectlibrary.ScanScopeChoice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.scopes, f.scopesErr
}

func (f *fakeLearnLibrary) ScanFolderAgentRoot(_ context.Context, _, _, _, key string) (int, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.rootKeys = append(f.rootKeys, key)
	return 7, false, f.rootErr
}

func (f *fakeLearnLibrary) ScanFolderAgentScope(_ context.Context, _, _, _, _, key string) (int, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.scopeKeys = append(f.scopeKeys, key)
	return 7, false, nil
}

func (f *fakeLearnLibrary) PortfolioLibraryState(_, _, folder string) (sessionhttp.PortfolioLibraryState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.folders = append(f.folders, folder)
	return sessionhttp.PortfolioLibraryState{Initialized: true, RootID: f.rootID}, f.stateErr
}

type learnFixture struct {
	songs   folderAgentSongs
	store   workspace.Store
	library *fakeLearnLibrary
	homeID  string
}

// newLearnFixture is a Home with no consent and a folder workspace "ws-1"
// placed inside it, the state Set it up leaves behind.
func newLearnFixture(t *testing.T) *learnFixture {
	t.Helper()
	store := workspace.NewInMemoryStore()
	home := &workspace.Workspace{ID: "music-home", Name: "Music Home", OwnerUserID: "local", Status: workspace.StatusActive, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, PluginAvailable: true,
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-producer-assistant"},
	})
	if err := store.Save(home); err != nil {
		t.Fatal(err)
	}
	for id, parent := range map[string]string{"ws-1": home.ID, "ws-elsewhere": ""} {
		if err := store.Save(&workspace.Workspace{ID: id, Name: id, OwnerUserID: "local", ParentID: parent, Status: workspace.StatusActive, CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	library := &fakeLearnLibrary{rootID: "root-1"}
	n := 0
	return &learnFixture{store: store, library: library, homeID: home.ID, songs: folderAgentSongs{
		consents: workspace.NewSongDetailsConsents(store),
		store:    store,
		anchor:   func(string) (string, error) { return "/anchored/folder", nil },
		library:  func() folderAgentLearnLibrary { return library },
		token:    func() string { n++; return "t" + string(rune('0'+n)) },
	}}
}

func (f *learnFixture) consent(t *testing.T) *workspace.SongDetailsConsent {
	t.Helper()
	home, err := f.store.Get(f.homeID)
	if err != nil {
		t.Fatal(err)
	}
	return home.GetAssistantProgramState().GetSongDetailsConsent()
}

func (f *learnFixture) switchOff(t *testing.T) {
	t.Helper()
	if err := f.store.Update(f.homeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		off := time.Now().UTC().Add(time.Minute)
		state.SongDetailsConsent.RevokedAt = &off
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestFolderAgentSongs_GrantRecordsTheFolderAgentsOfferAtNamesScope(t *testing.T) {
	f := newLearnFixture(t)
	ctx := context.Background()
	if state, names, err := f.songs.Consent(ctx, "local", "ws-1", f.homeID); err != nil || state != workspace.SongDetailsNone || names {
		t.Fatalf("before: %q names=%v err=%v", state, names, err)
	}
	if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
		t.Fatal(err)
	}
	got := f.consent(t)
	if got.Source != workspace.SongDetailsConsentLearnSongs || got.Scope != workspace.SongDetailsScopeNames || got.OfferID != "folder-agent:ws-1" || !got.Active() || !got.CoversNames() {
		t.Fatalf("consent = %+v", got)
	}
	if state, names, err := f.songs.Consent(ctx, "local", "ws-1", f.homeID); err != nil || state != workspace.SongDetailsOn || !names {
		t.Fatalf("after: %q names=%v err=%v", state, names, err)
	}
	// Granting again is the same grant.
	if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
		t.Fatalf("second grant = %v", err)
	}
}

// A Home that holds the older card's consent (numbers only) is widened by "Learn
// them", whose words promise names: as a new and broader grant, not by assuming
// the old one covered them.
func TestFolderAgentSongs_GrantWidensAnOlderNumbersOnlyConsent(t *testing.T) {
	f := newLearnFixture(t)
	ctx := context.Background()
	if err := workspace.NewSongDetailsConsents(f.store).Grant(f.homeID, "older-card"); err != nil {
		t.Fatal(err)
	}
	if got := f.consent(t); got.Source != workspace.SongDetailsConsentFolderOffer || got.CoversNames() {
		t.Fatalf("setup: %+v", got)
	}
	if state, names, _ := f.songs.Consent(ctx, "local", "ws-1", f.homeID); state != workspace.SongDetailsOn || names {
		t.Fatalf("the older consent reads as %q names=%v", state, names)
	}
	if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
		t.Fatal(err)
	}
	if got := f.consent(t); got.Source != workspace.SongDetailsConsentLearnSongs || got.OfferID != "folder-agent:ws-1" || !got.CoversNames() || got.RevokedAt != nil {
		t.Fatalf("after widening: %+v", got)
	}
}

func TestFolderAgentSongs_GrantRefusesWhatIsNotTheFoldersOwnHome(t *testing.T) {
	f := newLearnFixture(t)
	ctx := context.Background()
	cases := map[string]struct{ workspaceID, homeID string }{
		"a workspace outside the Home": {"ws-elsewhere", f.homeID},
		"an unknown workspace":         {"ws-missing", f.homeID},
		"no Home named":                {"ws-1", ""},
		"a workspace that is no Home":  {"ws-1", "ws-elsewhere"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if err := f.songs.Grant(ctx, "local", tc.workspaceID, tc.homeID); err == nil {
				t.Fatal("granted")
			}
			if got := f.consent(t); got != nil {
				t.Fatalf("a refused grant wrote %+v", got)
			}
		})
	}
}

func TestFolderAgentSongs_GrantNeverTurnsASwitchBackOn(t *testing.T) {
	f := newLearnFixture(t)
	ctx := context.Background()
	if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
		t.Fatal(err)
	}
	f.switchOff(t)
	if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); !errors.Is(err, folderagent.ErrWrongState) {
		t.Fatalf("grant on a switched-off Home = %v, want ErrWrongState", err)
	}
	if got := f.consent(t); got.State() != workspace.SongDetailsOff {
		t.Fatalf("the grant changed the switch: %+v", got)
	}
}

func TestFolderAgentSongs_LearnAsksUnderAFreshKeyForTheAnchoredFolder(t *testing.T) {
	filler := &fakeFiller{offered: true, end: projectlibrary.FillRequest{State: projectlibrary.FillCompleted}}
	f := newFillLearnFixture(t, filler)
	rec := folderagent.Record{WorkspaceID: "ws-1", OwnerUserID: "local"}
	first := f.songs.Learn(context.Background(), rec, f.homeID, 7, nil)
	second := f.songs.Learn(context.Background(), rec, f.homeID, 7, nil)

	if first.Status != folderagent.LearningDone || first.Total != 7 || first.Done != 7 || first.Song != "" {
		t.Fatalf("first reading = %+v", first)
	}
	if second.Status != folderagent.LearningDone {
		t.Fatalf("second reading = %+v", second)
	}
	if len(filler.asks) != 2 || filler.asks[0].RequestKey == filler.asks[1].RequestKey {
		t.Fatalf("asked %+v: each press needs its own key, or a replay fills nothing", filler.asks)
	}
	if len(f.library.folders) != 2 || f.library.folders[0] != "/anchored/folder" {
		t.Fatalf("the root was looked up for %v", f.library.folders)
	}
}

func TestFolderAgentSongs_LearnAsksForNothingWithoutAnActiveConsent(t *testing.T) {
	for name, set := range map[string]func(*learnFixture) string{
		"no consent": func(f *learnFixture) string {
			if err := f.store.Update(f.homeID, func(home *workspace.Workspace) error {
				state := home.GetAssistantProgramState()
				state.SongDetailsConsent = nil
				home.SetAssistantProgramState(state)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			return f.homeID
		},
		"switched off":               func(f *learnFixture) string { f.switchOff(t); return f.homeID },
		"a Home that does not exist": func(*learnFixture) string { return "no-such-home" },
	} {
		t.Run(name, func(t *testing.T) {
			filler := &fakeFiller{offered: true}
			f := newFillLearnFixture(t, filler)
			home := set(f)
			got := f.songs.Learn(context.Background(), folderagent.Record{WorkspaceID: "ws-1", OwnerUserID: "local"}, home, 7, nil)
			if got.Status != folderagent.LearningStopped || len(filler.asks) != 0 {
				t.Fatalf("reading = %+v after %d requests", got, len(filler.asks))
			}
		})
	}
}

func TestFolderAgentSongs_LearnStopsWhenItCannotAsk(t *testing.T) {
	for name, set := range map[string]func(*learnFixture){
		"the library has no root": func(f *learnFixture) { f.library.rootID = "" },
		"the library state failed": func(f *learnFixture) {
			f.library.stateErr = errors.New("unavailable")
		},
		"the folder is gone": func(f *learnFixture) { f.songs.anchor = func(string) (string, error) { return "", errors.New("gone") } },
		"no library yet":     func(f *learnFixture) { f.songs.library = func() folderAgentLearnLibrary { return nil } },
		"no runner yet":      func(f *learnFixture) { f.songs.fills = func() folderAgentFiller { return nil } },
	} {
		t.Run(name, func(t *testing.T) {
			filler := &fakeFiller{offered: true}
			f := newFillLearnFixture(t, filler)
			set(f)
			got := f.songs.Learn(context.Background(), folderagent.Record{WorkspaceID: "ws-1", OwnerUserID: "local"}, f.homeID, 7, nil)
			if got.Status != folderagent.LearningStopped || len(filler.asks) != 0 {
				t.Fatalf("reading = %+v, want stopped with nothing asked", got)
			}
		})
	}
}

func TestFolderAgentSongs_FactsAreThisFoldersSongsForItsOwnAgent(t *testing.T) {
	rec := folderagent.Record{WorkspaceID: "ws-1", OwnerUserID: "local"}
	ctx := context.Background()
	t.Run("under a consent, for this folder's root and owner", func(t *testing.T) {
		f := newLearnFixture(t)
		f.library.songs = []projectlibrary.LearnedSong{
			{Name: "Night Drive", Facts: &projectlibrary.SongFacts{TempoBPM: 92, LengthSeconds: 221, TrackCount: 4},
				Names: &projectlibrary.SongNames{Tracks: []string{"Kick", "Bass"}, TracksLeftOut: 2,
					Markers: []projectlibrary.SongMarker{{Name: "Chorus", At: 30, End: 45}}, MarkersLeftOut: 1}},
			{Name: "Broken Take", NotRead: projectlibrary.NotReadUnreadable},
		}
		if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
			t.Fatal(err)
		}
		songs, err := f.songs.Facts(ctx, rec, f.homeID)
		if err != nil {
			t.Fatal(err)
		}
		if len(songs) != 2 || songs[0].Name != "Night Drive" || songs[0].TempoBPM != 92 || songs[0].TrackCount != 4 ||
			songs[0].LengthSeconds != 221 || strings.Join(songs[0].Tracks, ",") != "Kick,Bass" || songs[0].TracksLeftOut != 2 ||
			len(songs[0].Markers) != 1 || songs[0].Markers[0] != (folderlook.SongMarker{Name: "Chorus", At: 30, End: 45}) ||
			songs[0].MarkersLeftOut != 1 || songs[0].NotRead != "" {
			t.Fatalf("mapped song = %+v", songs[0])
		}
		if songs[1].Name != "Broken Take" || songs[1].NotRead != "unreadable" || songs[1].TrackCount != 0 || len(songs[1].Tracks) != 0 {
			t.Fatalf("a not-read song = %+v", songs[1])
		}
		// Asked of this owner's Home and this folder's root, nothing else.
		if len(f.library.songAsks) != 1 || f.library.songAsks[0] != "local|"+f.homeID+"|root-1" {
			t.Fatalf("the library was asked %v", f.library.songAsks)
		}
		// The agent's slice is its own: changing it leaves the library's songs alone.
		songs[0].Tracks[0] = "Changed"
		if f.library.songs[0].Names.Tracks[0] != "Kick" {
			t.Fatal("the mapped names share storage with the library's")
		}
	})
	t.Run("nothing without a consent", func(t *testing.T) {
		f := newLearnFixture(t)
		f.library.songs = []projectlibrary.LearnedSong{{Name: "X"}}
		songs, err := f.songs.Facts(ctx, rec, f.homeID)
		if err != nil || len(songs) != 0 || len(f.library.songAsks) != 0 {
			t.Fatalf("with no consent: %v, %v, asks %v", songs, err, f.library.songAsks)
		}
	})
	t.Run("nothing once the Home is switched off", func(t *testing.T) {
		f := newLearnFixture(t)
		f.library.songs = []projectlibrary.LearnedSong{{Name: "X"}}
		if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
			t.Fatal(err)
		}
		f.switchOff(t)
		songs, err := f.songs.Facts(ctx, rec, f.homeID)
		if err != nil || len(songs) != 0 || len(f.library.songAsks) != 0 {
			t.Fatalf("switched off: %v, %v, asks %v", songs, err, f.library.songAsks)
		}
	})
	t.Run("errors are reported, not swallowed", func(t *testing.T) {
		for name, set := range map[string]func(*learnFixture){
			"the library has no root":  func(f *learnFixture) { f.library.rootID = "" },
			"the library state fails":  func(f *learnFixture) { f.library.stateErr = errors.New("unavailable") },
			"the songs cannot be read": func(f *learnFixture) { f.library.songsErr = errors.New("busy") },
			"the folder is gone":       func(f *learnFixture) { f.songs.anchor = func(string) (string, error) { return "", errors.New("gone") } },
			"no library yet":           func(f *learnFixture) { f.songs.library = func() folderAgentLearnLibrary { return nil } },
		} {
			f := newLearnFixture(t)
			if err := f.songs.Grant(ctx, "local", "ws-1", f.homeID); err != nil {
				t.Fatal(err)
			}
			set(f)
			if songs, err := f.songs.Facts(ctx, rec, f.homeID); err == nil || len(songs) != 0 {
				t.Fatalf("%s: songs %v err %v", name, songs, err)
			}
		}
	})
}

func TestLearnedSongs_MapsEverythingAndNothingElse(t *testing.T) {
	if got := learnedSongs(nil); len(got) != 0 {
		t.Fatalf("no songs = %+v", got)
	}
	got := learnedSongs([]projectlibrary.LearnedSong{{Name: "Bare"}})
	if len(got) != 1 || got[0].Name != "Bare" || got[0].TempoBPM != 0 || got[0].Tracks != nil || got[0].Markers != nil {
		t.Fatalf("a song with nothing learned = %+v", got)
	}
	got = learnedSongs([]projectlibrary.LearnedSong{{Name: "Varies", Facts: &projectlibrary.SongFacts{TempoBPM: 96, TempoVaries: true}}})
	if !got[0].TempoVaries || got[0].TempoBPM != 96 {
		t.Fatalf("tempo that varies = %+v", got[0])
	}
}

func TestLearnProgress_CountsThisFolderAndNeverPassesTheTotal(t *testing.T) {
	var snapshots []folderagent.Learning
	p := &learnProgress{total: 7, report: func(l folderagent.Learning) { snapshots = append(snapshots, l) }}
	// Five of the seven need reading; the other two count as done.
	p.note(projectlibrary.FillProgress{Row: "Night Drive", Done: 1, Total: 5, Filled: 1, Filler: "App Assistant"})
	p.note(projectlibrary.FillProgress{Row: "Closer", Done: 5, Total: 5, Filled: 4})
	// A folder that gained songs since the card counted them never passes it.
	p.note(projectlibrary.FillProgress{Row: "Bridge", Done: 9, Total: 9, Filled: 9})
	want := []folderagent.Learning{
		{Status: folderagent.LearningRunning, Total: 7, Done: 3, Read: 3, Song: "Night Drive", Reader: "App Assistant"},
		{Status: folderagent.LearningRunning, Total: 7, Done: 7, Read: 6, Song: "Closer", Reader: "App Assistant"},
		{Status: folderagent.LearningRunning, Total: 7, Done: 7, Read: 7, Song: "Bridge", Reader: "App Assistant"},
	}
	if !reflect.DeepEqual(snapshots, want) {
		t.Fatalf("snapshots = %+v", snapshots)
	}
}

func TestLearnProgress_AStoppedFillKeepsWhatWasRead(t *testing.T) {
	p := &learnProgress{total: 7}
	p.note(projectlibrary.FillProgress{Row: "A", Done: 5, Total: 7, Filled: 2})
	p.hold(2, 1)
	got := p.end(projectlibrary.FillRequest{State: projectlibrary.FillStopped, Reason: projectlibrary.FillTimeLimit, FillerName: "App Assistant"})
	if got.Status != folderagent.LearningStopped || got.Reason != folderagent.LearningReasonTimeLimit || got.Read != 2 || got.Empty != 1 || got.Done != 5 ||
		got.Song != "" || got.Reader != "App Assistant" {
		t.Fatalf("stopped = %+v", got)
	}
}

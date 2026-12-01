package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A scan, then the fill the Home's owner asks for, as one step: for the tests
// about what the library does with the facts a fill saves.

type installedList []plugin.InstalledPlugin

func (l installedList) List() ([]plugin.InstalledPlugin, error) { return l, nil }

// fakeAssistantChat answers each call with the next scripted response and
// records every request.
type fakeAssistantChat struct {
	mu        sync.Mutex
	responses []*llm.ChatResponse
	requests  []llm.ChatRequest
	// alwaysCalls makes every call the scripted responses do not cover call the
	// tool, for tests about what the library does with the facts a fill saves.
	alwaysCalls bool
}

func (f *fakeAssistantChat) chat(_ context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, request)
	if len(f.responses) == 0 {
		if f.alwaysCalls {
			return fills(""), nil
		}
		return &llm.ChatResponse{Content: "done", Usage: llm.Usage{TotalTokens: 100}}, nil
	}
	next := f.responses[0]
	f.responses = f.responses[1:]
	return next, nil
}

func saysNothing() *llm.ChatResponse {
	return &llm.ChatResponse{Content: "I will look.", Usage: llm.Usage{TotalTokens: 500}}
}

// steadyFiller answers every file with the same details.
func steadyFiller(_ context.Context, _ plugin.InstalledPlugin, input json.RawMessage) (json.RawMessage, error) {
	var in fillInput
	if err := json.Unmarshal(input, &in); err != nil {
		return nil, err
	}
	var parts []string
	for _, file := range in.Files {
		parts = append(parts, fmt.Sprintf(`{"id":%d,"result":"read","cells":{"tempo_bpm":120,"length_seconds":60,"track_count":4}}`, file.ID))
	}
	return json.RawMessage(`{"schema_version":1,"files":[` + strings.Join(parts, ",") + `]}`), nil
}

type readFixture struct {
	r         *Roots
	scope     Scope
	root      Root
	chat      *fakeAssistantChat
	runner    *FillRunner
	published *factsAtPublish
	file      workspace.Store
	tree      musicTree
	saved     time.Time // when factsMusicTree saved the fixture's projects
}

// fixtureOptions says how newReadFixtureWith differs from newReadFixture.
type fixtureOptions struct {
	// filler replaces steadyFiller (a file-parsing stand-in, say).
	filler FillCaller
	// noConsent leaves the Home without a song-details consent.
	noConsent bool
}

func newReadFixture(t *testing.T) *readFixture { return newReadFixtureWith(t, fixtureOptions{}) }

func newReadFixtureWith(t *testing.T, options fixtureOptions) *readFixture {
	t.Helper()
	r, scope, file, tree, root := connectedMusicRoot(t)
	saved := factsMusicTree(t, tree)
	f := wireReadFixture(t, r, scope, file, root, options)
	f.tree, f.saved = tree, saved
	return f
}

// wireReadFixture gives a connected root a fill whose assistant, model and filler
// are fakes. A fixture for any root can use it, not only the music tree's.
func wireReadFixture(t *testing.T, r *Roots, scope Scope, file workspace.Store, root Root, options fixtureOptions) *readFixture {
	t.Helper()
	if !options.noConsent {
		grantSongDetails(t, file, scope)
	}
	f := &readFixture{r: r, scope: scope, root: root, chat: &fakeAssistantChat{alwaysCalls: true}, file: file}
	filler := options.filler
	if filler == nil {
		filler = steadyFiller
	}
	f.published = &factsAtPublish{store: r.library, scope: scope}
	r.library.WithEventBus(f.published)
	sheet := fixtureSheet()
	r.library.WithInstalledPlugins(installedList{fillerPlugin(reviewedPluginID(t), scope, sheet.IDs(), "reaper")})
	f.runner = NewFillRunner(r, FillHost{
		Sheet: func(Scope) *homesheet.Declaration { return sheet },
		Team: func(Scope) (FillTeam, bool) {
			return FillTeam{PluginID: reviewedPluginID(t), BlueprintID: "song", Label: "App Assistant", Skills: []string{"fill-skill"}}, true
		},
		Assistant: func(string, FillTeam) (string, string) { return "App Assistant", "" },
		Model: func(context.Context, string, string) (ManagerChat, string, error) {
			return f.chat.chat, "test-model", nil
		},
		Skill: func(string, string) (string, bool) { return "Read the files.", true },
		Call:  filler,
	})
	return f
}

// waitEvents waits until n scan events have been published in all.
func (f *readFixture) waitEvents(t *testing.T, n int) []bool {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if events := f.published.all(); len(events) >= n {
			return events
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("the scan's event was not published (%d of %d)", len(f.published.all()), n)
	return nil
}

// list commits a scan of the fixture's root and waits for its event.
func (f *readFixture) list(t *testing.T, key string) Scan {
	t.Helper()
	before := len(f.published.all())
	scan := scanRoot(t, f.r, f.scope, f.root.ID, key)
	f.waitEvents(t, before+1)
	return scan
}

// scan is a scan and then the owner's fill of what needs it. A Home that did not
// consent has none, which is not a failure here.
func (f *readFixture) scan(t *testing.T, key string) Scan {
	t.Helper()
	scan := f.list(t, key)
	if _, err := f.runner.RequestAndWait(context.Background(), f.scope,
		FillAsk{StartedBy: FillByOwner, RequestKey: "fill-" + key}); err != nil && !errors.Is(err, ErrFillRefused) {
		t.Fatal(err)
	}
	return scan
}

// The saved facts of ONE song, found by the workspace linked to it, and nothing
// once song details are off.
func TestLearnedSongForWorkspace(t *testing.T) {
	f := newReadFixture(t)
	f.scan(t, "for-workspace")

	// Link two songs to their own workspaces, as opening them does.
	doc, err := f.r.library.Read(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	link := func(relative, workspaceID string) {
		t.Helper()
		entry, _, ok := observationAt(doc, f.root.ID, relative)
		if !ok {
			t.Fatalf("no entry for %q", relative)
		}
		current, _ := f.r.library.Read(f.scope)
		_, _, err := f.r.library.mutateWithHomePolicy(f.scope, current.Revision,
			operation{key: "test-link:" + workspaceID, action: "test_link", digest: proposalRunOpDigest(f.scope, workspaceID)}, nil,
			func(d *Document) (string, error) {
				for i := range d.Entries {
					if d.Entries[i].ID == entry.ID {
						d.Entries[i].Link = &ExactLink{WorkspaceID: workspaceID, LinkID: "link-" + workspaceID, Revision: 1}
					}
				}
				return entry.ID, nil
			})
		if err != nil {
			t.Fatal(err)
		}
	}
	link("Single", "ws-single")
	link("Alternates", "ws-alternates")

	song, ok, err := f.r.library.LearnedSongForWorkspace(f.scope, "ws-single")
	if err != nil || !ok || song.Name != "Single" || song.Facts == nil || song.Facts.TempoBPM != 120 || song.Facts.TrackCount != 4 {
		t.Fatalf("song = %+v ok=%v err=%v", song, ok, err)
	}
	// Names only under a consent that covers them: the numbers-only consent has none.
	if song.Names != nil && (len(song.Names.Tracks) > 0 || len(song.Names.Markers) > 0) {
		t.Fatalf("names under a numbers-only consent: %+v", song.Names)
	}
	// Another workspace gets its own song, never this one's.
	other, ok, _ := f.r.library.LearnedSongForWorkspace(f.scope, "ws-alternates")
	if !ok || other.Name != "Alternates" || other.Name == song.Name {
		t.Fatalf("other song = %+v ok=%v", other, ok)
	}
	// A workspace no song is linked to, or no workspace at all.
	for _, id := range []string{"ws-nowhere", "", "  "} {
		if got, ok, err := f.r.library.LearnedSongForWorkspace(f.scope, id); ok || err != nil || got.Name != "" {
			t.Fatalf("%q = %+v ok=%v err=%v", id, got, ok, err)
		}
	}
	// Song details off, and the next ask has nothing.
	switchSongDetailsOff(t, f.r.library.workspaces, f.scope)
	if got, ok, err := f.r.library.LearnedSongForWorkspace(f.scope, "ws-single"); ok || err != nil || got.Name != "" {
		t.Fatalf("after song details went off = %+v ok=%v err=%v", got, ok, err)
	}
}

// The folder's agent is given what a fill saved, through the same listing it
// always used: nothing in that path knows who read the file.
func TestWhatAFillSavedIsWhatTheFolderAgentIsGiven(t *testing.T) {
	f := newReadFixture(t)
	f.scan(t, "agent-facts")
	songs, err := f.r.library.LearnedSongsInRoot(f.scope, f.root.ID)
	if err != nil {
		t.Fatal(err)
	}
	byName, withFacts := map[string]LearnedSong{}, 0
	for _, song := range songs {
		byName[song.Name] = song
		if song.Facts != nil {
			withFacts++
		}
	}
	if withFacts != 2 {
		t.Fatalf("the folder agent is given facts for %d of %+v, want the 2 the plugin read", withFacts, songs)
	}
	single := byName["Single"]
	if single.NotRead != "" || single.Facts == nil || single.Facts.TempoBPM != 120 || single.Facts.TrackCount != 4 {
		t.Fatalf("Single = %+v", single)
	}
	if other := byName["Alternates"]; other.NotRead != "" || other.Facts == nil {
		t.Fatalf("Alternates = %+v", other)
	}
	// Song details off: the next ask has nothing, as for any other reader.
	switchSongDetailsOff(t, f.r.library.workspaces, f.scope)
	if songs, err := f.r.library.LearnedSongsInRoot(f.scope, f.root.ID); err != nil || len(songs) != 0 {
		t.Fatalf("after song details went off the folder agent is given %d songs (%v)", len(songs), err)
	}
}

// A scan reads nothing inside a file and is announced at once, unless a caller
// holds its scans' announcements.
func TestAScanReadsNothingAndItsAnnouncementCanBeHeld(t *testing.T) {
	f := newReadFixture(t)
	f.list(t, "listing")
	if events := f.published.all(); len(events) != 1 || events[0] || storedFacts(t, f.file, f.scope) != 0 || len(f.chat.requests) != 0 {
		t.Fatalf("events %v, facts %d, model calls %d", f.published.all(), storedFacts(t, f.file, f.scope), len(f.chat.requests))
	}
	commit := func(ctx context.Context, key string) {
		t.Helper()
		doc, _ := f.r.library.Read(f.scope)
		review, err := f.r.ReviewScan(f.scope, f.root.ID, doc.Revision)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := f.r.CommitScan(ctx, f.scope, f.root.ID, review.Token, key); err != nil {
			t.Fatal(err)
		}
	}
	held, release := HoldScanEvents(context.Background())
	commit(held, "held-1")
	commit(held, "held-2")
	time.Sleep(50 * time.Millisecond)
	if events := f.published.all(); len(events) != 1 {
		t.Fatalf("held announcements were published: %v", events)
	}
	release()
	release()
	f.waitEvents(t, 3)
	commit(held, "after-release")
	if events := f.waitEvents(t, 4); len(events) != 4 {
		t.Fatalf("events = %v", events)
	}
	if path := filepath.Join(f.tree.single, "Song.rpp"); fileDigest(t, path) == [32]byte{} {
		t.Fatal(path)
	}
}

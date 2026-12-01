package server

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// folderAgentLearnLibrary is the Home library the reading of the songs needs:
// the listings, and the root they list.
type folderAgentLearnLibrary interface {
	folderAgentLibrary
	PortfolioLibraryState(ownerUserID, homeID, folder string) (sessionhttp.PortfolioLibraryState, error)
	FolderAgentSongs(ownerUserID, homeID, rootID string) ([]projectlibrary.LearnedSong, error)
}

// folderAgentFiller is the part of the library's fill runner "Learn them" uses.
type folderAgentFiller interface {
	Offered(scope projectlibrary.Scope) bool
	RequestAndWait(ctx context.Context, scope projectlibrary.Scope, ask projectlibrary.FillAsk) (projectlibrary.FillRequest, error)
}

// folderAgentSongs is the folder agent's side of the Home's song-details
// consent and of reading the songs under it (folderagent.Songs).
//
// The consent is the Home's, and a fill is the only thing that has a project file
// opened: none without an active consent, at the start, around every call and when
// it saves. This type grants the consent for the owner's "Learn them" and asks for
// the fill; it never reads a file itself.
type folderAgentSongs struct {
	consents *workspace.SongDetailsConsents
	store    interface {
		Get(id string) (*workspace.Workspace, error)
	}
	anchor func(workspaceID string) (string, error)
	// library is resolved when used: the session handler may not exist yet when
	// the folder agent is wired.
	library func() folderAgentLearnLibrary
	// fills is the Home's fill runner, resolved when used; nil when there is none.
	fills func() folderAgentFiller
	// installed lists the installed plugins, for naming the one that reads.
	installed func() ([]plugin.InstalledPlugin, error)
	token     func() string
}

func newFolderAgentSongs(b *ServerBuilder) folderAgentSongs {
	return folderAgentSongs{
		consents: workspace.NewSongDetailsConsents(b.workspaceStore),
		store:    b.workspaceStore,
		anchor:   folderAgentWorkspaces{builder: b}.AnchorRoot,
		library: func() folderAgentLearnLibrary {
			if b.sessionHandler == nil {
				return nil
			}
			return b.sessionHandler
		},
		fills: func() folderAgentFiller {
			if runner := b.sessionHandler.FillRunner(); runner != nil {
				return runner
			}
			return nil
		},
		installed: func() ([]plugin.InstalledPlugin, error) {
			if b.pluginHandler == nil {
				return nil, nil
			}
			return b.pluginHandler.Manager().List()
		},
		token: func() string { return strconv.FormatInt(time.Now().UnixNano(), 36) },
	}
}

// ReaderName is the app plugin that reads the songs, as the reviewed list names
// it, for the offer's words; "" when no installed plugin reads them.
func (f folderAgentSongs) ReaderName() string {
	if f.installed == nil {
		return ""
	}
	installed, err := f.installed()
	if err != nil {
		return ""
	}
	return projectlibrary.ReaderDisplayName(installed)
}

// ReaderFor says whether an installed app plugin reads a project format, and
// for a reviewed plugin that is installed without a reader, its name, so the
// offer's place can say "Update <plugin> to read the songs" and never stay
// blank. The host reads no project file itself, so with the installed plugins
// unknown nothing counts as readable.
func (f folderAgentSongs) ReaderFor(format string) (string, string) {
	if f.installed == nil {
		return "none", ""
	}
	installed, err := f.installed()
	if err != nil {
		return "none", ""
	}
	return projectlibrary.ReaderFor(installed, format)
}

// Consent is the Home's song-details state and whether it reaches names.
func (f folderAgentSongs) Consent(_ context.Context, _, _, homeID string) (string, bool, error) {
	return f.consents.ReadScope(homeID)
}

// Grant records the consent for "Learn them", at names scope: the offer's words
// say tempo, length, track count, track names, markers and regions, so the
// consent covers all of them (a Home that already holds a numbers consent is
// widened, as a new and broader grant). It refuses when the folder's workspace is
// not inside that Home, and when the Home's switch is off: only the Home's own
// switch turns reading back on.
func (f folderAgentSongs) Grant(_ context.Context, _, workspaceID, homeID string) error {
	if f.store == nil {
		return folderagent.ErrUnavailable
	}
	ws, err := f.store.Get(workspaceID)
	if err != nil || ws == nil || homeID == "" || ws.ParentID != homeID {
		return folderagent.ErrWrongState
	}
	err = f.consents.GrantScope(homeID, workspace.SongDetailsConsentLearnSongs, "folder-agent:"+workspaceID, workspace.SongDetailsScopeNames)
	if errors.Is(err, workspace.ErrSongDetailsConsentRevoked) {
		return folderagent.ErrWrongState
	}
	return err
}

// Learn is "Learn them" and "Try again" (docs/architecture/home-sheet.md): one fill
// request for every row of the Home that needs it, with nothing listed again. Done
// and Read are this folder's. Without an active consent, or in a Home nothing
// installed fills, it ends stopped; what was read stays read.
func (f folderAgentSongs) Learn(ctx context.Context, rec folderagent.Record, homeID string, total int, report func(folderagent.Learning)) folderagent.Learning {
	progress := &learnProgress{total: total, report: report}
	library := f.library()
	if library == nil || f.anchor == nil || f.fills == nil || f.store == nil {
		return progress.stop("")
	}
	if state, _, err := f.consents.ReadScope(homeID); err != nil || state != workspace.SongDetailsOn {
		return progress.stop("")
	}
	folder, err := f.anchor(rec.WorkspaceID)
	if err != nil {
		return progress.stop("")
	}
	state, err := library.PortfolioLibraryState(rec.OwnerUserID, homeID, folder)
	if err != nil || state.RootID == "" {
		return progress.stop("")
	}
	runner := f.fills()
	home, err := f.store.Get(homeID)
	if runner == nil || err != nil || home == nil {
		return progress.stop("")
	}
	scope, ok := projectlibrary.HomeScope(home)
	if !ok {
		return progress.stop("")
	}
	if !runner.Offered(scope) {
		return progress.stop(f.notOffered())
	}
	request, err := runner.RequestAndWait(ctx, scope, projectlibrary.FillAsk{StartedBy: projectlibrary.FillByOwner,
		RequestKey: "folder-agent-" + rec.WorkspaceID + "-learn-" + f.token(), Progress: func(p projectlibrary.FillProgress) {
			if p.RootID == state.RootID {
				progress.note(p)
			}
		}})
	if err != nil {
		logger.Warn("Folder agent could not ask for the songs to be filled in", logger.Fields{"workspace_id": rec.WorkspaceID, "error": err.Error()})
		return progress.stop("")
	}
	// What this folder now holds, whoever filled it: some of its songs may have
	// been filled before, or by a request already working.
	if songs, err := library.FolderAgentSongs(rec.OwnerUserID, homeID, state.RootID); err == nil {
		read, empty := 0, 0
		for _, song := range songs {
			if song.Names != nil && song.NotRead == "" {
				read++
			}
			if song.Empty() {
				empty++
			}
		}
		progress.hold(read, empty)
	}
	return progress.end(request)
}

// notOffered is why nothing installed can fill this Home: the app plugin that is
// installed needs its update, or there is none ("").
func (f folderAgentSongs) notOffered() string {
	if f.installed == nil {
		return ""
	}
	if installed, err := f.installed(); err == nil && projectlibrary.ReaderUpdateName(installed) != "" {
		return folderagent.LearningReasonPluginUpdate
	}
	return ""
}

// Facts is this folder's songs with what was learned from each, for the folder's
// own agent: the numbers, and the track names, markers and regions under a
// consent that covers them. It gives nothing unless the Home's consent is on, and
// only the folder agent's own turns call it (no route, no tool of the Manager's).
func (f folderAgentSongs) Facts(_ context.Context, rec folderagent.Record, homeID string) ([]folderlook.Song, error) {
	library := f.library()
	if library == nil || f.anchor == nil {
		return nil, folderagent.ErrUnavailable
	}
	if state, _, err := f.consents.ReadScope(homeID); err != nil || state != workspace.SongDetailsOn {
		return nil, nil
	}
	folder, err := f.anchor(rec.WorkspaceID)
	if err != nil {
		return nil, err
	}
	state, err := library.PortfolioLibraryState(rec.OwnerUserID, homeID, folder)
	if err != nil {
		return nil, err
	}
	if state.RootID == "" {
		return nil, errors.New("the folder is not a root of the library")
	}
	songs, err := library.FolderAgentSongs(rec.OwnerUserID, homeID, state.RootID)
	if err != nil {
		return nil, err
	}
	return learnedSongs(songs), nil
}

// learnedSongs turns the library's songs into what a model turn is given.
func learnedSongs(in []projectlibrary.LearnedSong) []folderlook.Song {
	out := make([]folderlook.Song, 0, len(in))
	for _, song := range in {
		turn := folderlook.Song{Name: song.Name, NotRead: song.NotRead}
		if song.Facts != nil {
			turn.TempoBPM, turn.TempoVaries = song.Facts.TempoBPM, song.Facts.TempoVaries
			turn.LengthSeconds, turn.TrackCount = song.Facts.LengthSeconds, song.Facts.TrackCount
		}
		if song.Names != nil {
			turn.Tracks, turn.TracksLeftOut = append([]string(nil), song.Names.Tracks...), song.Names.TracksLeftOut
			turn.MarkersLeftOut = song.Names.MarkersLeftOut
			for _, m := range song.Names.Markers {
				turn.Markers = append(turn.Markers, folderlook.SongMarker{Name: m.Name, At: m.At, End: m.End})
			}
		}
		out = append(out, turn)
	}
	return out
}

// learnProgress is how far a fill has got in one folder, in the card's words. It is
// called from inside the fill, so it only notes and reports (the report itself
// never blocks).
type learnProgress struct {
	mu         sync.Mutex
	total      int
	report     func(folderagent.Learning)
	done, read int
	// empty is how many of the read songs held nothing, known once it has ended.
	empty int
	song  string
	// reader is the app assistant that fills.
	reader string
}

// note takes a running fill's progress in this folder. The songs the fill does
// not need to read count as already done.
func (p *learnProgress) note(fp projectlibrary.FillProgress) {
	p.mu.Lock()
	before := max(p.total-fp.Total, 0)
	p.done, p.read, p.song = before+fp.Done, before+fp.Filled, fp.Row
	if fp.Filler != "" {
		p.reader = fp.Filler
	}
	snapshot := p.snapshotLocked(folderagent.LearningRunning)
	p.mu.Unlock()
	if p.report != nil {
		p.report(snapshot)
	}
}

// hold records how many of the folder's songs are read now, and how many of those
// held nothing.
func (p *learnProgress) hold(read, empty int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.read, p.empty = read, empty
}

func (p *learnProgress) snapshotLocked(status string) folderagent.Learning {
	return folderagent.Learning{Status: status, Total: p.total, Done: min(p.total, p.done), Read: min(p.total, p.read),
		Empty: min(p.total, p.empty), Song: p.song, Reader: p.reader}
}

// end is how a fill ended: one some rows of which failed is done, as any reading
// that could not read a song is.
func (p *learnProgress) end(request projectlibrary.FillRequest) folderagent.Learning {
	p.mu.Lock()
	if request.FillerName != "" {
		p.reader = request.FillerName
	}
	p.mu.Unlock()
	if request.State != projectlibrary.FillCompleted {
		return p.stop(request.Reason)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	l := p.snapshotLocked(folderagent.LearningDone)
	l.Song, l.Done = "", p.total
	return l
}

// stop ends the reading with its reason (a folderagent.LearningReason* code, which
// are the library's fill reasons), or none.
func (p *learnProgress) stop(reason string) folderagent.Learning {
	p.mu.Lock()
	defer p.mu.Unlock()
	l := p.snapshotLocked(folderagent.LearningStopped)
	l.Song, l.Reason = "", reason
	return l
}

package projectlibrary

import (
	"errors"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The rules of the facts a Home saves about a song's dated file: the grant they
// are read under, when they are still wanted, and where they may attach. A fill
// (sheet_run.go) is the only thing that reads a file; sheet_columns.go saves what
// it read.

// songFactsTarget is one song's dated file.
type songFactsTarget struct {
	Relative       string      `json:"relative_folder"`
	FolderIdentity string      `json:"folder_identity"`
	Format         string      `json:"format"`
	File           FactsSource `json:"file"`
}

// songFactsRead is one file that was read, with what it gave. Empty facts mean
// the content gave none; the file is not read again until it changes. Names are
// set only for a read made under a consent that covers names.
type songFactsRead struct {
	songFactsTarget
	Facts SongFacts  `json:"facts"`
	Names *SongNames `json:"names,omitempty"`
	// NotRead says why the file gave nothing (NotReadTooLarge, NotReadUnreadable):
	// it is recorded, with the file's identity, so the same unchanged file is not
	// read again.
	NotRead string `json:"not_read,omitempty"`
	// Other says the file is one of the song's other project files, not the one
	// that dates it: its numbers are kept beside the song's own, without names.
	Other bool `json:"other,omitempty"`
}

// songFactsGrant is what the Home's consent lets a fill read right now: the
// three numbers under any active consent, and track names, markers and regions
// only when the consent also covers names. It is the one value every read goes
// through: the fill takes it from the Home, what it asks for is chosen from it,
// and every later check compares the Home's live grant with it.
type songFactsGrant struct {
	grantedAt time.Time
	names     bool
}

// songFactsGrantOf is the grant a Home's state gives, and false when the Home
// holds no active consent (nothing is then read or written).
func songFactsGrantOf(state *workspace.AssistantProgramState) (songFactsGrant, bool) {
	consent := state.GetSongDetailsConsent()
	if !consent.Active() {
		return songFactsGrant{}, false
	}
	return songFactsGrant{grantedAt: consent.GrantedAt, names: consent.CoversNames()}, true
}

// covers requires the same grant, not just the same scope: switching off and
// back on can restore exactly the same permissions while a call is in flight.
func (g songFactsGrant) covers(other songFactsGrant) bool {
	return g.grantedAt.Equal(other.grantedAt) && (!other.names || g.names)
}

// activeIn checks a captured grant against the Home at a read or write boundary.
func (g songFactsGrant) activeIn(state *workspace.AssistantProgramState) bool {
	live, ok := songFactsGrantOf(state)
	return ok && live.covers(g)
}

// factsWanted says a song's stored facts still need reading under a grant: it has
// none, or it was read under numbers only and the grant now covers names. A song
// that was not read is never read again for this (the same unchanged file gives
// the same).
func factsWanted(f *ObservedFacts, names bool) bool {
	if f == nil {
		return true
	}
	return names && f.Names == nil && f.NotRead == ""
}

// songFactsName is the name a progress report gives a song: its folder's name,
// or, for a song kept directly in the root, its file's name without extension.
func songFactsName(target songFactsTarget) string {
	name := path.Base(target.Relative)
	if target.Relative == "" || name == "." || name == "/" {
		name = strings.TrimSuffix(path.Base(target.File.File), path.Ext(target.File.File))
	}
	return name
}

// factsCanAttach says facts read from file belong on this observation: a usable
// source of a facts-declaring format whose listing named that file and dated
// the song by it.
func factsCanAttach(o Observation, file FactsSource) bool {
	return factsFile(o.Format, file.File) && (o.Availability == "available" || o.Availability == "ambiguous") &&
		slices.Contains(o.Alternates, file.File) && o.FileModifiedAt.Equal(file.ModifiedAt)
}

// otherFactsCanAttach says numbers read from file belong beside this
// observation's own: a usable source of a facts-declaring format whose listing
// named that file, saved no later than the file that dates the song, and not the
// file the song's own facts came from.
func otherFactsCanAttach(o Observation, file FactsSource) bool {
	return factsFile(o.Format, file.File) && (o.Availability == "available" || o.Availability == "ambiguous") &&
		slices.Contains(o.Alternates, file.File) && !o.FileModifiedAt.IsZero() && !file.ModifiedAt.After(o.FileModifiedAt) &&
		(o.Facts == nil || o.Facts.ReadFrom.File != file.File)
}

// keepOtherFacts puts one other file's read beside the observation's own facts
// and says whether it changed anything. The same file's record stays as it is;
// an older record of that name is replaced; a new name is kept while there is
// room.
func keepOtherFacts(o *Observation, read songFactsRead) bool {
	kept := FileFacts{SongFacts: read.Facts, NotRead: read.NotRead, ReadFrom: read.File}
	for i, held := range o.OtherFacts {
		if held.ReadFrom.File != read.File.File {
			continue
		}
		if held.ReadFrom.sameFile(read.File) {
			return false
		}
		o.OtherFacts[i] = kept
		return true
	}
	if len(o.OtherFacts) >= maxOtherFileFacts {
		return false
	}
	o.OtherFacts = append(o.OtherFacts, kept)
	return true
}

// songFactsAuthorityNoGate is the read's authority: the root is still the
// connected one, and the Home's consent is still active and still covers what the
// fill began with (names, if it is reading names). The caller holds the root
// gate. A consent switched off, or narrowed, during a fill stops it here, before
// a batch is read and again before it is kept.
func (r *Roots) songFactsAuthorityNoGate(scope Scope, root Root, grant songFactsGrant) bool {
	live, state, err := r.verifyConnectedRootStateNoGate(scope, root.ID)
	if err != nil || live.Revision != root.Revision || live.Path != root.Path || live.FileIdentity != root.FileIdentity {
		return false
	}
	return grant.activeIn(state)
}

var errNoFactsChange = errors.New("project library song facts unchanged")

// attachWanted says a read may replace what a song's observation holds. A read
// with facts follows factsWanted. A read that records a refusal replaces nothing
// but the empty record an older build kept for a file that gave no facts (which
// is what a names consent would otherwise read again on every scan).
func attachWanted(stored *ObservedFacts, read songFactsRead) bool {
	if read.NotRead != "" {
		return stored == nil || (stored.NotRead == "" && stored.empty() && stored.Names == nil)
	}
	return factsWanted(stored, read.Names != nil)
}

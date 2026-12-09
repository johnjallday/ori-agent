package sessionhttp

import (
	"context"
	"sort"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Base's lead asks once whether to learn the songs (lead-asks-to-learn): on
// the Map's "N songs found" card, or from its chip when that card is closed. The
// question is the Base's own offer (the summary's fill_offer), put to the owner
// by the lead; Learn them is the offer's own grant and fill, and Not now only
// stops the lead asking (SongDetailsOfferDismissedAt). It is never a consent
// state of its own.

// libraryFillQuestion is that question, or nil once the owner said Not now, or
// when the Base has no offer (it was asked, is read-only, or nothing installed
// fills its songs).
type libraryFillQuestion struct {
	// Rows is how many songs the fill would fill in: the offer's own count.
	Rows int `json:"rows"`
	// ReaderName is the reviewed app plugin that reads the files, for the
	// switch's question; "" when the reviewed list names none.
	ReaderName string `json:"reader_name,omitempty"`
	// NotRead are the songs of a format no installed plugin reads, by the
	// application the host's tool table names (Name "" for a format it names
	// none), most first.
	NotRead []libraryFormatCount `json:"not_read,omitempty"`
	// Lead is the Base's lead, who asks: its entry agent, with the role and
	// appearance its face is drawn from. Nil when the Base has none, it is
	// gone, or it is paused: a missing or paused lead asks nothing from its
	// chip, and the card asks in the offer's own words.
	Lead *libraryLeadView `json:"lead,omitempty"`
}

type libraryFormatCount struct {
	Name  string `json:"name,omitempty"`
	Count int    `json:"count"`
}

type libraryLeadView struct {
	Name       string                 `json:"name"`
	Role       string                 `json:"role,omitempty"`
	Appearance *types.AgentAppearance `json:"appearance,omitempty"`
}

// libraryLead is the Base's entry agent as the question shows it, or nil when it
// has none, the agent is gone, or it is paused.
func (h *Handler) libraryLead(home *workspace.Workspace) *libraryLeadView {
	name := strings.TrimSpace(home.EntryAgentName())
	if name == "" || h.agentStore == nil {
		return nil
	}
	ag, ok := h.agentStore.GetAgent(name)
	if !ok || ag == nil || ag.Status == types.AgentStatusDisabled {
		return nil
	}
	return &libraryLeadView{Name: name, Role: string(ag.Role), Appearance: ag.Appearance}
}

// libraryFillQuestion is the lead's question for a Base whose offer stands, or
// nil once the owner put it away.
func (h *Handler) libraryFillQuestion(ctx context.Context, home *workspace.Workspace, offer *projectlibrary.FillOffer) *libraryFillQuestion {
	if offer == nil || offer.Rows <= 0 || home == nil {
		return nil
	}
	if state := home.GetAssistantProgramState(); state == nil || state.SongDetailsOfferDismissedAt != nil {
		return nil
	}
	// A folder fed into this Base asks in its own words, or was answered: one
	// question per Base.
	if h.folderSongsAsked != nil && h.folderSongsAsked(ctx, home.ID) {
		return nil
	}
	question := &libraryFillQuestion{Rows: offer.Rows, ReaderName: h.librarySongDetailsFor(home).ReaderName, Lead: h.libraryLead(home)}
	byName := map[string]int{}
	for format, count := range offer.Uncovered {
		if count > 0 {
			byName[folderdigest.ProjectFormatAppName(format)] += count
		}
	}
	for name, count := range byName {
		question.NotRead = append(question.NotRead, libraryFormatCount{Name: name, Count: count})
	}
	sort.Slice(question.NotRead, func(i, j int) bool {
		a, b := question.NotRead[i], question.NotRead[j]
		// Named formats first, then most first, then by name; "other" last.
		if (a.Name == "") != (b.Name == "") {
			return b.Name == ""
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return a.Name < b.Name
	})
	return question
}

// libraryLearnedRanges is the host's line of what a fill learned, across the
// Base's connected song folders: "6–24 tracks, 84–128 BPM", the same line the
// folder agent's card ends on. Empty when no song gave a number or the Base's
// details are off.
func (h *Handler) libraryLearnedRanges(scope projectlibrary.Scope) string {
	store := h.assistantLibraryStore()
	doc, err := store.Read(scope)
	if err != nil {
		return ""
	}
	inactive := h.inactiveRoots(scope.HomeID)
	var songs []folderlook.Song
	for _, root := range doc.Roots {
		if root.RevokedAt != nil || inactive[root.ID] {
			continue
		}
		learned, err := store.LearnedSongsInRoot(scope, root.ID)
		if err != nil {
			return ""
		}
		for _, song := range learned {
			ranged := folderlook.Song{Name: song.Name, NotRead: song.NotRead}
			if song.Facts != nil {
				ranged.TempoBPM, ranged.TrackCount = song.Facts.TempoBPM, song.Facts.TrackCount
			}
			songs = append(songs, ranged)
		}
	}
	return folderlook.SongRanges(songs)
}

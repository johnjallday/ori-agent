package projectlibrary

import (
	"path/filepath"
	"strconv"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// MapMoveOffer is separate from activation and staffing. Only a linked leaf
// directly in this Home can be offered; never rearrange a custom hierarchy.
type MapMoveOffer struct {
	Group                                       projectconnection.MapGroupOption `json:"group"`
	Review                                      string                           `json:"review"`
	WorkspaceID                                 string                           `json:"workspace_id"`
	witness                                     workspace.ReviewedSongMove
	folder, section, label, earlierCreateReview string
}

func (a *ActivationInspector) existingMapMove(scope Scope, doc Document, state *workspace.AssistantProgramState, entry *Entry) *MapMoveOffer {
	if entry == nil || entry.Link == nil {
		return nil
	}
	home, err := a.library.workspaces.Get(scope.HomeID)
	if err != nil || !a.library.providerWritable(scope, home) {
		return nil
	}
	song, ref, _, exact, err := a.library.exactLinkedChild(scope, state, entry.Link.WorkspaceID)
	if err != nil || exact != *entry.Link || song.ParentID != scope.HomeID || !a.library.matchesCatalogProject(scope, song, exact) {
		return nil
	}
	if _, _, active := workspace.OpenTicket(song); active {
		return nil
	}
	roots := map[string]Root{}
	inactive := map[string]bool{}
	for _, r := range doc.Roots {
		roots[r.ID] = r
	}
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	obs := uniqueFolderSource(*entry, roots, inactive, "")
	section := sourceSection(obs, roots, doc.readingIndex())
	if section == nil || !workspace.SameFolder(ref.Path, filepath.Join(roots[obs.RootID].Path, obs.RelativeFolder)) {
		return nil
	}
	options, err := projectconnection.MapGroupOptions(a.owners, scope.HomeID, scope.OwnerUserID, ref.Path, section.ID, section.Label)
	if err != nil {
		return nil
	}
	for _, g := range options {
		if g.Match && !g.Promote {
			witness := workspace.ReviewedSongMove{Home: scope.HomeID, Owner: scope.OwnerUserID, Song: song.ID, Version: song.Version, Link: exact.LinkID, LinkRevision: exact.Revision}
			digest := func(key string) string {
				return proposalRunOpDigest(scope, "map-move", song.ID, song.Name, entry.ID, strconv.FormatInt(entry.Revision, 10), strconv.FormatInt(song.Version, 10), exact.LinkID, strconv.FormatInt(exact.Revision, 10), key)
			}
			offer := &MapMoveOffer{Group: g, WorkspaceID: song.ID, Review: digest(g.Key), witness: witness, folder: ref.Path, section: section.ID, label: section.Label}
			if create := g.CreationChoice(); create != "" {
				offer.earlierCreateReview = digest(create)
			}
			return offer
		}
	}
	return nil
}

func (a *ActivationInspector) MoveReviewedSong(scope Scope, entryID, review string, placer *projectconnection.Service, mover projectconnection.ReviewedSongMover) ([]workspace.MovedWorkspace, error) {
	gate := rootAccessGate(scope)
	gate.RLock()
	defer gate.RUnlock()
	doc, state, err := a.library.readSnapshot(scope)
	if err != nil {
		return nil, err
	}
	offer := a.existingMapMove(scope, doc, state, sessionEntry(doc, entryID))
	if offer == nil || review == "" || (offer.Review != review && offer.earlierCreateReview != review) {
		return nil, ErrConflict
	}
	return placer.MoveSongIntoGroup(offer.witness, offer.folder, offer.section, offer.label, offer.Group.Key, mover)
}

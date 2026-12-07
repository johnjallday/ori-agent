package workspace

// ReviewedSongMove permits one exact existing library leaf to leave the top
// level of its own Home for a reviewed ordinary group inside that Home. It is
// deliberately not a relaxation of the generic drag/drop or healing rules.
type ReviewedSongMove struct {
	Owner, Home, Song, Group, GroupName, Link string
	Version, LinkRevision                     int64
}

func (m ReviewedSongMove) permits(lookup WorkspaceLookup, w *Workspace, parent string) bool {
	if w == nil || m.Owner == "" || w.OwnerUserID != m.Owner || w.ID != m.Song || w.ParentID != m.Home || w.Version != m.Version || w.Kind == "group" || w.AssistantProgramState != nil || w.Status == StatusTrashed || w.Status == StatusMissing || parent != m.Group || parent == m.Home || m.Home == "" || hasActiveTicket(w) {
		return false
	}
	l := w.AssistantProjectLink
	if l == nil || l.ID != m.Link || l.ID != AssistantProjectLinkID(m.Home, m.Song) || l.StateRevision != m.LinkRevision || l.StationWorkspaceID != m.Home || AssistantProjectLinkIsResource(l) {
		return false
	}
	owned := func(id string) (*Workspace, error) {
		group, err := lookup(id)
		if err != nil || group == nil || group.OwnerUserID != m.Owner {
			return nil, ErrAssistantProgramProtected
		}
		return group, nil
	}
	home, err := owned(m.Home)
	if err != nil || home.Kind != "group" || home.Status == StatusTrashed || home.Status == StatusMissing || home.AssistantProgramState == nil {
		return false
	}
	group, err := owned(parent)
	return err == nil && group.Name == m.GroupName && ParentInsideStation(owned, w.ID, parent, m.Home)
}

// MoveReviewedHomeSong rechecks the narrow exception in both stores. Ordinary
// moves, including generic attempts on this same song, keep their protection.
func (s *SyncStore) MoveReviewedHomeSong(m ReviewedSongMove) ([]MovedWorkspace, error) {
	return s.moveWorkspaceFolder(m.Song, m.Group, &m)
}

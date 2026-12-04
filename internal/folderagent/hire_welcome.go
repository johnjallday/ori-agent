package folderagent

// The lead's welcome after a hire that started looks (hire-starts-look PRD 28
// to 31). Ori writes the words; the welcome reads only which looks the hire
// started and whether one is still under way. A linked look never holds the
// welcome the way a fed folder's look does: the only hold here spans the hire
// request itself, from just before its role is saved until its looks' records
// exist, so a welcome is never written in that gap and then never rewritten.

import (
	"sort"
)

// HireLooks are the folders whose looks the hire that brought this lead
// started, oldest first, and whether any is still looking (or waiting its
// turn). None when the lead arrived any other way.
func (s *Service) HireLooks(owner, workspaceID, agent string) (folders []string, looking bool) {
	if s == nil || s.deps.Store == nil || owner == "" || agent == "" {
		return nil, false
	}
	var recs []*Record
	for _, link := range s.deps.Store.Links(workspaceID) {
		rec, err := s.deps.Store.ReadAt(RecordKey{WorkspaceID: workspaceID, Link: link})
		if err != nil || rec.StartedBy != StartedByHire || rec.OwnerUserID != owner || rec.AgentName != agent {
			continue
		}
		recs = append(recs, rec)
	}
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].CreatedAt.Before(recs[j].CreatedAt) })
	for _, rec := range recs {
		folders = append(folders, rec.FolderName)
		if rec.State == StateLooking {
			looking = true
		}
	}
	return folders, looking
}

// BeginHire holds the workspace's welcome while a hire that asked for the
// look saves its role and starts its looks. The returned end releases the
// hold (once) and wakes the welcome worker, which then writes the welcome
// with the looks in it.
func (s *Service) BeginHire(workspaceID string) (end func()) {
	if s == nil {
		return func() {}
	}
	s.mu.Lock()
	if s.hiring == nil {
		s.hiring = make(map[string]int)
	}
	s.hiring[workspaceID]++
	s.mu.Unlock()
	done := false
	return func() {
		if done {
			return
		}
		done = true
		s.mu.Lock()
		if s.hiring[workspaceID]--; s.hiring[workspaceID] <= 0 {
			delete(s.hiring, workspaceID)
		}
		s.mu.Unlock()
		if s.deps.Store != nil {
			s.deps.Store.notifyRelease(workspaceID)
		}
	}
}

// hiringNow says a hire that asked for the look is between its role save and
// its looks' records in this workspace.
func (s *Service) hiringNow(workspaceID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hiring[workspaceID] > 0
}

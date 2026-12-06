package folderagent

import (
	"errors"
	"os"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// MusicHomeFirst reports a folder that has an outstanding, owner-reviewed
// shape choice. A Home's map feed and already confirmed runs keep their flow.
func (s *Service) musicHomeFirst(rec *Record) bool {
	return s.deps.HomeFirst && rec != nil && (rec.State == StateReported || rec.State == StateKept) && rec.Setup == nil && !rec.InOriginHome && rec.OriginHomeID == "" && rec.Map != nil && rec.RootPolicy == folderlook.RootOrdinary && rec.Facts.Portfolio != nil && rec.Facts.Portfolio.HomeProviderKey == "music_project_management" && !premiseOwed(rec) && !premiseWithdrawn(rec)
}
func (s *Service) legacyHomeChoice(rec *Record, plan Plan) bool {
	if s.musicHomeFirst(rec) {
		for _, step := range plan.Steps {
			if step.Chosen && step.Kind == folderlook.StepHome {
				return true
			}
		}
	}
	return false
}

// HomeSource is a read of the recognized report, never a browser path. Only a
// current ordinary root with the physical identity captured by the walk qualifies.
func (s *Service) HomeSource(owner string, key RecordKey) (*Record, string, string, error) {
	rec, err := s.RecordAt(owner, key)
	if err != nil {
		return nil, "", "", err
	}
	if !s.musicHomeFirst(rec) {
		return nil, "", "", ErrWrongState
	}
	root, err := s.recordRoot(rec)
	if err != nil {
		return nil, "", "", err
	}
	entry, ok := rec.Map.Folder("")
	if !ok || entry.BranchWitness == "" {
		return nil, "", "", ErrWrongState
	}
	info, err := os.Lstat(root) // #nosec G304 G703 -- recordRoot resolves the host-owned link or anchor, not a request path.
	if err != nil || !info.IsDir() || diridentity.Of(info) != entry.BranchWitness {
		return nil, "", "", personalassistant.ErrFolderPlanChanged
	}
	return rec, root, entry.BranchWitness, nil
}

// FinishHomeChoice serializes the shape change with competing decisions on
// the same report. The callback must not enter the folder report store.
func (s *Service) FinishHomeChoice(owner string, key RecordKey, revision int, apply func() (*WorkspaceRef, error)) error {
	_, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.OwnerUserID != owner || r.Revision != revision || r.Setup != nil || (r.State != StateReported && r.State != StateKept) {
			return personalassistant.ErrFolderPlanChanged
		}
		home, err := apply()
		if err != nil {
			return err
		}
		if home == nil {
			return errors.New("missing Home receipt")
		}
		now := s.deps.Now().UTC()
		r.State = StateSetUp
		r.Setup = &Setup{Stage: r.Stage, Status: personalassistant.FolderSetupDone, StartedAt: now, FinishedAt: now, Receipt: &SetupReceipt{Home: home}}
		return nil
	})
	return err
}

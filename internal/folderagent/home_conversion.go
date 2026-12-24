package folderagent

import (
	"context"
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
	return s.homeSource(rec)
}

// HomeSourceWithYes is HomeSource read as if the first question had its Yes,
// for the one press that answers it and sets up the Base. It saves nothing.
func (s *Service) HomeSourceWithYes(owner string, key RecordKey) (*Record, string, string, error) {
	rec, err := s.RecordAt(owner, key)
	if err != nil {
		return nil, "", "", err
	}
	return s.homeSource(asIfConfirmed(rec))
}

// HomeFirstWithYes says whether this report's set-up is its own Set up Base,
// now or once its first question has its Yes.
func (s *Service) HomeFirstWithYes(owner string, key RecordKey) bool {
	rec, err := s.RecordAt(owner, key)
	return err == nil && s.musicHomeFirst(asIfConfirmed(rec))
}

func (s *Service) homeSource(rec *Record) (*Record, string, string, error) {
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

// releasedHomeView is the receipt of a report whose workspace became the Base
// itself. The Base releases the folder, so the report is no longer authority
// for anything: it can be read, and offers nothing to run.
func (s *Service) releasedHomeView(ctx context.Context, owner, id string) (View, bool) {
	rec, err := s.deps.Store.Read(id)
	if err != nil || rec.OwnerUserID != owner || !completed(rec) || rec.Setup.Receipt == nil ||
		rec.Setup.Receipt.Home == nil || rec.Setup.Receipt.Home.ID != id {
		return View{}, false
	}
	v := s.viewOf(ctx, rec)
	v.Actions, v.Plan, v.Look, v.GoalOffer, v.SongsOffer, v.Learning = nil, nil, nil, nil, nil, nil
	return v, true
}

// FinishHomeChoice serializes the shape change with competing decisions on
// the same report. The callback must not enter the folder report store. yes
// answers the first question in the same write when it is still asked, so a
// set-up that does not happen leaves it unanswered.
func (s *Service) FinishHomeChoice(owner string, key RecordKey, revision int, yes bool, apply func() (*WorkspaceRef, error)) error {
	_, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.OwnerUserID != owner || r.Revision != revision || r.Setup != nil || (r.State != StateReported && r.State != StateKept) {
			return personalassistant.ErrFolderPlanChanged
		}
		if !yes && premiseOwed(s.effectiveRecord(r)) {
			return ErrPremiseOwed
		}
		s.confirmPremise(r)
		home, err := apply()
		if err != nil {
			return err
		}
		if home == nil {
			return errors.New("missing Base receipt")
		}
		now := s.deps.Now().UTC()
		r.State = StateSetUp
		r.Setup = &Setup{Stage: r.Stage, Status: personalassistant.FolderSetupDone, StartedAt: now, FinishedAt: now, Receipt: &SetupReceipt{Home: home}}
		return nil
	})
	return err
}

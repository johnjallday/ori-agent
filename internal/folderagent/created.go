package folderagent

// The first look of a workspace created on an existing folder through the
// reviewed create (New Workspace → Use an existing folder; link-folder-look
// PRD 5). Its folder was typed or chosen on Ori's page and confirmed in the
// create's review, so the proof is the folder's physical identity, recorded at
// creation and rechecked before every walk, as for a linked folder. A folder
// reviewed for filename search keeps its own proof (StartAssigned).

import (
	"context"
	"errors"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderlook"
)

// CreatedAnchorLink marks the first look of a workspace created on an
// existing folder. It names no path and grants nothing.
const CreatedAnchorLink = "created-anchor"

// folderWitness is a folder's physical identity, read without following a
// symlink; "" when nothing, or not a folder, is there.
func folderWitness(path string) string {
	return directoryid.At(path)
}

// StartCreatedAnchor starts the first look of a workspace just created on an
// existing folder, by its lead. It starts nothing when the workspace is not an
// ordinary one with that lead, the anchor cannot be identified, or the
// workspace already has a record.
func (s *Service) StartCreatedAnchor(ctx context.Context, owner, id, agent string) error {
	return s.startCreatedAnchor(ctx, owner, id, agent, nil, false, false)
}

func (s *Service) startCreatedAnchor(ctx context.Context, owner, id, agent string, reviewed *EverydayLook, found, localOnly bool) error {
	if s == nil || s.deps.Store == nil || s.deps.Tickets == nil || s.deps.Workspaces == nil || s.deps.LinkedLead == nil {
		return ErrUnavailable
	}
	lead, workspaceName, ok := s.deps.LinkedLead(owner, id)
	if !ok || lead == "" || lead != agent {
		return ErrNotOwner
	}
	root, err := s.deps.Workspaces.AnchorRoot(id)
	if err != nil || root == "" {
		return ErrNotOwner
	}
	witness := folderWitness(root)
	if witness == "" || (reviewed != nil && (root != reviewed.Root || witness != reviewed.Identity)) {
		return ErrNotOwner
	}
	if _, err := s.deps.Store.Read(id); !errors.Is(err, ErrNoRecord) {
		return err
	}
	// A separate opt-in can be cancelled before any ticket or pin is
	// recorded. Ordinary creation keeps its existing completion semantics.
	if reviewed != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	folder := filepath.Base(root)
	rec := &Record{WorkspaceID: id, OwnerUserID: owner, WorkspaceName: workspaceName, FolderName: folder, AgentName: agent,
		AssignedLink: CreatedAnchorLink, LinkWitness: witness, Brief: DefaultBrief, State: StateLooking, AsksPremise: true}
	if reviewed != nil {
		policy := s.KnownRootPolicy(root)
		if found && policy != folderlook.RootOrdinary {
			return ErrWrongState
		}
		switch policy {
		case folderlook.RootDocuments:
			rec.DocumentsLook = &DocumentsLook{Binding: reviewed.Review(), LocalOnly: localOnly}
			rec.AsksPremise = false
			rec.KeepsToolbox = true // optional setup must not widen the listing-only pin
		case folderlook.RootDesktop:
			rec.DesktopLook = &DesktopLook{Binding: reviewed.Review()}
			rec.AsksPremise, rec.KeepsToolbox = false, true
		case folderlook.RootDownloads:
			// Keep the existing Downloads report.
		default:
			// A lost known-folder identity must not fall through to a recursive walk.
			// Only a place proved to be found gets the ordinary look.
			if !found {
				return ErrWrongState
			}
		}
	}
	if err := s.deps.Store.Create(rec); err != nil {
		return err
	}
	ticket, err := s.deps.Tickets.Open(id, "Look around "+folder, agent)
	if err != nil {
		_, saveErr := s.deps.Store.Update(id, func(r *Record) error {
			r.State, r.Failure = StateFailed, "Could not open the first-look ticket. Nothing was scanned."
			return nil
		})
		return errors.Join(err, saveErr)
	}
	if _, err = s.deps.Store.Update(id, func(r *Record) error { r.TicketID = ticket; return nil }); err != nil {
		_ = s.deps.Tickets.Finish(id, ticket, "Could not record the ticket. Nothing was scanned.", true)
		return err
	}
	// The same first look as Look around: the lead's own runtime sees the
	// anchor's listing tools only while it looks.
	if reviewed != nil {
		pins, ok := s.deps.Pins.(interface{ PinEveryday(EverydayLook) error })
		if !ok {
			err = ErrUnavailable
		} else {
			err = pins.PinEveryday(*reviewed)
		}
	} else if pins, ok := s.deps.Pins.(interface{ PinAssigned(string, string) error }); ok {
		err = pins.PinAssigned(id, agent)
	} else {
		s.pin(id, agent, false)
	}
	if err != nil {
		const failure = "The folder binding or agent toolbox changed. Nothing was scanned."
		_, saveErr := s.deps.Store.Update(id, func(r *Record) error { r.State, r.Failure = StateFailed, failure; return nil })
		return errors.Join(err, saveErr, s.deps.Tickets.Finish(id, ticket, failure, true))
	}
	s.startLook(rec.Key(), nil)
	return nil
}

// createdAnchorRoot is the anchor of a workspace created on an existing
// folder, checked again: its lead is still the record's agent and the folder
// at the anchor is still the one recorded at creation.
func (s *Service) createdAnchorRoot(rec *Record) (string, bool) {
	if s.deps.Workspaces == nil || s.deps.LinkedLead == nil || rec.LinkWitness == "" {
		return "", false
	}
	agent, _, ok := s.deps.LinkedLead(rec.OwnerUserID, rec.WorkspaceID)
	if !ok || agent != rec.AgentName {
		return "", false
	}
	root, err := s.deps.Workspaces.AnchorRoot(rec.WorkspaceID)
	if err != nil || root == "" || folderWitness(root) != rec.LinkWitness {
		return "", false
	}
	if rec.DesktopLook != nil && rec.State != StateFailed && !s.currentDesktopLook(rec) {
		return "", false
	}
	if rec.DocumentsLook != nil && rec.State != StateFailed {
		if _, ok := s.currentDocumentsLook(rec); !ok {
			return "", false
		}
	}
	return root, true
}

// assignedRoot rechecks an existing workspace's assigned look: a created
// anchor here, anything else through the host's AssignedRoot.
func (s *Service) assignedRoot(ctx context.Context, rec *Record) (string, bool) {
	if rec.AssignedLink == CreatedAnchorLink {
		return s.createdAnchorRoot(rec)
	}
	if s.deps.AssignedRoot == nil {
		return "", false
	}
	root, _, ok := s.deps.AssignedRoot(ctx, rec.OwnerUserID, rec.WorkspaceID, rec.AgentName, rec.AssignedLink)
	return root, ok
}

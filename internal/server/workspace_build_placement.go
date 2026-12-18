package server

import (
	"context"
	"net/url"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// Resolve the observation service at call time, as ordinary build folders do:
// the assistant conversation service is wired later than the workspace handler.
type inboxBuildPlacement struct{ builder *ServerBuilder }

func (p inboxBuildPlacement) Handoff(ctx context.Context, owner string, input personalassistant.InboxPlacementInput, seed personalassistant.InboxPlacementSeed) (personalassistant.InboxPlacementResult, error) {
	service := buildFolderObservations(p).service()
	if service == nil || p.builder.workspaceBuildStore == nil {
		return personalassistant.InboxPlacementResult{}, personalassistant.ErrRepairNeeded
	}
	return service.HandoffInbox(ctx, owner, input, p.builder.workspaceBuildStore, seed)
}

func (p inboxBuildPlacement) Acquire(ctx context.Context, owner string, build personalassistant.WorkspaceBuildSession) (func(), error) {
	service := buildFolderObservations(p).service()
	if service == nil {
		return nil, personalassistant.ErrRepairNeeded
	}
	return service.AcquireInboxPlacement(ctx, owner, build)
}

// This adapter receives the preparation owner's verified observation, never a
// browser receipt or the default source plan. It records facts only: no first
// task, provider call, scan, dossier production or attachment selection.
func (p inboxBuildPlacement) RecordPreparedOutcome(ctx context.Context, owner string, build personalassistant.WorkspaceBuildSession, observed sessionhttp.WorkspaceBuildPreparationObservation) error {
	if p.builder == nil || p.builder.personalAssistantFolderDigest == nil || observed.FolderSlug == "" || build.ManagerCreation == nil {
		return personalassistant.ErrFolderWorkspaceRefused
	}
	if observed.WorkspaceID != build.ManagerCreation.WorkspaceID {
		return personalassistant.ErrFolderWorkspaceRefused
	}
	route := "/workspaces/" + url.PathEscape(observed.FolderSlug)
	if observed.State != "hired" || len(observed.Members) != 1 {
		return personalassistant.ErrFolderWorkspaceRefused
	}
	outcome := personalassistant.FolderOutcome{Kind: personalassistant.FolderChoiceProject, WorkspaceID: observed.WorkspaceID, Route: route, Receipt: []personalassistant.FolderReceiptRow{
		{Kind: "workspace", Name: observed.Name, Route: route, Operation: "create"},
		{Kind: "agent", Name: observed.Members[0], Assigned: true},
		{Kind: "folder", Name: observed.FolderName, Detail: "Linked where it is."},
	}}
	return p.builder.personalAssistantFolderDigest.RecordInboxPlacementOutcome(ctx, owner, build, outcome)
}

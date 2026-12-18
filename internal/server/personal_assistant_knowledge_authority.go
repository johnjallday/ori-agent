package server

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type scopedKnowledgeAuthority struct {
	apps        personalassistant.SavedAppAuthority
	folderScan  *folderScanAuthority
	secondBrain *secondBrainAuthority
}

func (a scopedKnowledgeAuthority) Revalidate(ctx context.Context, binding personalassistant.KnowledgeBinding, item personalassistant.KnowledgeItem) error {
	switch item.SourceKind {
	case "saved_app":
		return a.apps.Revalidate(ctx, binding, item)
	case personalassistant.FolderScanSourceKind:
		if a.folderScan == nil {
			return errFolderScanSourceUnavailable
		}
		return a.folderScan.Revalidate(ctx, binding, item)
	case personalassistant.SecondBrainSourceKind:
		return a.secondBrain.Revalidate(ctx, binding, item)
	case personalassistant.WorkspaceAgentSourceKind:
		// A workspace agent's proposal is a statement about the user, and the
		// user approved its exact wording on the Profile page. There is no live
		// source to reread: the workspace that proposed it is history, and a
		// fact about the user stays true when that workspace is archived or
		// deleted (global-memory FR 13).
		return nil
	default:
		return errors.New("knowledge source unavailable")
	}
}

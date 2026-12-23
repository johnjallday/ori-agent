package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// backupEvidence reads what Ori's backup check decides on: the same Protection
// fact the workspace page and its manager show, reduced to the check's needs.
func backupEvidence(today *personalassistant.TodayService) workspace.BackupEvidenceReader {
	return func(ctx context.Context, workspaceID string) (workspace.BackupEvidence, error) {
		// Stored evidence belongs to this Mac's local user; the fact refuses a
		// workspace that names another owner.
		fact, err := today.WorkspaceProtection(ctx, userprofile.LocalUserID, workspaceID)
		if err != nil {
			return workspace.BackupEvidence{}, err
		}
		return backupEvidenceFromFact(fact), nil
	}
}

func backupEvidenceFromFact(fact *dailybrief.ProtectionFact) workspace.BackupEvidence {
	if fact == nil {
		return workspace.BackupEvidence{}
	}
	// Covered, yet neither fresh nor overdue: the fact names a folder Ori did not
	// read, so whether that one has a backup is not known.
	unread := fact.State == backuprecovery.CoverageCovered && !fact.Fresh && !fact.Overdue
	// A hold quotes the fact's sentence, except the one that would call this
	// folder protected.
	sentence := fact.Sentence
	if unread {
		sentence = ""
	}
	return workspace.BackupEvidence{
		Sentence:  sentence,
		OwnFolder: true, Folder: fact.FolderName, Fresh: fact.Fresh,
		Overdue: fact.Overdue, Unknown: fact.State == backuprecovery.CoverageUnknown || unread,
		ProviderLabel: fact.ProviderLabel, CompletedAt: fact.LastCompletedAt, ObservedAt: fact.ObservedAt,
	}
}

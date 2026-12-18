package personalassistant

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Vault is the draft store. Unlike an ordinary proposal, a private review
// may create only an approved revision, never a prepared plaintext candidate.
// Acquire the sidecar writer first, then recheck consent before publishing.
func (s *KnowledgeLearningService) publishConfirmed(ctx context.Context, binding KnowledgeBinding, version int64, item KnowledgeItem, fileHash, requestID string, authorize func() error) (KnowledgeItem, error) {
	at := item.CreatedAt
	entry, err := approvalEntry(item, at)
	if err != nil {
		return KnowledgeItem{}, err
	}
	var target workspace.MemoryExactTarget
	_, err = s.store.Update(ctx, binding.UserID, version, func(doc *KnowledgeDocument) error {
		if err := s.store.checkBinding(ctx, binding); err != nil {
			return err
		}
		if err := authorize(); err != nil {
			return err
		}
		var appendErr error
		target, appendErr = s.memory.AppendExact(binding.HQWorkspaceID, fileHash, entry)
		if appendErr != nil {
			return appendErr
		}
		item.State = KnowledgeApproved
		item.Version++
		item.Revisions[0].ApprovedAt = &at
		item.Target = &KnowledgeTarget{Kind: "memory", Marker: target.Provenance, CanonicalHash: target.LineHash, Version: target.FileHash}
		doc.Items = append(doc.Items, item)
		if len(doc.Receipts) >= knowledgeMaxReceipts {
			doc.Receipts = doc.Receipts[1:]
		}
		doc.Receipts = append(doc.Receipts, KnowledgeReceipt{RequestID: requestID, ItemID: item.ID, RevisionID: item.CurrentRevisionID, Result: "approved", CreatedAt: at})
		return nil
	})
	if err != nil {
		// An error after rename can mean success. Never roll back another edit
		// or a published approval, only our unchanged, uncommitted exact line.
		if target.Provenance != "" {
			doc, readErr := s.store.Read(context.WithoutCancel(ctx), binding.UserID)
			if readErr != nil {
				return KnowledgeItem{}, errors.Join(err, readErr)
			}
			if _, found := knowledgeItemByID(doc, item.ID); !found {
				return KnowledgeItem{}, errors.Join(err, s.memory.EditExact(binding.HQWorkspaceID, target, nil))
			}
		} else {
			return KnowledgeItem{}, err
		}
	}
	s.notifyChanged(binding.UserID)
	return item, nil
}

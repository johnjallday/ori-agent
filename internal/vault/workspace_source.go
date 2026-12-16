package vault

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/json"
)

// WorkspaceSource is a separate authenticated namespace. Normal app reads,
// design exports, reminders and Vault record grants never load credentials.
func (s *Store) WorkspaceSource(ctx context.Context, id, owner, workspace, incarnation string, revision int64, data []byte) ([]byte, int64, error) {
	if _, pinned := ctx.Value(workspaceViewKey{}).(uint64); !pinned || incarnation == "" {
		return nil, 0, ErrPermissionDenied
	}
	return s.workspaceValue(ctx, id, owner, workspace, sourceScope(id, owner, workspace, incarnation), revision, data)
}

func sourceScope(id, owner, workspace, incarnation string) [32]byte {
	scope, _ := json.Marshal([5]string{"ori/workspace-source/v1", id, owner, workspace, incarnation})
	return sha256.Sum256(scope)
}

// WorkspaceSourceReview seals a short-lived, server-only review in memory.
// Neither unselected accounts nor the unapproved grant are written to disk.
func (s *Store) WorkspaceSourceReview(ctx context.Context, id, scope string, data []byte, open bool) ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	epoch, pinned := ctx.Value(workspaceViewKey{}).(uint64)
	key := s.cachedDEKs[id]
	if !pinned || epoch != s.workspaceEpoch[id] || len(key) == 0 || scope == "" {
		return nil, ErrVaultLocked
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, ErrVaultKeyUnavailable
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	aad, _ := json.Marshal([3]string{"ori/workspace-source-review/v1", id, scope})
	if open {
		return box.Open(nil, nil, data, aad)
	}
	return box.Seal(nil, nil, data, aad), nil
}

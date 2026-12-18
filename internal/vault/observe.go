package vault

import (
	"context"
	"crypto/sha256"
	"encoding/json"
)

// Observe uses the Vault's existing sealed CAS, but not a workspace app's
// namespace. Records, agents, workspace exports and search cannot read it.
func (s *Store) Observe(ctx context.Context, id, hq string, revision int64, data []byte) ([]byte, int64, error) {
	index, _ := json.Marshal([3]string{"ori/observe/v1", id, hq})
	return s.workspaceValue(ctx, id, "observe", hq, sha256.Sum256(index), revision, data)
}

// WithObserveAccess pins the unlock interval through an explicit transfer.
// The callback must not call the Vault or try to acquire its lock again.
func (s *Store) WithObserveAccess(ctx context.Context, id string, fn func() error) error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	epoch, ok := ctx.Value(workspaceViewKey{}).(uint64)
	if !ok || epoch != s.workspaceEpoch[id] || id == s.autoUnlockID || len(s.cachedDEKs[id]) == 0 {
		return ErrVaultLocked
	}
	return fn()
}

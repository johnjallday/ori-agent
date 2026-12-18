package vault

import (
	"context"
	"crypto/sha256"
	"encoding/json"
)

var observeTable = sealedTable{
	name: "observe_state", personalOnly: true,
	create: `CREATE TABLE IF NOT EXISTS observe_state(scope BLOB PRIMARY KEY, revision INTEGER NOT NULL, sealed BLOB NOT NULL)`,
	read:   `SELECT revision,sealed FROM observe_state WHERE scope=?`,
	insert: `INSERT OR IGNORE INTO observe_state(scope,revision,sealed) VALUES(?,1,?)`,
	update: `UPDATE observe_state SET revision=revision+1,sealed=? WHERE scope=? AND revision=?`,
}

// Observe uses the Vault's existing sealed CAS, but not a workspace app's
// namespace. Records, agents, workspace exports and search cannot read it.
func (s *Store) Observe(ctx context.Context, id, hq string, revision int64, data []byte) ([]byte, int64, error) {
	index, _ := json.Marshal([3]string{"ori/observe/v1", id, hq})
	if hq == "" {
		return nil, 0, ErrPermissionDenied
	}
	return s.sealedValue(ctx, id, sha256.Sum256(index), revision, data, observeTable)
}

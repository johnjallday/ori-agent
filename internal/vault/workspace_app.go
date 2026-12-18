package vault

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
)

// Workspace apps are not general Vault records. Search, ordinary exports and record
// grants must not confer access. Even the lookup key is opaque to the catalog.
var ErrAppChanged = errors.New("private workspace changed")

const createWorkspaceApps = `CREATE TABLE IF NOT EXISTS workspace_apps(scope BLOB PRIMARY KEY,revision INTEGER NOT NULL,sealed BLOB NOT NULL)`

type workspaceViewKey struct{}

// WorkspaceView pins a request to one unlock interval. The number is not
// authority: every read and CAS still needs the unlocked key under s.mu.
func (s *Store) WorkspaceView(ctx context.Context, id string) (context.Context, uint64) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	epoch := s.workspaceEpoch[id]
	return context.WithValue(ctx, workspaceViewKey{}, epoch), epoch
}

// WorkspaceApp reads when data is nil, otherwise compares and swaps. The
// revision is authenticated too: a ciphertext cannot move to another row.
func (s *Store) WorkspaceApp(ctx context.Context, id, owner, workspace string, revision int64, data []byte) ([]byte, int64, error) {
	return s.workspaceValue(ctx, id, owner, workspace, appScope(id, owner, workspace), revision, data)
}

// WorkspaceDesignDraft has its own authenticated namespace. A discovery turn
// never changes the active revision, enrolls a schedule or creates a record.
func (s *Store) WorkspaceDesignDraft(ctx context.Context, id, owner, workspace string, revision int64, data []byte) ([]byte, int64, error) {
	return s.workspaceValue(ctx, id, owner, workspace, draftScope(id, owner, workspace), revision, data)
}

func draftScope(id, owner, workspace string) [32]byte {
	key, _ := json.Marshal([4]string{"ori/workspace-design-draft/v1", id, owner, workspace})
	return sha256.Sum256(key)
}

func (s *Store) workspaceValue(ctx context.Context, id, owner, workspace string, index [32]byte, revision int64, data []byte) ([]byte, int64, error) {
	if owner == "" || workspace == "" {
		return nil, 0, ErrPermissionDenied
	}
	return s.sealedValue(ctx, id, index, revision, data, workspaceTable)
}

// Keep local-only private data separate from portable workspace recovery
// snapshots, sharing the authenticated revision and lock checks, not the rows.
type sealedTable struct {
	name, create, read, insert, update string
	personalOnly                       bool
}

var workspaceTable = sealedTable{
	name: "workspace_apps", create: createWorkspaceApps,
	read:   `SELECT revision,sealed FROM workspace_apps WHERE scope=?`,
	insert: `INSERT OR IGNORE INTO workspace_apps(scope,revision,sealed) VALUES(?,1,?)`,
	update: `UPDATE workspace_apps SET revision=revision+1,sealed=? WHERE scope=? AND revision=?`,
}

func (s *Store) sealedValue(ctx context.Context, id string, index [32]byte, revision int64, data []byte, table sealedTable) ([]byte, int64, error) {
	if id == "" || id != normalizeVaultID(id) || revision < 0 {
		return nil, 0, ErrPermissionDenied
	}
	if !s.hasCachedDEK(id) {
		return nil, 0, ErrVaultLocked
	}
	db, err := s.openVaultContentDB(ctx, id)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = db.Close() }()
	s.mu.RLock()
	defer s.mu.RUnlock()
	if table.personalOnly && id == s.autoUnlockID {
		return nil, 0, ErrPermissionDenied
	}
	key := s.cachedDEKs[id]
	epoch, pinned := ctx.Value(workspaceViewKey{}).(uint64)
	if len(key) == 0 || pinned && epoch != s.workspaceEpoch[id] {
		return nil, 0, ErrVaultLocked
	}
	box, err := workspaceCipher(key)
	if err != nil {
		return nil, 0, err
	}
	if data == nil {
		var exists bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)`, table.name).Scan(&exists); err != nil || !exists {
			return nil, 0, err
		}
		var sealed []byte
		var n int64
		err = db.QueryRowContext(ctx, table.read, index[:]).Scan(&n, &sealed)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, 0, nil
		}
		if err != nil {
			return nil, 0, err
		}
		plain, err := box.Open(nil, nil, sealed, workspaceAAD(index, n))
		return plain, n, err
	}
	if _, err = db.ExecContext(ctx, table.create); err != nil {
		return nil, 0, err
	}
	sealed := box.Seal(nil, nil, data, workspaceAAD(index, revision+1))
	var result sql.Result
	if revision == 0 {
		result, err = db.ExecContext(ctx, table.insert, index[:], sealed)
	} else {
		result, err = db.ExecContext(ctx, table.update, sealed, index[:], revision)
	}
	if err != nil {
		return nil, 0, err
	}
	if count, e := result.RowsAffected(); e != nil || count != 1 {
		return nil, 0, ErrAppChanged
	}
	return nil, revision + 1, nil
}

func workspaceCipher(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, ErrVaultKeyUnavailable
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func workspaceAAD(index [32]byte, n int64) []byte {
	b, _ := json.Marshal(n)
	return append(index[:], b...)
}

func appScope(id, owner, workspace string) [32]byte {
	scope, _ := json.Marshal([4]string{"ori/workspace-app/v1", id, owner, workspace})
	return sha256.Sum256(scope)
}

// HasPrivateScope preserves explicit access to existing work in the remembered
// mail Vault without suggesting it as storage for a new private collection.
func (s *Store) HasPrivateScope(ctx context.Context, id, owner, workspace string) bool {
	if !s.hasCachedDEK(id) {
		return false
	}
	db, err := s.openVaultContentDB(ctx, id)
	if err != nil {
		return false
	}
	defer func() { _ = db.Close() }()
	a, d := appScope(id, owner, workspace), draftScope(id, owner, workspace)
	var ok bool
	return db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM workspace_apps WHERE scope IN (?,?))`, a[:], d[:]).Scan(&ok) == nil && ok
}

// WorkspaceAppScopes intersects the scheduler's candidates with the opaque
// index in each unlocked Vault. The result does not authorize a read or run.
func (s *Store) WorkspaceAppScopes(ctx context.Context, owner string, ids []string) map[string][]string {
	s.mu.RLock()
	var unlocked []string
	for id := range s.cachedDEKs {
		unlocked = append(unlocked, id)
	}
	s.mu.RUnlock()
	out := map[string][]string{}
	for _, id := range unlocked {
		if ctx.Err() != nil {
			break
		}
		db, e := s.openVaultContentDB(ctx, id)
		if e != nil {
			continue
		}
		rows, e := db.QueryContext(ctx, `SELECT scope FROM workspace_apps`)
		if e == nil {
			keys := map[string]bool{}
			for rows.Next() {
				var k []byte
				if rows.Scan(&k) == nil {
					keys[string(k)] = true
				}
			}
			_ = rows.Close()
			if rows.Err() == nil {
				for _, ws := range ids {
					index := appScope(id, owner, ws)
					if keys[string(index[:])] {
						out[id] = append(out[id], ws)
					}
				}
			}
		}
		_ = db.Close()
	}
	return out
}

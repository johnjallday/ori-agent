package vault

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// RecoveryCatalog is supplied by the local-owner handler, never a client.
// Ordinary record access and grants cannot resolve private row identities.
type RecoveryCatalog struct {
	Owner      string
	Workspaces map[string]RecoveryWorkspace
	Sanitize   func(json.RawMessage, bool) (json.RawMessage, error)
}

type RecoveryWorkspace struct {
	Created    time.Time
	Name, Slug string
}

type privateSnapshot struct {
	Owner     string          `json:"owner"`
	Workspace string          `json:"workspace"`
	Created   time.Time       `json:"created"`
	Draft     bool            `json:"draft"`
	Revision  int64           `json:"revision"`
	Data      json.RawMessage `json:"data"`
}

func (p privateSnapshot) index(id string) [32]byte {
	if p.Draft {
		return draftScope(id, p.Owner, p.Workspace)
	}
	return appScope(id, p.Owner, p.Workspace)
}

var ErrRecoveryConflict = errors.New("private recovery requires the original owner and workspaces and a new Vault name; nothing was replaced")

func hasApps(ctx context.Context, db *sql.DB) (bool, error) {
	var ok bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_apps')`).Scan(&ok)
	return ok, err
}

func privateCount(ctx context.Context, db *sql.DB) (int, error) {
	if ok, err := hasApps(ctx, db); !ok || err != nil {
		return 0, err
	}
	var n int
	err := db.QueryRowContext(ctx, `SELECT count(*) FROM workspace_apps`).Scan(&n)
	return n, err
}

type PrivateLocation struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Slug  string `json:"slug"`
	Draft bool   `json:"draft"`
}

func (s *Store) PrivateIndex(ctx context.Context, id string, c *RecoveryCatalog) ([]PrivateLocation, error) {
	if c == nil || c.Owner == "" {
		return nil, ErrPermissionDenied
	}
	db, err := s.openVaultContentDB(ctx, id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.cachedDEKs[id]) == 0 {
		return nil, ErrVaultLocked
	}
	items := []PrivateLocation{}
	if ok, err := hasApps(ctx, db); !ok || err != nil {
		return items, err
	}
	scopes := make(map[[32]byte]PrivateLocation, 2*len(c.Workspaces))
	for workspace, w := range c.Workspaces {
		for _, draft := range []bool{false, true} {
			p := privateSnapshot{Owner: c.Owner, Workspace: workspace, Draft: draft}
			scopes[p.index(id)] = PrivateLocation{ID: workspace, Name: w.Name, Slug: w.Slug, Draft: draft}
		}
	}
	rows, err := db.QueryContext(ctx, `SELECT scope FROM workspace_apps`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var key []byte
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		if len(key) != 32 {
			return nil, ErrVaultFileCorrupt
		}
		if item, ok := scopes[[32]byte(key)]; ok {
			items = append(items, item)
		}
	}
	return items, rows.Err()
}

// A single SQLite snapshot preserves the authenticated revision of a draft
// and its active base. Unknown rows must not turn into an apparently complete backup.
func (s *Store) snapshots(ctx context.Context, req ExportRequest) ([]privateSnapshot, error) {
	db, err := s.openVaultContentDB(ctx, req.VaultID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	s.mu.RLock()
	defer s.mu.RUnlock()
	key := s.cachedDEKs[req.VaultID]
	if len(key) == 0 {
		return nil, ErrVaultLocked
	}
	if ok, err := hasApps(ctx, db); !ok || err != nil {
		return nil, err
	}
	box, err := workspaceCipher(key)
	if err != nil {
		return nil, err
	}
	scopes := map[[32]byte]privateSnapshot{}
	// Connection grants share the table but are not portable data. Recognize
	// their exact owner/workspace incarnation and skip them without decrypting.
	sources := map[[32]byte]bool{}
	if c := req.Recovery; c != nil && c.Owner != "" {
		for id, w := range c.Workspaces {
			sources[sourceScope(req.VaultID, c.Owner, id, w.Created.UTC().Format(time.RFC3339Nano))] = true
			for _, draft := range []bool{false, true} {
				p := privateSnapshot{Owner: c.Owner, Workspace: id, Created: w.Created, Draft: draft}
				scopes[p.index(req.VaultID)] = p
			}
		}
	}
	rows, err := db.QueryContext(ctx, `SELECT scope,revision,sealed FROM workspace_apps`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []privateSnapshot
	for rows.Next() {
		var scope, sealed []byte
		var n int64
		if err := rows.Scan(&scope, &n, &sealed); err != nil {
			return nil, err
		}
		if len(scope) != 32 || n <= 0 {
			return nil, ErrVaultFileCorrupt
		}
		idx := [32]byte(scope)
		if sources[idx] {
			continue
		}
		p, ok := scopes[idx]
		if !ok {
			return nil, ErrRecoveryConflict
		}
		if req.WorkspaceID != "" && req.WorkspaceID != p.Workspace {
			continue
		}
		p.Revision = n
		p.Data, err = box.Open(nil, nil, sealed, workspaceAAD(idx, n))
		if err != nil || !json.Valid(p.Data) {
			return nil, ErrVaultFileCorrupt
		}
		// A cancelled design leaves a revision marker, not a recoverable draft.
		if p.Draft && bytes.Equal(bytes.TrimSpace(p.Data), []byte("null")) {
			continue
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) reviewImport(ctx context.Context, req ImportRequest, e *exportEnvelope) (*ImportResult, error) {
	result := &ImportResult{Version: req.Bundle.Version, SourceVaultName: e.VaultName, RecordCount: len(e.Records)}
	if e.Version == 0 && req.Bundle.Version == 1 && len(e.Private) == 0 {
		return result, nil
	}
	if e.Version != 2 || req.Bundle.Version != 2 || e.VaultID == "" || e.VaultID != req.Bundle.VaultID || e.WorkspaceID != req.Bundle.WorkspaceID {
		return nil, ErrImportBundleInvalid
	}
	if len(e.Private) == 0 {
		return result, nil
	}
	c := req.Recovery
	if c == nil || c.Owner == "" || c.Sanitize == nil {
		return nil, ErrPermissionDenied
	}
	seen := map[[32]byte]bool{}
	for i, p := range e.Private {
		w, ok := c.Workspaces[p.Workspace]
		if !ok || p.Owner != c.Owner || !w.Created.Equal(p.Created) || p.Workspace == "" || (e.WorkspaceID != "" && e.WorkspaceID != p.Workspace) {
			return nil, ErrRecoveryConflict
		}
		key := p.index(e.VaultID)
		if seen[key] || p.Revision < 1 || p.Revision >= 1<<62 {
			return nil, ErrImportBundleInvalid
		}
		seen[key] = true
		data, err := c.Sanitize(p.Data, p.Draft)
		if err != nil {
			return nil, ErrImportBundleInvalid
		}
		e.Private[i].Data = data
		if p.Draft {
			result.Drafts++
		} else {
			result.Collections++
		}
	}
	name := strings.TrimSpace(req.NewVaultName)
	if name == "" {
		name = strings.TrimSpace(e.VaultName)
	}
	var exists bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM vaults WHERE lower(name)=lower(?))`, name).Scan(&exists); err != nil {
		return nil, err
	}
	if exists || strings.TrimSpace(req.TargetVaultID) != "" {
		result.Conflict = "Private data needs a new Vault with an unused name. Existing collections and drafts cannot be merged."
	}
	if !req.Preview && (result.Conflict != "" || !req.ConfirmPrivate) {
		return nil, ErrRecoveryConflict
	}
	return result, nil
}

// Insert only. Rebind each row to the new ID and DEK, retaining revision AAD.
func (s *Store) restoreSnapshots(ctx context.Context, id string, items []privateSnapshot) error {
	if len(items) == 0 {
		return nil
	}
	db, err := s.openVaultContentDB(ctx, id)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.cachedDEKs[id]) == 0 {
		return ErrVaultLocked
	}
	box, err := workspaceCipher(s.cachedDEKs[id])
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, createWorkspaceApps); err != nil {
		return err
	}
	for _, p := range items {
		idx := p.index(id)
		sealed := box.Seal(nil, nil, p.Data, workspaceAAD(idx, p.Revision))
		if _, err = tx.ExecContext(ctx, `INSERT INTO workspace_apps(scope,revision,sealed) VALUES(?,?,?)`, idx[:], p.Revision, sealed); err != nil {
			return err
		}
	}
	return tx.Commit()
}

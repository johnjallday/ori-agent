package vault

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Privacy exposes only counters and audit metadata. Do not use ListRecords,
// unlock a key or resolve an account to answer a locked overview.
type Privacy struct {
	VaultStatus
	Grants     *int       `json:"grants,omitempty"`
	Mailboxes  *int       `json:"mailboxes,omitempty"`
	LastExport *time.Time `json:"last_export,omitempty"`
}

func (s *Store) Privacy(ctx context.Context, id string) (Privacy, error) {
	if id == "" {
		return Privacy{}, ErrVaultRequired
	}
	status, err := s.Status(ctx, id)
	out := Privacy{VaultStatus: status}
	if err != nil || !status.Available {
		return out, err
	}
	db, err := s.openVaultContentDB(ctx, id)
	if err != nil {
		return out, err
	}
	defer func() { _ = db.Close() }()
	var grants int
	if err = db.QueryRowContext(ctx, `SELECT count(*) FROM vault_grants WHERE vault_id=?`, id).Scan(&grants); err != nil {
		return out, err
	}
	out.Grants = &grants
	if !status.Locked {
		var count int
		if err = db.QueryRowContext(ctx, `SELECT count(*) FROM vault_records WHERE vault_id=? AND type=?`, id, RecordTypeEmailAccount).Scan(&count); err != nil {
			return out, err
		}
		out.Mailboxes = &count
	}
	var at time.Time
	err = db.QueryRowContext(ctx, `SELECT created_at FROM vault_audit_events WHERE vault_id=? AND action='export' AND outcome='allowed' AND workspace_id='' ORDER BY created_at DESC LIMIT 1`, id).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.LastExport = &at
	return out, nil
}

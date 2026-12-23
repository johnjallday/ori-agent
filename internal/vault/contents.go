package vault

import (
	"context"
	"fmt"
	"strings"
)

// Whether a caller may see a record's contents is a question about the request
// it sent, so it is answered where requests arrive (internal/vaulthttp). The
// store's own reads stay open to Ori's readers: mail, plugin keys, MCP sign-in
// and the backup secret. What follows is what the request side needs to know.

// ResolveVault returns the vault a request means: the one it names, or the only
// one there is.
func (s *Store) ResolveVault(ctx context.Context, vaultID string) (string, error) {
	if s.db == nil {
		return "", ErrSecretStoreUnavailable
	}
	return s.resolveVaultID(ctx, vaultID)
}

// OpensByItself reports whether vaultID is the vault Ori opens without asking
// anyone for a password.
func (s *Store) OpensByItself(vaultID string) bool {
	vaultID = normalizeVaultID(vaultID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	return vaultID != "" && vaultID == s.autoUnlockID
}

// RecordName returns what may be said about a record without its contents. It
// decrypts no payload. In a locked vault the names are encrypted too: the error is
// ErrVaultLocked, and the item still says which vault the record is in.
func (s *Store) RecordName(ctx context.Context, id string) (RecordListItem, error) {
	if s.db == nil {
		return RecordListItem{}, ErrSecretStoreUnavailable
	}
	row, err := s.getRecordRow(ctx, id)
	if err != nil {
		return RecordListItem{}, err
	}
	item := RecordListItem{
		ID:              row.ID,
		VaultID:         row.VaultID,
		Type:            row.Type,
		WorkspaceID:     row.WorkspaceID,
		Source:          row.Source,
		RetentionPolicy: row.RetentionPolicy,
		CreatedAt:       row.CreatedAt,
		UpdatedAt:       row.UpdatedAt,
	}
	dek, err := s.ensureDataEncryptionKey(ctx, row.VaultID, false)
	if err != nil {
		return item, err
	}
	metadata, err := decryptRecordMetadata(dek, row.MetadataNonce, row.MetadataCiphertext)
	if err != nil {
		return RecordListItem{}, err
	}
	item.Label, item.FolderPath, item.Tags = metadata.Label, metadata.FolderPath, metadata.Tags
	return item, nil
}

// ListItem is the record without its contents.
func (r *Record) ListItem() RecordListItem {
	return RecordListItem{
		ID:              r.ID,
		VaultID:         r.VaultID,
		Type:            r.Type,
		WorkspaceID:     r.WorkspaceID,
		FolderPath:      r.FolderPath,
		Label:           r.Label,
		Tags:            r.Tags,
		Source:          r.Source,
		RetentionPolicy: r.RetentionPolicy,
		CreatedAt:       r.CreatedAt,
		UpdatedAt:       r.UpdatedAt,
	}
}

// AuditRefusal records in the vault's audit log that its contents were asked
// for and not given. record is empty when the whole vault was asked for. reason
// is one of the caller's fixed words, never something a request sent.
func (s *Store) AuditRefusal(ctx context.Context, vaultID, action string, record RecordListItem, reason string) {
	s.writeAuditBestEffort(ctx, AuditEvent{
		VaultID:     vaultID,
		WorkspaceID: record.WorkspaceID,
		Action:      action,
		RecordID:    record.ID,
		RecordType:  strings.TrimSpace(record.Type),
		Outcome:     "denied",
		Details:     fmt.Sprintf(`{"reason":%q}`, reason),
	})
}

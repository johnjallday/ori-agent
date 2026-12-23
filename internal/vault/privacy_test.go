package vault

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestPrivacyNeverUnlocksOrIncludesRecordData(t *testing.T) {
	s, db := newTestVaultStore(t)
	defer func() { _ = db.Close() }()
	ctx := t.Context()
	first := createTestVault(t, ctx, s, "Personal")
	second := createTestVault(t, ctx, s, "Work")
	err := s.CreateRecord(ctx, &Record{VaultID: first.ID, Type: "secret", Label: "private-label", Payload: json.RawMessage(`{"note":"private-body"}`)}, AccessContext{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Export(ctx, ExportRequest{VaultID: first.ID, Password: "fixture export", VaultPassword: testVaultPassword}); err != nil {
		t.Fatal(err)
	}
	if err = s.Lock(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	summary, err := s.Privacy(ctx, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(summary)
	if bytes.Contains(data, []byte("private-")) || !summary.Locked || summary.LastExport == nil || summary.Mailboxes != nil || s.hasCachedDEK(first.ID) {
		t.Fatal("locked overview exposed contents or opened a key")
	}
	summary, err = s.Privacy(ctx, second.ID)
	if err != nil || summary.LastExport != nil || summary.Locked || summary.Mailboxes == nil || summary.Grants == nil {
		t.Fatal(summary, err)
	}
}

package vault

import (
	"bytes"
	"errors"
	"testing"
)

func TestObserveSealedOutsideWorkspaceAndEmail(t *testing.T) {
	s, db := newTestVaultStore(t)
	defer func() { _ = db.Close() }()
	v := createTestVault(t, t.Context(), s, "Personal")
	ctx, _ := s.WorkspaceView(t.Context(), v.ID)
	marker := []byte(`{"Days":{"2026-01-05":{"javascript":true}}}`)
	if _, _, err := s.Observe(ctx, v.ID, "home", 0, marker); err != nil {
		t.Fatal(err)
	}
	content := openTestVaultFileDB(t, ctx, s, v.ID)
	defer func() { _ = content.Close() }()
	var sealed []byte
	if err := content.QueryRow(`SELECT sealed FROM observe_state`).Scan(&sealed); err != nil || bytes.Contains(sealed, []byte("javascript")) || bytes.Contains(sealed, []byte("2026-01-05")) {
		t.Fatal("unsealed", err)
	}
	if data, _, err := s.WorkspaceApp(ctx, v.ID, "observe", "home", 0, nil); err != nil || data != nil {
		t.Fatal("shared app namespace")
	}
	if snapshots, err := s.snapshots(ctx, ExportRequest{VaultID: v.ID}); err != nil || len(snapshots) != 0 {
		t.Fatal("Observe must neither enter nor block an export", err)
	}
	if err := s.Lock(ctx, v.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Unlock(ctx, v.ID, testVaultPassword); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Observe(ctx, v.ID, "home", 1, marker); !errors.Is(err, ErrVaultLocked) {
		t.Fatal("old epoch accepted")
	}
	s.autoUnlockID = v.ID
	if _, _, err := s.Observe(t.Context(), v.ID, "home", 0, nil); !errors.Is(err, ErrPermissionDenied) {
		t.Fatal("email Vault accepted")
	}
}

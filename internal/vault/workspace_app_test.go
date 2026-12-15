package vault

import (
	"bytes"
	"context"
	"errors"
	"testing"
)

func TestWorkspaceAppScopeLockAndConflict(t *testing.T) {
	ctx := context.Background()
	s, db := newTestVaultStore(t)
	defer func() { _ = db.Close() }()
	v := createTestVault(t, ctx, s, "Private")
	marker := []byte("private-marker-798")
	call := func(user, ws string, n int64, b []byte) ([]byte, int64, error) {
		return s.WorkspaceApp(ctx, v.ID, user, ws, n, b)
	}
	if _, n, e := call("a", "one", 0, marker); e != nil || n != 1 {
		t.Fatal(n, e)
	}
	if _, _, e := call("a", "one", 0, marker); !errors.Is(e, ErrAppChanged) {
		t.Fatal(e)
	}
	for _, p := range [][2]string{{"b", "one"}, {"a", "two"}} {
		if b, n, e := call(p[0], p[1], 0, nil); b != nil || n != 0 || e != nil {
			t.Fatal(n, e)
		}
	}
	if b, n, e := call("a", "one", 0, nil); !bytes.Equal(b, marker) || n != 1 || e != nil {
		t.Fatal(n, e)
	}
	content := openTestVaultFileDB(t, ctx, s, v.ID)
	defer func() { _ = content.Close() }()
	var sealed []byte
	if e := content.QueryRow(`SELECT sealed FROM workspace_apps`).Scan(&sealed); e != nil || bytes.Contains(sealed, marker) {
		t.Fatal("unsealed", e)
	}
	if _, e := content.Exec(`UPDATE workspace_apps SET revision=3`); e != nil {
		t.Fatal(e)
	}
	if _, _, e := call("a", "one", 0, nil); e == nil {
		t.Fatal("revision not authenticated")
	}
	if e := s.Lock(ctx, v.ID); e != nil {
		t.Fatal(e)
	}
	if _, _, e := call("a", "one", 3, marker); !errors.Is(e, ErrVaultLocked) {
		t.Fatal(e)
	}
}

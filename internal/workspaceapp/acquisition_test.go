package workspaceapp

import "testing"

func TestAcquisitionScopeEndsAtLock(t *testing.T) {
	h, c := fixture(t)
	c.Action = "open"
	c.Scope = call(t, h, c, 200).Scope
	if c.Scope == "" {
		t.Fatal("no private view")
	}
	c.Action = "access"
	call(t, h, c, 200)
	other := c
	other.Workspace = "two"
	call(t, h, other, 409)
	other.Workspace = "other"
	call(t, h, other, 403)
	if err := h.Vault.Lock(t.Context(), c.Vault); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, 423)
	if err := h.Vault.Unlock(t.Context(), c.Vault, "fixture-only-password"); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, 409)
	c.Scope = ""
	c.Action = "open"
	if call(t, h, c, 200).Scope == other.Scope {
		t.Fatal("old private view survived unlock")
	}
}

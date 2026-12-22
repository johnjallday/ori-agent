package server

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestKeychainReadersNoticeOnlyForAnAvailableKeychain(t *testing.T) {
	notice := keychainReadersNotice(vault.StoreStatus{Backend: vault.BackendDarwinKeychain, Available: true})
	if !strings.Contains(notice, "Other programs run by this Mac user can read them") {
		t.Fatalf("notice = %q", notice)
	}
	for _, status := range []vault.StoreStatus{
		{Backend: vault.BackendDarwinKeychain},
		{Backend: vault.BackendPassphraseFallback, Available: true},
		{Backend: vault.BackendLinuxSecretService, Available: true},
		{Backend: vault.BackendUnavailable},
	} {
		if got := keychainReadersNotice(status); got != "" {
			t.Fatalf("%+v: notice = %q, want none", status, got)
		}
	}
}

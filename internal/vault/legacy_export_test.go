package vault

import (
	"encoding/base64"
	"encoding/json"
	"testing"
)

func TestLegacyBundleImportsRecordsButNeverGrants(t *testing.T) {
	s, db := newTestVaultStore(t)
	defer func() { _ = db.Close() }()
	salt := []byte("fixture-salt-123")
	pass := "fixture export"
	nonce, ciphertext, err := encryptJSON(derivePassphraseKey(pass, salt), exportEnvelope{VaultID: "old", VaultName: "Old", Records: []Record{{Type: "secret", Label: "Legacy", Payload: json.RawMessage(`{"note":"test"}`)}}, Grants: []Grant{{ActorID: "agent", ActorType: ActorTypeAgent, WorkspaceID: "one", Capability: CapabilitySecretsRead, RecordType: "secret"}}})
	if err != nil {
		t.Fatal(err)
	}
	b := ExportBundle{Version: 1, Salt: base64.StdEncoding.EncodeToString(salt), Nonce: nonce, Ciphertext: ciphertext}
	result, err := s.Import(t.Context(), ImportRequest{Password: pass, Bundle: b, NewVaultPassword: "recovered fixture"})
	if err != nil {
		t.Fatal(err)
	}
	grants, err := s.ListGrants(t.Context(), result.Vault.ID, "")
	if err != nil || len(grants) != 0 || result.RecordCount != 1 {
		t.Fatal(result, grants, err)
	}
}

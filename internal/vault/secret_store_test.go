package vault

import (
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/mackeychain"
)

func TestDefaultSecretStoreCanExplicitlyAvoidNativeCredentialCommands(t *testing.T) {
	t.Setenv("ORI_DATA_DIR", t.TempDir())
	t.Setenv("ORI_VAULT_PASSPHRASE", "fixture-only-passphrase")
	t.Setenv("ORI_DISABLE_NATIVE_SECRET_STORE", "1")
	secrets := NewDefaultSecretStoreForNamespace("owned-fixture")
	if status := secrets.Status(); status.Backend != BackendPassphraseFallback || !status.Available || !status.Writable {
		t.Fatalf("isolated secret backend = %+v", status)
	}
	if err := secrets.Set(SecretKeyOpenAIAPIKey, "fixture-value"); err != nil {
		t.Fatal(err)
	}
	if value, err := secrets.Get(SecretKeyOpenAIAPIKey); err != nil || value != "fixture-value" {
		t.Fatalf("isolated secret round trip = %q, %v", value, err)
	}
}

type fakeRunner struct {
	calls []fakeCall
	resp  map[string]fakeResponse
}

type fakeCall struct {
	stdin string
	name  string
	args  []string
}

type fakeResponse struct {
	output []byte
	err    error
}

func (r *fakeRunner) Run(stdin string, name string, args ...string) ([]byte, error) {
	r.calls = append(r.calls, fakeCall{
		stdin: stdin,
		name:  name,
		args:  append([]string{}, args...),
	})
	key := name + " " + strings.Join(args, " ")
	if resp, ok := r.resp[key]; ok {
		return resp.output, resp.err
	}
	return nil, nil
}

func TestNewAutoSecretStore_SelectsDarwinBackend(t *testing.T) {
	available := true
	store := NewAutoSecretStore(AutoSecretStoreOptions{
		GOOS:            "darwin",
		DarwinAvailable: &available,
		Namespace:       "test-darwin",
		Runner:          &fakeRunner{},
	})

	status := store.Status()
	if status.Backend != BackendDarwinKeychain {
		t.Fatalf("expected darwin backend, got %s", status.Backend)
	}
	if !status.Available || !status.Writable {
		t.Fatalf("expected available writable darwin backend, got %+v", status)
	}
}

func TestNewAutoSecretStore_SelectsLinuxBackend(t *testing.T) {
	available := true
	store := NewAutoSecretStore(AutoSecretStoreOptions{
		GOOS:           "linux",
		LinuxAvailable: &available,
		Namespace:      "test-linux",
		Runner:         &fakeRunner{},
	})

	status := store.Status()
	if status.Backend != BackendLinuxSecretService {
		t.Fatalf("expected linux backend, got %s", status.Backend)
	}
	if !status.Available || !status.Writable {
		t.Fatalf("expected available writable linux backend, got %+v", status)
	}
}

func TestNewAutoSecretStore_UsesPassphraseFallback(t *testing.T) {
	store := NewAutoSecretStore(AutoSecretStoreOptions{
		GOOS:               "linux",
		LinuxAvailable:     boolPtr(false),
		Namespace:          "test-fallback",
		FallbackPassphrase: "test-passphrase",
		FallbackPath:       filepath.Join(t.TempDir(), "vault_secrets.json"),
	})

	status := store.Status()
	if status.Backend != BackendPassphraseFallback {
		t.Fatalf("expected passphrase fallback, got %s", status.Backend)
	}
	if !status.Available || status.Locked {
		t.Fatalf("expected unlocked passphrase fallback, got %+v", status)
	}
}

func TestNewAutoSecretStore_UnavailableWithoutFallback(t *testing.T) {
	store := NewAutoSecretStore(AutoSecretStoreOptions{
		GOOS:           "linux",
		LinuxAvailable: boolPtr(false),
	})

	status := store.Status()
	if status.Backend != BackendUnavailable {
		t.Fatalf("expected unavailable backend, got %s", status.Backend)
	}
	if status.Available || !status.Locked {
		t.Fatalf("expected locked unavailable backend, got %+v", status)
	}
	if _, err := store.Get(SecretKeyOpenAIAPIKey); !errors.Is(err, ErrSecretStoreUnavailable) {
		t.Fatalf("expected ErrSecretStoreUnavailable, got %v", err)
	}
}

func TestNewAutoSecretStore_DoesNotSilentlyCreatePlaintextFallback(t *testing.T) {
	fallbackPath := filepath.Join(t.TempDir(), "vault_secrets.json")
	store := NewAutoSecretStore(AutoSecretStoreOptions{
		GOOS:           "linux",
		LinuxAvailable: boolPtr(false),
		FallbackPath:   fallbackPath,
	})

	if err := store.Set(SecretKeyOpenAIAPIKey, "sk-test"); !errors.Is(err, ErrSecretStoreUnavailable) {
		t.Fatalf("expected ErrSecretStoreUnavailable, got %v", err)
	}

	if _, err := os.Stat(fallbackPath); !os.IsNotExist(err) {
		t.Fatalf("expected no fallback file to be created, stat err = %v", err)
	}
}

func TestDarwinKeychainStoreUsesExpectedCommands(t *testing.T) {
	runner := &fakeRunner{
		resp: map[string]fakeResponse{
			"security find-generic-password -s ori-agent -a default:openai_api_key -w": {
				output: []byte("sk-test\n"),
			},
		},
	}
	store := newDarwinKeychainStore(runner, "default")

	value, err := store.Get(SecretKeyOpenAIAPIKey)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if value != "sk-test" {
		t.Fatalf("expected trimmed key, got %q", value)
	}
	if err := store.Set(SecretKeyOpenAIAPIKey, "sk-next"); err != nil {
		t.Fatalf("Set() error = %v", err)
	}
	if err := store.Delete(SecretKeyOpenAIAPIKey); err != nil {
		t.Fatalf("Delete() error = %v", err)
	}

	if len(runner.calls) != 3 {
		t.Fatalf("expected 3 runner calls, got %d", len(runner.calls))
	}
	if runner.calls[1].name != "security" || runner.calls[2].name != "security" {
		t.Fatalf("unexpected command sequence: %+v", runner.calls)
	}
}

func TestDarwinKeychainStoreKeepsTheValueOffTheCommandLine(t *testing.T) {
	const value = `{"vault_id":"v","password":"made-up-password"}`
	runner := &fakeRunner{}
	if err := newDarwinKeychainStore(runner, "default").Set(SecretKeyRememberedVault, value); err != nil {
		t.Fatal(err)
	}
	encoded := hex.EncodeToString([]byte(value))
	if len(runner.calls) != 1 || runner.calls[0].name != "security" || !slices.Equal(runner.calls[0].args, []string{"-i"}) {
		t.Fatalf("calls = %+v, want one security -i", runner.calls)
	}
	want := `add-generic-password -U -s "ori-agent" -a "default:remembered_vault" -X ` + encoded + "\n"
	if runner.calls[0].stdin != want {
		t.Fatalf("stdin = %q, want %q", runner.calls[0].stdin, want)
	}
}

func TestDarwinKeychainStoreWriteErrors(t *testing.T) {
	const value = "made-up-key-0123456789"
	refusal := errors.New("exit status 36: User interaction is not allowed.")
	runner := &fakeRunner{resp: map[string]fakeResponse{"security -i": {err: refusal}}}
	store := newDarwinKeychainStore(runner, "default")
	if err := store.Set(SecretKeyOpenAIAPIKey, value); !errors.Is(err, refusal) {
		t.Fatalf("Set() error = %v, want %v", err, refusal)
	}

	encoded := hex.EncodeToString([]byte(value))
	runner.resp["security -i"] = fakeResponse{err: errors.New("unknown command " + encoded[7:])}
	if err := store.Set(SecretKeyOpenAIAPIKey, value); !errors.Is(err, errDarwinKeychainWrite) {
		t.Fatalf("Set() error = %v, want one without the value", err)
	}

	calls := len(runner.calls)
	if err := store.Set(SecretKeyOpenAIAPIKey, strings.Repeat("x", 5000)); !errors.Is(err, mackeychain.ErrValueTooLong) {
		t.Fatalf("Set() long value error = %v, want ErrValueTooLong", err)
	}
	if len(runner.calls) != calls {
		t.Fatal("a value that is too long still reached security")
	}
}

func TestDarwinKeychainStatusSaysWhoElseCanRead(t *testing.T) {
	message := newDarwinKeychainStore(&fakeRunner{}, "default").Status().Message
	if !strings.Contains(message, "Other programs run by this Mac user can read these entries") {
		t.Fatalf("message = %q", message)
	}
}

func TestDarwinKeychainStoreDeleteTreatsMissingItemAsSuccess(t *testing.T) {
	const command = "security delete-generic-password -s ori-agent -a default:openai_api_key"
	for name, message := range map[string]string{
		"current macOS wording": "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.",
		"legacy wording":        "security: The item could not find a matching keychain entry.",
	} {
		t.Run(name, func(t *testing.T) {
			runner := &fakeRunner{resp: map[string]fakeResponse{
				command: {err: errors.New(message)},
			}}
			store := newDarwinKeychainStore(runner, "default")

			if err := store.Delete(SecretKeyOpenAIAPIKey); err != nil {
				t.Fatalf("Delete() missing item error = %v", err)
			}
		})
	}
}

func TestDarwinKeychainStoreDeletePropagatesUnexpectedError(t *testing.T) {
	unexpected := errors.New("synthetic keychain access refusal")
	runner := &fakeRunner{resp: map[string]fakeResponse{
		"security delete-generic-password -s ori-agent -a default:openai_api_key": {err: unexpected},
	}}
	store := newDarwinKeychainStore(runner, "default")

	if err := store.Delete(SecretKeyOpenAIAPIKey); !errors.Is(err, unexpected) {
		t.Fatalf("Delete() error = %v, want %v", err, unexpected)
	}
}

func TestLinuxSecretServiceStoreUsesExpectedCommands(t *testing.T) {
	runner := &fakeRunner{
		resp: map[string]fakeResponse{
			"secret-tool lookup service ori-agent namespace default account brave_api_key": {
				output: []byte("brave-token\n"),
			},
		},
	}
	store := newLinuxSecretServiceStore(runner, "default")

	value, err := store.Get(SecretKeyBraveAPIKey)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if value != "brave-token" {
		t.Fatalf("expected trimmed secret, got %q", value)
	}
	if err := store.Set(SecretKeyBraveAPIKey, "next-token"); err != nil {
		t.Fatalf("Set() error = %v", err)
	}
	if runner.calls[1].stdin != "next-token" {
		t.Fatalf("expected secret value on stdin, got %q", runner.calls[1].stdin)
	}
}

func TestPassphraseSecretStoreRoundTrip(t *testing.T) {
	storeAny, err := NewPassphraseSecretStore(filepath.Join(t.TempDir(), "vault_secrets.json"), "correct horse battery staple")
	if err != nil {
		t.Fatalf("NewPassphraseSecretStore() error = %v", err)
	}
	store := storeAny.(*passphraseSecretStore)

	if err := store.Set(SecretKeyOpenAIAPIKey, "sk-test-secret"); err != nil {
		t.Fatalf("Set() error = %v", err)
	}

	got, err := store.Get(SecretKeyOpenAIAPIKey)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if got != "sk-test-secret" {
		t.Fatalf("expected round-trip secret, got %q", got)
	}

	if err := store.Delete(SecretKeyOpenAIAPIKey); err != nil {
		t.Fatalf("Delete() error = %v", err)
	}
	if _, err := store.Get(SecretKeyOpenAIAPIKey); !errors.Is(err, ErrSecretNotFound) {
		t.Fatalf("expected ErrSecretNotFound after delete, got %v", err)
	}
}

func TestPassphraseSecretStoreRejectsWrongPassphrase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "vault_secrets.json")

	storeAny, err := NewPassphraseSecretStore(path, "correct passphrase")
	if err != nil {
		t.Fatalf("NewPassphraseSecretStore() error = %v", err)
	}
	store := storeAny.(*passphraseSecretStore)
	if err := store.Set(SecretKeyGeminiAPIKey, "gem-secret"); err != nil {
		t.Fatalf("Set() error = %v", err)
	}

	wrongAny, err := NewPassphraseSecretStore(path, "wrong passphrase")
	if err != nil {
		t.Fatalf("NewPassphraseSecretStore() wrong store error = %v", err)
	}
	if _, err := wrongAny.Get(SecretKeyGeminiAPIKey); err == nil {
		t.Fatal("expected decryption error with wrong passphrase")
	}
}

func TestMemorySecretStoreRoundTrip(t *testing.T) {
	store := NewMemorySecretStore()
	if err := store.Set(SecretKeyAnthropicAPIKey, "sk-ant-123"); err != nil {
		t.Fatalf("Set() error = %v", err)
	}
	got, err := store.Get(SecretKeyAnthropicAPIKey)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if got != "sk-ant-123" {
		t.Fatalf("expected stored value, got %q", got)
	}
}

func boolPtr(v bool) *bool {
	return &v
}

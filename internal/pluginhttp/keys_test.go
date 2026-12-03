package pluginhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/pluginkeys"
	"github.com/johnjallday/ori-agent/internal/vault"
)

const testKeyValue = "sk-test-0123456789"

// captureLogs collects every log line, at every level, for the test.
func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buffer bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&buffer)
	logger.SetLevel(logger.DebugLevel)
	t.Cleanup(func() {
		log.SetOutput(previous)
		logger.SetLevel(logger.InfoLevel)
	})
	return &buffer
}

// writeKeyBundle writes a dashboard plugin that declares two hosts and one
// key, sent to keyHost.
func writeKeyBundle(t *testing.T, root, version, keyHost string) {
	t.Helper()
	mustWrite(t, filepath.Join(root, ".claude-plugin", "plugin.json"), `{"name":"dashboard-demo","version":"`+version+`"}`)
	mustWrite(t, filepath.Join(root, ".ori-plugin", "plugin.json"), `{
  "schema_version": 1, "name": "dashboard-demo", "version": "`+version+`",
  "protocol": {"min": 1, "max": 1},
  "requires_host_features": ["plugin_dashboard_v1", "plugin_dashboard_hosts_v1", "plugin_dashboard_keys_v1"],
  "dashboard": {
    "label": "Releases", "entry_asset": "dashboard/index.html",
    "hosts": [{"host": "api.example.com", "reason": "numbers"}, {"host": "date.nager.at", "reason": "holidays"}],
    "keys": [{"id": "example", "label": "Example API key", "host": "`+keyHost+`", "header": "Authorization", "prefix": "Bearer "}]
  }
}`)
	mustWrite(t, filepath.Join(root, "dashboard", "index.html"), "<!doctype html><title>Releases</title>")
}

type keyFixture struct {
	h      *Handler
	vaults *vault.Store
	keys   *pluginkeys.Store
	source string
}

func newKeyFixture(t *testing.T) keyFixture {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	vaults := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	keys := pluginkeys.New(vaults)
	h := testHandler(t)
	h.SetKeys(keys)
	source := t.TempDir()
	writeKeyBundle(t, source, "0.1.0", "api.example.com")
	if rr := postInstall(t, h, source, true); rr.Code != http.StatusOK {
		t.Fatalf("install = %d %s", rr.Code, rr.Body.String())
	}
	return keyFixture{h: h, vaults: vaults, keys: keys, source: source}
}

func (f keyFixture) createVault(t *testing.T, name string) vault.Vault {
	t.Helper()
	item := vault.Vault{Name: name}
	if err := f.vaults.CreateVault(context.Background(), &item, "test-vault-password"); err != nil {
		t.Fatal(err)
	}
	return item
}

func keyRequest(handler http.HandlerFunc, method, keyID, body string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	request := httptest.NewRequest(method, "/api/plugins/dashboard-demo/keys/"+keyID, strings.NewReader(body))
	request.SetPathValue("name", "dashboard-demo")
	request.SetPathValue("key", keyID)
	handler(rr, request)
	return rr
}

type keysAnswer struct {
	Keys   []pluginkeys.Status      `json:"keys"`
	Vaults []pluginkeys.VaultOption `json:"vaults"`
}

func (f keyFixture) keyList(t *testing.T) (keysAnswer, string) {
	t.Helper()
	rr := keyRequest(f.h.KeysHandler, http.MethodGet, "", "")
	if rr.Code != http.StatusOK {
		t.Fatalf("keys = %d %s", rr.Code, rr.Body.String())
	}
	var answer keysAnswer
	if err := json.Unmarshal(rr.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	return answer, rr.Body.String()
}

func errorCode(t *testing.T, rr *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &body)
	if body.Error.Code != "" {
		return body.Error.Code
	}
	return body.Code
}

// PRD 31-35: the key is entered on Ori's screen, kept in the vault, replaced
// or removed there, and no answer ever carries it.
func TestKeysAreEnteredReplacedAndRemovedOnOrisScreensAndNeverReturned(t *testing.T) {
	logs := captureLogs(t)
	f := newKeyFixture(t)
	answer, _ := f.keyList(t)
	if len(answer.Keys) != 1 || answer.Keys[0].State != pluginkeys.StateMissing || answer.Keys[0].Host != "api.example.com" || len(answer.Vaults) != 0 {
		t.Fatalf("before = %+v", answer)
	}
	put := func(body string) *httptest.ResponseRecorder {
		return keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", body)
	}
	// No vault yet: the answer says to create one.
	if rr := put(`{"value":"` + testKeyValue + `"}`); rr.Code != http.StatusConflict || errorCode(t, rr) != CodeVaultRequired || !strings.Contains(rr.Body.String(), `"create"`) {
		t.Fatalf("no vault = %d %s", rr.Code, rr.Body.String())
	}
	personal := f.createVault(t, "Personal")
	// A line break is refused, and the refusal repeats none of the text.
	if rr := put(`{"value":"secret-part\nsecond-line"}`); rr.Code != http.StatusBadRequest || errorCode(t, rr) != CodeKeyInvalid ||
		strings.Contains(rr.Body.String(), "secret-part") {
		t.Fatalf("line break = %d %s", rr.Code, rr.Body.String())
	}
	if rr := put(`{"value":"broken-json-` + testKeyValue); rr.Code != http.StatusBadRequest || strings.Contains(rr.Body.String(), testKeyValue) {
		t.Fatalf("bad JSON = %d %s", rr.Code, rr.Body.String())
	}
	rr := put(`{"value":"  ` + testKeyValue + `\n"}`)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"state":"set"`) || strings.Contains(rr.Body.String(), testKeyValue) {
		t.Fatalf("put = %d %s", rr.Code, rr.Body.String())
	}
	secret, err := f.keys.Lookup(context.Background(), "dashboard-demo", DeclaredKeys(installedPlugin(t, f.h, "dashboard-demo"))[0].Key)
	if err != nil || secret.Value != testKeyValue {
		t.Fatalf("stored key = %q %v", secret.Value, err)
	}
	answer, body := f.keyList(t)
	if answer.Keys[0].State != pluginkeys.StateSet || answer.Keys[0].VaultName != "Personal" || strings.Contains(body, testKeyValue) {
		t.Fatalf("after put = %s", body)
	}
	if strings.Contains(listBody(t, f.h), testKeyValue) {
		t.Fatal("the plugin list carries the key")
	}
	if rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "undeclared", `{"value":"x"}`); rr.Code != http.StatusNotFound || errorCode(t, rr) != CodeKeyNotDeclared {
		t.Fatalf("undeclared = %d %s", rr.Code, rr.Body.String())
	}

	// A locked vault: the state says so, replacing asks for an unlock, and
	// removing works anyway.
	if err := f.vaults.Lock(context.Background(), personal.ID); err != nil {
		t.Fatal(err)
	}
	if answer, _ := f.keyList(t); answer.Keys[0].State != pluginkeys.StateLocked || len(answer.Vaults) != 1 || !answer.Vaults[0].Locked {
		t.Fatalf("locked = %+v", answer)
	}
	if rr := put(`{"value":"replacement"}`); rr.Code != http.StatusConflict || errorCode(t, rr) != CodeVaultLocked || !strings.Contains(rr.Body.String(), personal.ID) {
		t.Fatalf("locked put = %d %s", rr.Code, rr.Body.String())
	}
	if rr := keyRequest(f.h.DeleteKeyHandler, http.MethodDelete, "example", ""); rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"removed":1`) {
		t.Fatalf("delete = %d %s", rr.Code, rr.Body.String())
	}
	if answer, _ := f.keyList(t); answer.Keys[0].State != pluginkeys.StateMissing {
		t.Fatalf("after delete = %+v", answer)
	}
	// PRD 32 and success metric 2: no log line carries the key.
	if strings.Contains(logs.String(), testKeyValue) || strings.Contains(logs.String(), "secret-part") {
		t.Fatalf("a log line carries the key:\n%s", logs.String())
	}
}

// The install prompt, the update review and the details page read the same
// declaration: each key with the host it is sent to, and its state.
func TestPromptAndDetailsListTheKeyAndItsHost(t *testing.T) {
	h := testHandler(t)
	source := t.TempDir()
	writeKeyBundle(t, source, "0.1.0", "api.example.com")
	preview := decodePreview(t, postInstall(t, h, source, false))
	if preview.Trust.Dashboard == nil || len(preview.Trust.Dashboard.Keys) != 1 ||
		preview.Trust.Dashboard.Keys[0].Label != "Example API key" || preview.Trust.Dashboard.Keys[0].Host != "api.example.com" {
		t.Fatalf("install prompt keys = %+v", preview.Trust.Dashboard)
	}
	f := newKeyFixture(t)
	f.createVault(t, "Personal")
	body := listBody(t, f.h)
	if !strings.Contains(body, `"key_states":[{"id":"example","label":"Example API key","host":"api.example.com","header":"Authorization","state":"missing"}]`) {
		t.Fatalf("details before = %s", body)
	}
	if rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`"}`); rr.Code != http.StatusOK {
		t.Fatalf("put = %d %s", rr.Code, rr.Body.String())
	}
	body = listBody(t, f.h)
	if !strings.Contains(body, `"state":"set"`) || strings.Contains(body, testKeyValue) {
		t.Fatalf("details after = %s", body)
	}
}

func TestSeveralVaultsAskWhichOneKeepsTheKey(t *testing.T) {
	f := newKeyFixture(t)
	f.createVault(t, "Personal")
	work := f.createVault(t, "Work")
	rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`"}`)
	if rr.Code != http.StatusConflict || errorCode(t, rr) != CodeVaultRequired || !strings.Contains(rr.Body.String(), `"choose"`) || !strings.Contains(rr.Body.String(), "Work") {
		t.Fatalf("two vaults = %d %s", rr.Code, rr.Body.String())
	}
	rr = keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`","vault_id":"`+work.ID+`"}`)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"vault_name":"Work"`) {
		t.Fatalf("chosen = %d %s", rr.Code, rr.Body.String())
	}
}

// PRD 35 and the group's state "uninstalling while the vault is locked":
// the keys are deleted anyway, and the answer says so.
func TestUninstallDeletesThePluginsKeysWithTheVaultLocked(t *testing.T) {
	logs := captureLogs(t)
	f := newKeyFixture(t)
	personal := f.createVault(t, "Personal")
	if rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`"}`); rr.Code != http.StatusOK {
		t.Fatalf("put = %d %s", rr.Code, rr.Body.String())
	}
	if err := f.vaults.Lock(context.Background(), personal.ID); err != nil {
		t.Fatal(err)
	}
	rr := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodDelete, "/api/plugins/dashboard-demo", nil)
	request.SetPathValue("name", "dashboard-demo")
	f.h.UninstallHandler(rr, request)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"keys_deleted":1`) || !strings.Contains(rr.Body.String(), `"keys_cleanup_failed":false`) {
		t.Fatalf("uninstall = %d %s", rr.Code, rr.Body.String())
	}
	if _, found, _ := f.vaults.FindPluginKey(context.Background(), vault.PluginKeyTag("dashboard-demo", "example", "api.example.com")); found {
		t.Fatal("the key survived the uninstall")
	}
	if strings.Contains(logs.String(), testKeyValue) {
		t.Fatalf("a log line carries the key:\n%s", logs.String())
	}
}

// PRD 39 and the group's boundary: an update that moves a key to another host
// changes what the user approves, and once approved the old key is gone and
// the moved key is not set.
func TestAnUpdateThatMovesAKeyAsksAgainAndLeavesNoOldKey(t *testing.T) {
	f := newKeyFixture(t)
	f.createVault(t, "Personal")
	if rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`"}`); rr.Code != http.StatusOK {
		t.Fatalf("put = %d %s", rr.Code, rr.Body.String())
	}
	installedFingerprint := installedPlugin(t, f.h, "dashboard-demo").ComponentFingerprint
	writeKeyBundle(t, f.source, "0.2.0", "date.nager.at")
	preview := decodePreview(t, post(f.h.UpdateHandler, "/api/plugins/dashboard-demo/update", `{"confirm":false}`))
	if !preview.Changed || preview.Trust.Fingerprint == installedFingerprint {
		t.Fatalf("moving a key was not a change to review: %+v", preview)
	}
	// Until the user accepts, the old key still works for the old host.
	if answer, _ := f.keyList(t); answer.Keys[0].State != pluginkeys.StateSet {
		t.Fatalf("before accepting = %+v", answer)
	}
	accept := `{"confirm":true,"fingerprint":"` + preview.Trust.Fingerprint + `"}`
	if rr := post(f.h.UpdateHandler, "/api/plugins/dashboard-demo/update", accept); rr.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rr.Code, rr.Body.String())
	}
	answer, _ := f.keyList(t)
	if answer.Keys[0].Host != "date.nager.at" || answer.Keys[0].State != pluginkeys.StateMissing {
		t.Fatalf("after the move = %+v", answer)
	}
	if _, found, _ := f.vaults.FindPluginKey(context.Background(), vault.PluginKeyTag("dashboard-demo", "example", "api.example.com")); found {
		t.Fatal("the key given for the old host was kept")
	}
}

// The group's boundary: a disabled plugin's key is kept (a disabled plugin
// publishes no binding, so nothing can send it), and it works again once the
// plugin is enabled.
func TestADisabledPluginKeepsItsKey(t *testing.T) {
	f := newKeyFixture(t)
	f.createVault(t, "Personal")
	if rr := keyRequest(f.h.PutKeyHandler, http.MethodPut, "example", `{"value":"`+testKeyValue+`"}`); rr.Code != http.StatusOK {
		t.Fatalf("put = %d %s", rr.Code, rr.Body.String())
	}
	for _, enabled := range []bool{false, true} {
		rr := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/plugins/dashboard-demo/toggle", nil)
		request.SetPathValue("name", "dashboard-demo")
		f.h.SetEnabledHandler(enabled)(rr, request)
		if rr.Code != http.StatusOK {
			t.Fatalf("enabled=%v = %d %s", enabled, rr.Code, rr.Body.String())
		}
		if answer, _ := f.keyList(t); answer.Keys[0].State != pluginkeys.StateSet {
			t.Fatalf("enabled=%v: key state = %+v", enabled, answer.Keys[0])
		}
	}
}

func TestKeyEndpointsWithoutAKeyStore(t *testing.T) {
	h := testHandler(t)
	if rr := keyRequest(h.KeysHandler, http.MethodGet, "", ""); rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("keys = %d", rr.Code)
	}
	if rr := keyRequest(h.PutKeyHandler, http.MethodPut, "example", `{"value":"x"}`); rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("put = %d", rr.Code)
	}
}

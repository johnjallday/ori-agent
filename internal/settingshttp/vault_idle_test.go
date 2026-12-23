package settingshttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
)

func TestVaultIdleSettingIsSavedAndAppliedAtOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	handler := NewHandler(nil, config.NewManager(path), nil, nil)
	var applied []time.Duration
	handler.SetVaultIdleUpdater(func(idle time.Duration) { applied = append(applied, idle) })
	send := func(method, body string) (int, VaultIdleResponse) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.VaultIdleSettingsHandler(rec, httptest.NewRequest(method, "/api/settings/vault-idle", strings.NewReader(body)))
		var answer VaultIdleResponse
		if rec.Code == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
				t.Fatal(err)
			}
		}
		return rec.Code, answer
	}

	if code, answer := send(http.MethodGet, ""); code != http.StatusOK || answer.Minutes != 15 || answer.Never || answer.DefaultMinutes != 15 {
		t.Fatalf("before a choice: %d %+v", code, answer)
	}
	if code, answer := send(http.MethodPost, `{"minutes":1}`); code != http.StatusOK || answer.Minutes != 1 || answer.Never {
		t.Fatalf("one minute: %d %+v", code, answer)
	}
	if code, answer := send(http.MethodPost, `{"never":true}`); code != http.StatusOK || !answer.Never {
		t.Fatalf("never: %d %+v", code, answer)
	}
	for _, body := range []string{`{}`, `{"minutes":0}`, `{"minutes":-1}`, `{"minutes":1441}`, `{"minutes":null}`, `{"never":false}`, `{"minutes":5,"never":true}`, `{"minutes":"5"}`} {
		if code, _ := send(http.MethodPost, body); code != http.StatusBadRequest {
			t.Errorf("%s: got %d", body, code)
		}
	}
	if len(applied) != 2 || applied[0] != time.Minute || applied[1] != 0 {
		t.Fatalf("applied %v", applied)
	}
	again := config.NewManager(path)
	if err := again.Load(); err != nil || again.GetVaultIdleTime() != 0 {
		t.Fatalf("after a restart: %v, %v", again.GetVaultIdleTime(), err)
	}
	if code, _ := send(http.MethodDelete, ""); code != http.StatusMethodNotAllowed {
		t.Fatalf("DELETE: got %d", code)
	}
}

package sessionhttp

import (
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRecentProjectsRequiresExactLocalOwnerAndClosedAction(t *testing.T) {
	const local = "http://127.0.0.1:9876"
	for _, tc := range []struct {
		origin, body, query string
		code                int
	}{{"", `{"action":"view"}`, "", 403}, {"http://localhost:9877", `{"action":"allow","epoch":""}`, "", 403}, {local, `{"action":"refresh"}`, "", 400}, {local, `{"action":"forget","epoch":"","path":"fake"}`, "", 400}, {local, `{"action":"allow","action":"view"}`, "", 400}, {local, `{"action":"view"}`, "?studio_id=other", 400}, {local, `{"action":"view"}`, "", 404}} {
		r := httptest.NewRequest(http.MethodPost, local+"/"+tc.query, strings.NewReader(tc.body))
		r.RemoteAddr = "127.0.0.1:1200"
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		(&Handler{}).MusicRecentProjects(w, r)
		if w.Code != tc.code {
			t.Errorf("got %d want %d", w.Code, tc.code)
		}
	}
}
func TestRecentProviderVersionDoesNotAuthorizeAnUnpinnedNamesake(t *testing.T) {
	e, _ := reviewedintegration.ForPlugin("reaper-plugin")
	p := plugin.InstalledPlugin{Name: e.PluginID, Format: e.SourceFormat, Version: "0.13.0", ComponentFingerprint: "receipt", Generation: 1, Enabled: true, InstalledAt: time.Now().UTC()}
	for _, tc := range []struct {
		src, dev, version string
		want              bool
	}{{e.FallbackSource(), "", "0.12.1", false}, {e.FallbackSource(), "", "0.13.0", true}, {e.SourceRepository, "", "0.13.0", false}, {"/fixture/candidate", "/fixture/other", "0.13.0", false}, {"/fixture/candidate", "/fixture/candidate", "0.13.0", true}} {
		p.Source, p.Version = tc.src, tc.version
		if recentPackageOK(p, e, "0.13.0", tc.dev) != tc.want {
			t.Fatal(tc)
		}
	}
}

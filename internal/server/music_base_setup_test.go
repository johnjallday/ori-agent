package server

import (
	"github.com/johnjallday/ori-agent/internal/plugin"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMusicBaseRequestRejectsOtherTargetsAndUnreviewedChanges(t *testing.T) {
	for _, raw := range []string{
		`{"action":"review","hq":"here","path":"/untrusted"}`,
		`{"action":"review","hq":"here","plugin":"another"}`,
		`{"action":"review","hq":"here","digest":"stale"}`,
		`{"action":"review","hq":"here"}{}`,
		`{"action":"review"}`,
		`{"action":"install","hq":"here"}`,
		`{"action":"create","hq":"here"}`,
		`{"action":"review","hq":"here","request":"eccc8bfe-01f0-45e0-b799-41324783cf3d"}`,
		`{"action":"create","hq":"here","request":"not-a-uuid","digest":"` + strings.Repeat("a", 64) + `"}`,
		`{"action":"link","hq":"here"}`,
		`{"action":"create","hq":"here","digest":"` + strings.Repeat("a", 64) + `"}`,
		`{"action":"install","hq":"here","base_manager":{"name":"Alex"},"digest":"` + strings.Repeat("a", 64) + `"}`,
		`{"action":"create","hq":"here","base_manager":{"role_id":"other"},"digest":"` + strings.Repeat("a", 64) + `"}`,
	} {
		r := httptest.NewRequest("POST", "/", strings.NewReader(raw))
		var req musicBaseRequest
		if decodeStrictTemplateRequest(httptest.NewRecorder(), r, &req) == nil && req.valid() {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestMusicBaseApprovalBindsOwnerReleaseAndEffect(t *testing.T) {
	p := musicBasePlan{Step: "install", Name: "Music Production", template: "base"}
	p.Plugin.PluginID = "music-project-management"
	p.Plugin.Source = "reviewed"
	p.Plugin.Version = "0.17.0"
	p.Plugin.Disclosure = plugin.TrustReport{Fingerprint: "reviewed"}
	p.pin.DeclarationDigest = "declared"
	approved := p.approval("owner", "hq", 1)
	if len(approved) != 64 || approved != p.approval("owner", "hq", 1) {
		t.Fatal("approval unavailable")
	}
	if approved == p.approval("other", "hq", 1) || approved == p.approval("owner", "new", 1) || approved == p.approval("owner", "hq", 2) {
		t.Fatal("reused approval across owners, HQs or installs")
	}
	for name, change := range map[string]func(*musicBasePlan){
		"action":      func(q *musicBasePlan) { q.Step = "ready" },
		"name":        func(q *musicBasePlan) { q.Name = "other" },
		"template":    func(q *musicBasePlan) { q.template = "other" },
		"pin":         func(q *musicBasePlan) { q.pin.DeclarationDigest = "changed" },
		"version":     func(q *musicBasePlan) { q.Plugin.Version = "0.18.0" },
		"source":      func(q *musicBasePlan) { q.Plugin.Source = "unreviewed" },
		"permissions": func(q *musicBasePlan) { q.Plugin.Disclosure = plugin.TrustReport{Fingerprint: "changed"} },
	} {
		q := p
		change(&q)
		if q.approval("owner", "hq", 1) == approved {
			t.Errorf("%s was not bound", name)
		}
	}
}

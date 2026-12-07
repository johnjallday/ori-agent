package folderagenthttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
)

type choiceProbe struct {
	key   folderagent.RecordKey
	calls int
}

func (p *choiceProbe) Review(_ context.Context, owner string, key folderagent.RecordKey) (HomeChoice, error) {
	p.calls++
	p.key = key
	return HomeChoice{Title: owner}, nil
}
func (p *choiceProbe) Confirm(ctx context.Context, owner string, key folderagent.RecordKey, _ string) (HomeChoice, error) {
	return p.Review(ctx, owner, key)
}
func TestHomeChoiceAcceptsOnlyLocalDecisionsOnTheAddressedReport(t *testing.T) {
	for _, tc := range []struct {
		action, origin, body string
		status               int
	}{{"review", "http://localhost", `{}`, 200}, {"review", "https://elsewhere.example", `{}`, 403}, {"review", "http://localhost", `{"path":"/another"}`, 400}, {"confirm", "http://localhost", `{}`, 400}, {"install", "http://localhost", `{}`, 404}} {
		p := &choiceProbe{}
		h := handler()
		h.SetHomeChoices(p)
		req := httptest.NewRequest(http.MethodPost, "http://localhost/folder-agent/ws/links/the-link/music-home/"+tc.action, strings.NewReader(tc.body))
		req.SetPathValue("workspaceID", "ws")
		req.SetPathValue("linkID", "the-link")
		req.SetPathValue("decision", tc.action)
		req.Header.Set("Origin", tc.origin)
		resp := httptest.NewRecorder()
		h.HomeChoice(resp, req)
		if resp.Code != tc.status || (p.calls > 0) != (tc.status == 200) {
			t.Fatalf("%s %s: got %d with %d calls", tc.action, tc.origin, resp.Code, p.calls)
		}
		if p.calls > 0 && (p.key.WorkspaceID != "ws" || p.key.Link != "the-link") {
			t.Fatal(p.key)
		}
	}
}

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
	key     folderagent.RecordKey
	calls   int
	drawn   int
	confirm HomeConfirm
}

func (p *choiceProbe) Review(_ context.Context, owner string, key folderagent.RecordKey) (HomeChoice, error) {
	p.calls++
	p.key = key
	return HomeChoice{Title: owner}, nil
}
func (p *choiceProbe) Confirm(ctx context.Context, owner string, key folderagent.RecordKey, confirm HomeConfirm) (HomeChoice, error) {
	p.confirm = confirm
	return p.Review(ctx, owner, key)
}
func (p *choiceProbe) Draw(ctx context.Context, owner string, key folderagent.RecordKey) (HomeChoice, error) {
	p.drawn++
	return p.Review(ctx, owner, key)
}

// The step that asks for a model sends the one picked with its confirmation;
// a review never carries one.
func TestHomeChoiceConfirmCarriesThePickedModel(t *testing.T) {
	const token = "0f2e4c1a-9b8d-4e7f-a6c5-1d2e3f4a5b6c"
	for _, tc := range []struct {
		action, body string
		status       int
	}{
		{"confirm", `{"review_token":"` + token + `","provider":"claude","model":"claude-sonnet-5-5"}`, 200},
		{"review", `{"provider":"claude","model":"claude-sonnet-5-5"}`, 400},
	} {
		p := &choiceProbe{}
		h := handler()
		h.SetHomeChoices(p)
		req := httptest.NewRequest(http.MethodPost, "http://localhost/folder-agent/ws/music-home/"+tc.action, strings.NewReader(tc.body))
		req.SetPathValue("workspaceID", "ws")
		req.SetPathValue("decision", tc.action)
		req.Header.Set("Origin", "http://localhost")
		resp := httptest.NewRecorder()
		h.HomeChoice(resp, req)
		if resp.Code != tc.status {
			t.Fatalf("%s: %d", tc.action, resp.Code)
		}
		if tc.status == 200 && (p.confirm != HomeConfirm{Token: token, Provider: "claude", Model: "claude-sonnet-5-5"}) {
			t.Fatalf("confirm = %+v", p.confirm)
		}
	}
}

// The card's own first request is a draw: it takes no confirmation and goes to
// Draw, never to Review or Confirm.
func TestHomeChoiceDrawIsItsOwnDecision(t *testing.T) {
	for _, tc := range []struct {
		body   string
		status int
	}{{`{}`, 200}, {`{"plan_digest":"` + strings.Repeat("ab", 32) + `"}`, 400}, {`{"review_token":"0f2e4c1a-9b8d-4e7f-a6c5-1d2e3f4a5b6c"}`, 400}} {
		p := &choiceProbe{}
		h := handler()
		h.SetHomeChoices(p)
		req := httptest.NewRequest(http.MethodPost, "http://localhost/folder-agent/ws/music-home/draw", strings.NewReader(tc.body))
		req.SetPathValue("workspaceID", "ws")
		req.SetPathValue("decision", "draw")
		req.Header.Set("Origin", "http://localhost")
		resp := httptest.NewRecorder()
		h.HomeChoice(resp, req)
		if resp.Code != tc.status || (p.drawn == 1) != (tc.status == 200) || (p.confirm != HomeConfirm{}) {
			t.Fatalf("%s: %d, drawn %d", tc.body, resp.Code, p.drawn)
		}
	}
}

// A drawn plan is confirmed by its digest alone (base-setup-one-press): never
// with a token beside it, never in another shape, never on a review.
func TestHomeChoiceConfirmTakesADrawnPlansDigest(t *testing.T) {
	digest := strings.Repeat("ab", 32)
	for _, tc := range []struct {
		action, body string
		status       int
	}{
		{"confirm", `{"plan_digest":"` + digest + `"}`, 200},
		{"confirm", `{"plan_digest":"` + digest + `","review_token":"0f2e4c1a-9b8d-4e7f-a6c5-1d2e3f4a5b6c"}`, 400},
		{"confirm", `{"plan_digest":"` + strings.ToUpper(digest) + `"}`, 400},
		{"confirm", `{"plan_digest":"abc"}`, 400},
		{"review", `{"plan_digest":"` + digest + `"}`, 400},
	} {
		p := &choiceProbe{}
		h := handler()
		h.SetHomeChoices(p)
		req := httptest.NewRequest(http.MethodPost, "http://localhost/folder-agent/ws/music-home/"+tc.action, strings.NewReader(tc.body))
		req.SetPathValue("workspaceID", "ws")
		req.SetPathValue("decision", tc.action)
		req.Header.Set("Origin", "http://localhost")
		resp := httptest.NewRecorder()
		h.HomeChoice(resp, req)
		if resp.Code != tc.status {
			t.Fatalf("%s %s: %d", tc.action, tc.body, resp.Code)
		}
		if tc.status == 200 && (p.confirm != HomeConfirm{Digest: digest}) {
			t.Fatalf("confirm = %+v", p.confirm)
		}
	}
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

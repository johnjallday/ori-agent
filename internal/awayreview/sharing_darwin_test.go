package awayreview

import (
	"context"
	"errors"
	"testing"
)

func assistantFixture(s *Service) *Assistant {
	a := &Assistant{ID: "atlas", HQ: "hq", Instance: "entry", Name: "Atlas"}
	s.host.Assistant = func(context.Context, string) Assistant { return *a }
	return a
}

func shareRequest(v View, fields map[string]SharedFields) Request {
	return Request{Action: "share", Review: v.Review, Revision: v.Revision, Sharing: &Sharing{Proof: v.Discovery.Proof, Add: fields}}
}

func TestSharingIsExplicitAndBoundToRecipientAndSeat(t *testing.T) {
	s, scope, _ := reviewFixture(t, map[string]string{"Terms.txt": "Project: OAK-413"})
	ctx := t.Context()
	if v := historyView(t, s, ""); len(v.Discovery.Eligible) != 0 || len(v.Folders[0].Findings) != 1 {
		t.Fatal(v)
	}
	a := assistantFixture(s)
	v := historyView(t, s, "")
	if d := v.Discovery; d.Assistant != "Atlas" || len(d.Shared) != 0 || len(d.Eligible) != 1 {
		t.Fatal(d)
	}
	deny := func(r Request) {
		t.Helper()
		if _, err := s.Do(ctx, "me", r); !errors.Is(err, ErrChanged) {
			t.Fatal(err)
		}
	}
	r := shareRequest(v, map[string]SharedFields{"documents": {Category: true}})
	deny(shareRequest(v, map[string]SharedFields{"documents": {}, "desktop": {}}))
	a.HQ = "another"
	deny(r)
	a.HQ = "hq"
	scope.Instance = "new"
	deny(r)
	scope.Instance = "seat"
	if _, err := s.Do(ctx, "me", r); err != nil {
		t.Fatal(err)
	}
	deny(r)
	v = historyView(t, s, "")
	if got := v.Discovery.Shared["documents"]; !got.Category || got.Filename || v.AI != nil || v.Folders[0].Share != "" {
		t.Fatal(v)
	}
	a.ID = ""
	if d := historyView(t, s, "").Discovery; len(d.Shared) != 0 || len(d.Withdraw) != 1 {
		t.Fatal(d)
	}
	if _, err := s.Do(ctx, "me", Request{Action: "withdraw", Withdraw: "documents", Revision: v.Revision}); err != nil {
		t.Fatal(err)
	}
	a.ID = "atlas"
	if d := historyView(t, s, "").Discovery; len(d.Shared)+len(d.Withdraw) != 0 {
		t.Fatal(d)
	}
}

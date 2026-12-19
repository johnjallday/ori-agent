package awayreview

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func connectedReview(t *testing.T, s *Service, id string) View {
	t.Helper()
	reviewAll(t, s, id, "")
	return shareFolders(t, s, map[string]SharedFields{"downloads": {Category: true}, "documents": {}, "desktop": {}})
}

func decisionRequest(v View, action, remove string) Request {
	return Request{Action: "connection", Review: v.Review, Revision: v.Revision, Connection: &ConnectionEdit{
		Proof: v.Discovery.Connections[0].Proof, Action: action, Remove: remove,
	}}
}

func decide(t *testing.T, s *Service, v View, action, remove string) View {
	t.Helper()
	if _, err := s.Do(t.Context(), "me", decisionRequest(v, action, remove)); err != nil {
		t.Fatal(err)
	}
	return historyView(t, s, v.Review)
}

func connectionFile(t *testing.T, v View, key string) FileRequest {
	t.Helper()
	for _, item := range v.Discovery.Connections[0].Sources {
		if item.Key == key {
			return FileRequest{Key: key, Workspace: key, Ref: &item.Ref, Source: "reference"}
		}
	}
	t.Fatal("source missing", key)
	return FileRequest{}
}

func TestConnectionDecisionsSurviveRestartAndReuse(t *testing.T) {
	s, _, _ := connectionFixture(t)
	v := connectedReview(t, s, "first")
	q := connectionFile(t, v, "downloads")
	d := inspectFile(t, s, q)[0]
	if u := d.Understanding; len(u.Sources) != 1 || u.Sources["reference"].Number != 1 || u.Sources["reference"].Text != "Reference: oak-413" || *d.Ref != *q.Ref {
		t.Fatal(d)
	}
	data, _ := json.Marshal(d)
	if strings.Contains(string(data), "Floor plan") || strings.Contains(string(data), "Estimate") {
		t.Fatal("foreign manager evidence", string(data))
	}
	stripped := *q.Ref
	stripped.Review = ""
	refused(t, s, "me", FileRequest{Key: q.Key, Workspace: q.Workspace, Ref: &stripped})
	confirmed := decide(t, s, v, "confirm", "")
	if !confirmed.Discovery.Connections[0].Confirmed || v.Pending != confirmed.Pending+1 {
		t.Fatal(confirmed)
	}
	endReview(t, s)
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if !historyView(t, next, "first").Discovery.Connections[0].Confirmed {
		t.Fatal("lost confirmation after restart")
	}
	again := connectedReview(t, next, "again")
	if !again.Discovery.Connections[0].Confirmed {
		t.Fatal("lost confirmation on unchanged evidence")
	}
	remove := connectionFile(t, again, "desktop")
	pair := decide(t, next, again, "remove", remove.Ref.Stamp)
	if card := pair.Discovery.Connections[0]; len(card.Sources) != 2 || card.Confirmed {
		t.Fatal(card)
	}
	refused(t, next, "me", remove)
	if _, err := next.Do(t.Context(), "me", decisionRequest(again, "confirm", "")); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	v = decide(t, next, pair, "reject", "")
	if len(v.Discovery.Connections) != 0 || len(historyView(t, next, "first").Discovery.Connections) != 0 {
		t.Fatal("old conclusion survived rejection")
	}
	endReview(t, next)
	if v := connectedReview(t, next, "third"); len(v.Discovery.Connections) != 0 {
		t.Fatal("suggested unchanged rejected evidence again")
	}
}

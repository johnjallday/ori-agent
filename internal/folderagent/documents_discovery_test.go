package folderagent

import (
	"context"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

const discoveryReply = `{"observation":"Flights and Hotels may be useful together.","question":"Do you search by trip?","next":[1],"groups":[{"name":"Travel","folders":[2,1],"reason":"Flights and Hotels are bookings."},{"name":"Records","folders":[2,3],"reason":"Hotels and Invoices may be expenses."},{"name":"Trips","folders":[1,2],"reason":"Flights and Hotels go together."}]}`

func discoveryFixture(t *testing.T) (*linkedHarness, *EverydayLook, DocumentsSummary) {
	t.Helper()
	return documentsFixtureWith(t, func(s *Service, _ *EverydayLook) {
		s.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
			return &llm.ChatResponse{Content: discoveryReply, FinishReason: "stop"}, nil
		}
	}, "Flights", "Hotels", "Invoices", "Spare")
}

func TestDocumentsDiscoveryUsesOriginalSetsNotModelLabels(t *testing.T) {
	l, _, v := discoveryFixture(t)
	if len(v.Suggestions) != 2 || v.Suggestions[0].ID == "" || v.Suggestions[1].ID == v.Suggestions[0].ID || v.Suggestions[1].Name != "Records" {
		t.Fatal(v.Suggestions)
	}
	r, err := l.svc.deps.Store.Read("studio")
	if err != nil {
		t.Fatal(err)
	}
	groups := r.DocumentsLook.Advice.Groups
	groups[0].Name = "Different"
	groups[0].Folders = []string{"Hotels", "Flights"}
	groups[0], groups[1] = groups[1], groups[0]
	if r.documentsSummary().Suggestions[1].ID != v.Suggestions[0].ID {
		t.Fatal("identity changed with model ordering")
	}
	for i := range r.Map.Folders {
		if r.Map.Folders[i].Path == "Flights" {
			r.Map.Folders[i].BranchWitness = "replacement"
		}
	}
	if r.documentsSummary().Suggestions[1].ID == v.Suggestions[0].ID {
		t.Fatal("identity followed a replacement")
	}
	in := documentsNamesInput{Folders: v.Folders}
	for _, bad := range []string{"[2,2]", "[1,5]", "[1]"} {
		if in.parse(strings.Replace(discoveryReply, "[2,3]", bad, 1)) != nil {
			t.Fatal(bad)
		}
	}
	if in.parse(strings.Replace(discoveryReply, "Hotels and Invoices may be expenses.", "Flights are nice.", 1)) != nil {
		t.Fatal("reason unrelated to members")
	}
}

func TestDocumentsDiscoveryLocalFamilies(t *testing.T) {
	_, _, v := documentsFixture(t, "Tax A", "Tax B", "Tax C", "Trip A", "Trip B", "Trip C", "Trip D", "Other")
	if len(v.Suggestions) != 2 || v.Prefix != "Trip" || !v.Suggestions[1].Local || !strings.HasPrefix(v.Basis, "Local summary") {
		t.Fatal(v.Suggestions, v.Basis)
	}
}

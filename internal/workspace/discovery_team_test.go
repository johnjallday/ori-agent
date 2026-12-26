package workspace

import (
	"strings"
	"testing"
)

func TestDiscoveryFocusIsLocalAndAllowlisted(t *testing.T) {
	w := &Workspace{SharedData: map[string]any{"discovery_interest": "audio", FocusKey: []any{"Recording", "Songwriting"}}}
	inst := AgentInstance{Name: "Luna", CustomInstructions: "Keep my instructions"}
	got := w.AgentRefinement(inst)
	if !strings.Contains(got, "Recording, Songwriting") || !strings.Contains(got, inst.CustomInstructions) {
		t.Fatal(got)
	}
	w.SetSharedData(FocusKey, []any{"Recording", "unreviewed"})
	if w.AgentRefinement(inst) != RenderAgentRefinement(inst) {
		t.Fatal("unrecognized focus reached prompt")
	}
	for id, r := range DiscoveryRoles {
		if !r.ValidFocus(r.Choices) || (len(r.Specialists) != 1 && len(r.Specialists) != len(r.Choices)) {
			t.Fatal(id)
		}
	}
}

package homeupgrade

import (
	"errors"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// A wording-only fixture: it does not need changed prompts, a profile or a
// creation default to make its type and staffing wording reviewable.
func wordingTarget(h *harness) *projecttemplates.AssistantProgramHome {
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeDisplayWordsV1)
	next.AssistantProgramHomes[0] = projecttemplates.CloneAssistantProgramHome(h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0])
	home := &next.AssistantProgramHomes[0]
	home.StationName = "Music Production Base"
	home.StationDescription = "A Base for your songs."
	home.HireTitle = "Staff your Base"
	home.HireDescription = "Choose a role for this Base."
	home.DisabledMessage = "The Base is unavailable."
	home.Roles[0].Description = "Coordinates this Base."
	return home
}

func TestReviewBaseDisplayWords(t *testing.T) {
	h := newHarness(t)
	next := wordingTarget(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	program := review.Plan.Programs[0]
	want := []projecttemplates.HomeDisplayWordChange{
		{Label: "Workspace type", Old: "Music Production Home", New: next.StationName},
		{Label: "Type description", New: next.StationDescription},
		{Label: "Hiring title", Old: "Staff your music production Home", New: next.HireTitle},
		{Label: "Hiring description", New: next.HireDescription},
		{Label: "Unavailable message", New: next.DisabledMessage},
		{Label: "Music Portfolio Manager description", New: next.Roles[0].Description},
	}
	if !slices.Equal(program.DisplayWords, want) || len(program.RolePrompts) != 0 {
		t.Fatalf("wording-only review: words %+v, prompts %+v", program.DisplayWords, program.RolePrompts)
	}
	if h.homeState(t).Declaration.StationName != "Music Production Home" || h.plugins.replaced != 0 || review.Plan.Homes[0].Projects[0].ID != h.childID {
		t.Fatal("review changed the installed state or missed the linked project")
	}
}

func TestReviewBaseDisplayWordsRefusesUnreviewableChanges(t *testing.T) {
	for name, mutate := range map[string]func(*harness, *projecttemplates.AssistantProgramHome){
		"new dashboard data access": func(h *harness, _ *projecttemplates.AssistantProgramHome) {
			s := h.plugins.next.WorkspaceSurfaces
			s.RequiresHostFeatures = append(s.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1)
			s.Dashboard = &plugin.ContributedDashboard{Label: "Songs", EntryAsset: "dashboard/index.html", Reads: []string{"workspace.notes"}}
		},
		"new resource access": func(h *harness, home *projecttemplates.AssistantProgramHome) {
			s := h.plugins.next.WorkspaceSurfaces
			s.RequiresHostFeatures = append(s.RequiresHostFeatures, plugin.HostFeatureResourceWorkspacesV1)
			home.AllowedProjectAttachments = append(home.AllowedProjectAttachments, studioResourceAttachment())
		},
		"creation default bundled with words": func(h *harness, home *projecttemplates.AssistantProgramHome) {
			s := h.plugins.next.WorkspaceSurfaces
			s.RequiresHostFeatures = append(s.RequiresHostFeatures, plugin.HostFeatureHomeCreationNameV1)
			home.DefaultHomeName = "Different default"
		},
		"without feature": func(h *harness, _ *projecttemplates.AssistantProgramHome) {
			h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures = h.plugins.installed.WorkspaceSurfaces.RequiresHostFeatures
		},
		"feature without wording": func(h *harness, home *projecttemplates.AssistantProgramHome) {
			*home = h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0]
		},
		"changed role identity": func(_ *harness, home *projecttemplates.AssistantProgramHome) { home.Roles[0].ID = "another_role" },
		"changed role label":    func(_ *harness, home *projecttemplates.AssistantProgramHome) { home.Roles[0].Label = "Another Manager" },
		"additional role skill": func(_ *harness, home *projecttemplates.AssistantProgramHome) {
			home.Roles[0].Skills = append(home.Roles[0].Skills, "other-skill")
		},
		"changed capability": func(_ *harness, home *projecttemplates.AssistantProgramHome) {
			home.Roles[1].CapabilityID = "another-capability"
		},
		"widened attachment": func(_ *harness, home *projecttemplates.AssistantProgramHome) {
			home.AllowedProjectAttachments[0].MaxProjectTeamVersion++
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			mutate(h, wordingTarget(h))
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) || h.plugins.replaced != 0 {
				t.Fatalf("review: %v, replacements: %d", err, h.plugins.replaced)
			}
		})
	}
}

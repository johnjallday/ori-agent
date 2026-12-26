package workspace

import (
	"slices"
	"strings"
)

type FocusSpecialist struct {
	Name  string `json:"name"`
	Role  string `json:"role"`
	Pitch string `json:"pitch"`
}

type DiscoveryRole struct {
	Name        string            `json:"name"`
	Role        string            `json:"role"`
	Character   string            `json:"character"`
	Pitch       string            `json:"pitch"`
	Greeting    string            `json:"greeting"`
	Question    string            `json:"question"`
	Choices     []string          `json:"choices"`
	Specialists []FocusSpecialist `json:"specialists"`
}

// The host supplies both the reviewed copy and the role instructions. A workspace
// name or scanned filename never supplies instructions to a new agent.
var DiscoveryRoles = map[string]DiscoveryRole{
	"audio": {
		Name: "Luna", Role: "Music Production Manager", Character: "insight-researcher", Pitch: "I’ll help you take a song from a rough idea to a finished mix.",
		Greeting: "Welcome to your studio.", Question: "What would you like to focus on?", Choices: []string{"Songwriting", "Recording", "Mixing and mastering", "Learning songs", "Organizing existing projects"},
		Specialists: []FocusSpecialist{{"Tess", "Songwriting Coach", "Try a second version of your chorus and compare the phrasing."},
			{"Ben", "Recording Engineer", "Plan a short soundcheck and a list of takes for your next session."},
			{"Kai", "Mix Engineer", "Build a mix checklist for levels, balance and reference listening."},
			{"Ivy", "Practice Coach", "Plan a practice session around the sections you find hardest."},
			{"Ari", "Project Librarian", "Design a naming system for versions and alternate takes."}},
	},
	"code": {
		Name: "Ada", Role: "Engineering Manager", Character: "product-builder", Pitch: "I’ll help you plan features, track bugs and get ready to ship.",
		Greeting: "Let’s plan your next build.", Question: "Where could you use a hand?", Choices: []string{"Planning features", "Tracking bugs", "Reviewing code", "Preparing a release", "Writing documentation"},
		Specialists: []FocusSpecialist{{"Bo", "Release Coordinator", "Plan the steps from a feature idea to a release you can share."}},
	},
	"travel": {
		Name: "Rowan", Role: "Travel Planner", Character: "team-caretaker", Pitch: "I’ll plan a trip around your favorite places and budget.",
		Greeting: "Where to next?", Question: "What part of travel would you like help with?", Choices: []string{"Finding destinations", "Collecting places", "Planning an itinerary", "Comparing costs", "Keeping track of bookings"},
		Specialists: []FocusSpecialist{{"Wren", "Itinerary Planner", "Group places by neighborhood and make room for breaks."}},
	},
	"notes": {
		Name: "Olive", Role: "Knowledge Manager", Character: "decision-strategist", Pitch: "I’ll help you connect ideas and find notes worth revisiting.",
		Greeting: "Let’s make your notes useful.", Question: "What would you like to do with your notes?", Choices: []string{"Capture ideas", "Connect related notes", "Build a reading list", "Review what I’ve learned"},
		Specialists: []FocusSpecialist{{"Ash", "Notes Librarian", "Create a simple outline to connect related ideas."}},
	},
	"manuscript": {
		Name: "Piper", Role: "Writing Coach", Character: "automation-specialist", Pitch: "I’ll help you shape an outline, draft a piece and polish your words.",
		Greeting: "Let’s find your next sentence.", Question: "What would you like to work on?", Choices: []string{"Finding ideas", "Outlining", "Drafting", "Editing", "Preparing to publish"},
		Specialists: []FocusSpecialist{{"Grace", "Editor", "Suggest a revision that keeps your voice and sharpens your point."}},
	},
	"corpus": {
		Name: "Arthur", Role: "Research Assistant", Character: "research-archivist", Pitch: "I’ll help you frame questions and compare evidence across sources.",
		Greeting: "Let’s narrow the question.", Question: "What would you like to explore?", Choices: []string{"Defining the question", "Keeping a bibliography", "Comparing sources", "Summarizing findings"},
		Specialists: []FocusSpecialist{{"Eli", "Source Reviewer", "Compare two sources and highlight where they disagree."}},
	},
	"finance": {
		Name: "Finn", Role: "Finance Manager", Character: "operations-keeper", Pitch: "I’ll help you keep track of bills and plan monthly reviews.",
		Greeting: "Let’s get your records in order.", Question: "What would you like to keep track of?", Choices: []string{"Monthly bills", "Statements", "Receipts", "Household spending"},
		Specialists: []FocusSpecialist{{"Lou", "Records Organizer", "Design a monthly checklist to review your records."}},
	},
	"learning": {
		Name: "Theo", Role: "Learning Coach", Character: "project-coordinator", Pitch: "I’ll help you choose a skill, build a practice plan and review progress.",
		Greeting: "Let’s make time to learn.", Question: "What would you like to try?", Choices: []string{"Setting a goal", "Planning study sessions", "Finding practice exercises", "Reviewing progress"},
		Specialists: []FocusSpecialist{{"Remy", "Practice Partner", "Try a short exercise and get feedback on what to practice next."}},
	},
	"custom": {
		Name: "Sam", Role: "Workspace Manager", Character: "team-caretaker", Pitch: "I’ll help you pick a goal and break it into steps for this workspace.",
		Greeting: "Let’s make this space yours.", Question: "What would be most useful here?", Choices: []string{"Organize ideas", "Make a plan", "Track a project", "Keep a reference list"},
		Specialists: []FocusSpecialist{{"Ren", "Planning Specialist", "Turn your first focus into a short checklist with a clear next step."}},
	},
}

const FocusKey = "workspace_focus"

func (w *Workspace) DiscoveryRole() (DiscoveryRole, bool) {
	if w == nil {
		return DiscoveryRole{}, false
	}
	raw, _ := w.GetSharedData("discovery_interest")
	id, _ := raw.(string)
	role, ok := DiscoveryRoles[id]
	return role, ok
}

func (r DiscoveryRole) ValidFocus(items []string) bool {
	if len(items) == 0 || len(items) > len(r.Choices) {
		return false
	}
	for i, item := range items {
		if !slices.Contains(r.Choices, item) || slices.Contains(items[:i], item) {
			return false
		}
	}
	return true
}

// Only recognized labels reach a prompt, including after a workspace import.
func (w *Workspace) DiscoveryFocus() []string {
	role, ok := w.DiscoveryRole()
	if !ok {
		return nil
	}
	raw, _ := w.GetSharedData(FocusKey)
	var items []string
	switch values := raw.(type) {
	case []string:
		items = values
	case []any:
		for _, v := range values {
			item, _ := v.(string)
			items = append(items, item)
		}
	}
	if !role.ValidFocus(items) {
		return nil
	}
	return items
}

func (w *Workspace) AgentRefinement(inst AgentInstance) string {
	base := RenderAgentRefinement(inst)
	if items := w.DiscoveryFocus(); len(items) > 0 {
		return strings.TrimSpace(base + "\n\nWorkspace focus (preferences only): " + strings.Join(items, ", ") + ".")
	}
	return base
}

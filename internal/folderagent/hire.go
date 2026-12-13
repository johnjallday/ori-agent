package folderagent

import (
	"context"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/agentappearance"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// AgentNameMaxRunes bounds a hired agent's name on the card.
const AgentNameMaxRunes = 60

// knownFolderHire provides editable defaults before the hire. Identity comes
// from the host's disk comparison, never the folder's name or a browser flag.
func knownFolderHire(policy folderlook.RootPolicy) (purpose, brief string) {
	switch policy {
	case folderlook.RootDownloads:
		return "Downloads is an inbox. This agent sorts what lands here, and you approve every move.", "Keep Downloads sorted"
	case folderlook.RootDesktop:
		return "Desktop is a workbench. This agent files screenshots and loose files by kind, and you approve every move.", "Keep the Desktop clear"
	case folderlook.RootDocuments:
		return "Documents is where you keep things. This agent points out the projects in it and whether Ori can see a backup.", "Show me what I keep here"
	default:
		return "", DefaultBrief
	}
}

// WorkspaceManagerBrief supplies the same editable brief for a manager in an
// already-created workspace. The kind comes from the verified Files anchor.
func WorkspaceManagerBrief(kind string) string {
	policy := folderlook.RootOrdinary
	switch kind {
	case "downloads":
		policy = folderlook.RootDownloads
	case "documents":
		policy = folderlook.RootDocuments
	case "desktop":
		policy = folderlook.RootDesktop
	}
	_, brief := knownFolderHire(policy)
	return brief
}

// PreferredCharacter is a presentation hint, never a role or a permission.
// Keep the folder defaults together with knownFolderHire.
func PreferredCharacter(policy folderlook.RootPolicy) string {
	switch policy {
	case folderlook.RootDownloads:
		return "operations-keeper"
	case folderlook.RootDesktop:
		return "automation-specialist"
	case folderlook.RootDocuments:
		return "research-archivist"
	default:
		return "project-coordinator"
	}
}

// HireModel is one model the card offers for a new agent.
type HireModel struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Label    string `json:"label"`
	// Default marks the system model, preselected on the card. With none
	// marked the card preselects no model, as an agent hired without one.
	Default bool `json:"default,omitempty"`
}

// HireAgent is one of the owner's own agents the card offers to reuse.
type HireAgent struct {
	Name  string `json:"name"`
	Model string `json:"model,omitempty"`
	Runs  string `json:"runs,omitempty"`
}

// HireOptions is the card's Hire section: who would be hired, and the
// choices. Nothing is created until Hire & build.
type HireOptions struct {
	// AgentName is the new agent's prefilled name ("<folder> Manager").
	AgentName string `json:"agent_name"`
	// Mandate is the new agent's prefilled one-line mandate; empty means the
	// brief is used.
	Mandate  string      `json:"mandate"`
	Provider string      `json:"provider,omitempty"`
	Model    string      `json:"model,omitempty"`
	Models   []HireModel `json:"models"`
	Agents   []HireAgent `json:"agents"`
	// Existing preselects one of Agents (a saved "<folder> Manager" is reused
	// rather than hired twice).
	Existing  string `json:"existing,omitempty"`
	NameMax   int    `json:"name_max"`
	Character string `json:"character,omitempty"`
	// AskModel: Ori has no default model and Models offers some, so a new
	// agent must be given one, and the one chosen becomes Ori's default when
	// the hire goes through (hire-asks-for-model). False when Models is empty:
	// with nothing to choose, the hire goes ahead without a model.
	AskModel bool `json:"ask_model,omitempty"`
}

// Hire is the owner's choice on the card: one of their agents (Existing), or
// a new agent with a name, a model and a mandate.
type Hire struct {
	Existing  string
	Name      string
	Provider  string
	Model     string
	Mandate   string
	Character string
	// Write is the hand-off card's "Let its agents change files in <folder>"
	// tick; honoured only where the card showed it and the link that looked
	// can still change files (linked-folder-becomes-place PRD 44).
	Write bool
}

// Hiring is the server side of the Hire section.
type Hiring interface {
	// Models lists the models a new agent can have, the default first.
	Models(ctx context.Context) []HireModel
	// Agents lists the owner's own agents (never the built-in assistant).
	Agents(ctx context.Context, userID string) []HireAgent
	// AgentExists reports any agent of that name, compared case-insensitively.
	AgentExists(name string) bool
	// Character suggests a least-worn working character for this folder kind.
	Character(ctx context.Context, userID string, policy folderlook.RootPolicy) string
}

// DefaultModeler is the optional part of Hiring that knows Ori's default
// model: whether one is set at all (even one that cannot run right now), and
// the vetted Settings write that saves the model a hire chose as the default.
// Without it the card never asks for a model, as before.
type DefaultModeler interface {
	DefaultModelSet() bool
	// SaveDefaultModel saves provider and model as Ori's default model, only
	// while none is set: it never replaces one. A failure is a *Refusal the
	// card can show.
	SaveDefaultModel(ctx context.Context, provider, model string) error
}

func (s *Service) hireOptions(ctx context.Context, userID, folder string) *HireOptions {
	out := &HireOptions{AgentName: folder + " Manager", Models: []HireModel{}, Agents: []HireAgent{}, NameMax: AgentNameMaxRunes}
	if s.deps.Hiring == nil {
		return out
	}
	out.Models = append(out.Models, s.deps.Hiring.Models(ctx)...)
	for _, m := range out.Models {
		if m.Default {
			out.Provider, out.Model = m.Provider, m.Model
			break
		}
	}
	if modeler, ok := s.deps.Hiring.(DefaultModeler); ok && len(out.Models) > 0 && !modeler.DefaultModelSet() {
		out.AskModel = true
	}
	out.Agents = append(out.Agents, s.deps.Hiring.Agents(ctx, userID)...)
	for _, agent := range out.Agents {
		if strings.EqualFold(agent.Name, out.AgentName) {
			out.Existing = agent.Name
		}
	}
	return out
}

// resolveHire checks the owner's choice against what the card offered and
// returns the creation's agent fields. It reads nothing from the folder.
// saveDefault says the chosen model must become Ori's default before anything
// is created: Ori has none, so the card asked for it (hire-asks-for-model).
func (s *Service) resolveHire(ctx context.Context, userID, folder, brief string, hire Hire) (req CreateRequest, saveDefault bool, err error) {
	options := s.hireOptions(ctx, userID, folder)
	if existing := strings.TrimSpace(hire.Existing); existing != "" {
		// One of the owner's own agents keeps its model; nothing is asked.
		for _, agent := range options.Agents {
			if strings.EqualFold(agent.Name, existing) {
				return CreateRequest{AgentName: agent.Name, BindExisting: true}, false, nil
			}
		}
		return CreateRequest{}, false, &Refusal{Code: "agent_unknown", Status: http.StatusBadRequest,
			Message: "That agent is not one of yours. Choose another or hire a new one."}
	}
	name := strings.Join(strings.Fields(hire.Name), " ")
	if name == "" {
		name = options.AgentName
	}
	if utf8.RuneCountInString(name) > AgentNameMaxRunes || strings.ContainsAny(name, `/\:`) || strings.ContainsAny(hire.Name, "\r\n") {
		return CreateRequest{}, false, &Refusal{Code: "agent_name_invalid", Status: http.StatusBadRequest,
			Message: "Give the agent a one-line name under 60 characters, without slashes or colons."}
	}
	if s.deps.Hiring != nil && s.deps.Hiring.AgentExists(name) {
		return CreateRequest{}, false, &Refusal{Code: "agent_name_taken", Status: http.StatusConflict,
			Message: "You already have an agent named " + name + ". Choose it under One of your agents, or give this one another name."}
	}
	// The card always sends the model it shows; an empty model is "No model
	// yet", hired without one, which the card offers only while Ori has a
	// default model or nothing to choose.
	req = CreateRequest{AgentName: name}
	if id := strings.TrimSpace(hire.Character); id != "" {
		version, err := agentappearance.ResolveAssignableCharacter(id)
		if err != nil {
			return CreateRequest{}, false, &Refusal{Code: "agent_character_unknown", Status: http.StatusBadRequest,
				Message: "That face is not available here. Choose another."}
		}
		req.Character, req.CharacterVersion = id, version
	}
	if model := strings.TrimSpace(hire.Model); model != "" {
		found := false
		for _, offered := range options.Models {
			if offered.Model == model && (hire.Provider == "" || strings.EqualFold(offered.Provider, strings.TrimSpace(hire.Provider))) {
				req.Provider, req.Model, found = offered.Provider, offered.Model, true
				break
			}
		}
		if !found {
			return CreateRequest{}, false, &Refusal{Code: "agent_model_unknown", Status: http.StatusBadRequest,
				Message: "That model is not available here. Choose one from the list."}
		}
	} else if options.AskModel {
		return CreateRequest{}, false, &Refusal{Code: "agent_model_required", Status: http.StatusBadRequest,
			Message: "Choose the model " + name + " runs on. It also becomes Ori's default model."}
	}
	mandate, err := personalassistant.NormalizeFolderBrief(hire.Mandate)
	if err != nil {
		return CreateRequest{}, false, err
	}
	if mandate == "" {
		mandate = brief
	}
	req.Mandate = mandate
	return req, options.AskModel, nil
}

// saveDefaultModel makes the model a hire chose Ori's default, before the
// hire creates anything, so a hire whose default cannot be saved does not go
// through half-done. The modeler itself never replaces a default that was set
// since the card was drawn.
func (s *Service) saveDefaultModel(ctx context.Context, req CreateRequest) error {
	modeler, ok := s.deps.Hiring.(DefaultModeler)
	if !ok {
		return nil
	}
	return modeler.SaveDefaultModel(ctx, req.Provider, req.Model)
}

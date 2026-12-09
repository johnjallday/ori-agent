package projecttemplates

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/promptvars"
	"github.com/johnjallday/ori-agent/internal/types"
)

// ErrInvalidPromptVariable reports a template agent whose system prompt uses a
// variable outside the closed vocabulary. Callers map it to a client error.
var ErrInvalidPromptVariable = errors.New("invalid prompt variable")

// ErrRosterRequired reports an attempt to save a template roster with no
// agents. Every template must declare at least one agent (the first is the
// entry agent); templates created before this rule surface a load-time warning
// instead of failing, and workspace creation auto-creates a fallback manager.
var ErrRosterRequired = errors.New("template must declare at least one agent; the first agent is the entry agent")

// MaxTemplateAgents caps how many agents a single template may declare. Extra
// entries beyond the cap are dropped during normalization rather than failing
// the load: a roster this large would slow workspace creation and is an easy
// abuse vector for an imported template. The cap is a soft limit (drop-extra),
// not a load error.
const MaxTemplateAgents = 10

// AgentSpec declares one reusable agent a template recommends and attaches to a
// workspace created from it. Like ToolDefaults, this package carries the spec as
// data only — it never creates or resolves agents. Role/Model/Provider are
// trimmed and carried verbatim; canonicalizing them against the real agent enums
// and resolving empty values to defaults happens in the workspace-creation layer,
// keeping this file-copy engine domain-blind. The first surviving entry becomes
// the workspace's primary routing agent; the rest are workspace specialists.
//
// Type is the retired agent type. The key is accepted and ignored because plugin
// manifests decode with DisallowUnknownFields. Nothing interprets it;
// normalization only trims it so manifest-derived revisions stay stable.
type AgentSpec struct {
	Name         string                 `json:"name"`
	Role         string                 `json:"role,omitempty"`
	Type         string                 `json:"type,omitempty"` // retired: accepted and ignored, see above
	SystemPrompt string                 `json:"system_prompt,omitempty"`
	Model        string                 `json:"model,omitempty"`
	Provider     string                 `json:"provider,omitempty"`
	Appearance   *types.AgentAppearance `json:"appearance,omitempty"`
	Tools        ToolDefaults           `json:"tools"`
	// ReasoningEffort is a creation-time choice from the Create forms (a
	// template agent override or a role fill), never part of the authorable
	// blueprint: it is not decoded, encoded, or digested.
	ReasoningEffort string `json:"-"`
	// HostRoleID and HostRoleLabel give a host-owned synthetic roster (Blank's
	// manager) a role identity that does not follow the agent's proposed name.
	// That name is derived from the workspace name, so a name-derived role id
	// would change when the workspace is renamed and strand the slot. They are
	// never part of an authorable blueprint: not decoded, encoded, or digested.
	HostRoleID    string `json:"-"`
	HostRoleLabel string `json:"-"`
	// HostRoleDescription is that role's line in a roster, written for the
	// person choosing who fills it. Without one, the roster cuts a line from
	// the system prompt, which speaks to the agent ("You are…"). Never part of
	// an authorable blueprint either.
	HostRoleDescription string `json:"-"`
}

// normalizeAgentSpecs cleans a raw roster: it trims string fields, drops entries
// with a blank name, de-duplicates by case-insensitive name (keeping the first
// occurrence), preserves declaration order (the first survivor is the entry
// agent — order is never sorted), normalizes each agent's tool lists, and caps
// the roster at MaxTemplateAgents. A nil/empty input (or one that normalizes
// away entirely) returns nil so a template with no agents stays a no-op.
func normalizeAgentSpecs(specs []AgentSpec) []AgentSpec {
	if len(specs) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(specs))
	out := make([]AgentSpec, 0, len(specs))
	for _, s := range specs {
		name := strings.TrimSpace(s.Name)
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		appearance := s.Appearance.Clone()
		if appearance != nil {
			appearance.Normalize()
		}
		out = append(out, AgentSpec{
			Name:         name,
			Role:         strings.TrimSpace(s.Role),
			Type:         strings.TrimSpace(s.Type),
			SystemPrompt: strings.TrimSpace(s.SystemPrompt),
			Model:        strings.TrimSpace(s.Model),
			Provider:     strings.TrimSpace(s.Provider),
			Appearance:   appearance,
			Tools:        normalizeToolDefaults(s.Tools),
		})
		if len(out) >= MaxTemplateAgents {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ValidateAgentPrompts rejects any agent whose system prompt references a
// variable outside the closed vocabulary, returning an error naming the first
// offending variable and the agent (PRD FR23). Called at roster save / import so
// an invalid template never reaches runtime; template loading/listing does NOT
// call this, so one bad template cannot crash the library view.
func ValidateAgentPrompts(specs []AgentSpec) error {
	for _, s := range specs {
		unknown := promptvars.Unknown(s.SystemPrompt)
		if len(unknown) == 0 {
			continue
		}
		name := strings.TrimSpace(s.Name)
		if name == "" {
			name = "(unnamed)"
		}
		return fmt.Errorf("%w: agent %q uses unknown prompt variable {{%s}} — only the documented variables are allowed", ErrInvalidPromptVariable, name, unknown[0])
	}
	return nil
}

// SetAgents writes the `agents` block in a template's template.json, preserving
// every other key. The roster is normalized first; a roster that normalizes to
// empty is rejected with ErrRosterRequired — every template must keep at least
// one agent (the first is the entry agent). Like the tools writer, this stores
// agent specs as data and never creates agents.
func SetAgents(libDir, id string, agents []AgentSpec) (Template, error) {
	return SetAgentsWithGuard(libDir, id, agents, nil, defaultRuntimeCatalog())
}

func SetAgentsWithGuard(libDir, id string, agents []AgentSpec, guard UserSetupQuestMutationGuard, catalog RuntimeCatalog) (Template, error) {
	release, err := acquireManifestMutationLock(libDir)
	if err != nil {
		return Template{}, err
	}
	defer release()
	tpl, err := FindLibraryTemplateWithCatalog(libDir, id, catalog)
	if err != nil {
		return Template{}, err
	}

	normalized := normalizeAgentSpecs(agents)
	if len(normalized) == 0 {
		return Template{}, ErrRosterRequired
	}
	if err := ValidateAgentPrompts(normalized); err != nil {
		return Template{}, err
	}

	// manifestPath is the resolved library template's folder (FindLibraryTemplate
	// rejects ids outside the library) joined with the fixed ManifestFileName.
	manifestPath := filepath.Join(tpl.Path, ManifestFileName)
	raw := map[string]any{}
	if data, err := os.ReadFile(manifestPath); err == nil { // #nosec G304 -- manifestPath is libDir/<validated id>/template.json, not user-controlled
		_ = json.Unmarshal(data, &raw)
	}

	encoded, err := json.Marshal(normalized)
	if err != nil {
		return Template{}, fmt.Errorf("failed to encode agents: %w", err)
	}
	var v any
	_ = json.Unmarshal(encoded, &v)
	raw["agents"] = v

	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return Template{}, fmt.Errorf("failed to encode manifest: %w", err)
	}
	var candidateManifest manifest
	if err := json.Unmarshal(data, &candidateManifest); err != nil {
		return Template{}, fmt.Errorf("failed to validate effective manifest: %w", err)
	}
	candidate := newTemplateWithManifest(tpl.Path, candidateManifest, catalog)
	if guard != nil {
		if err := guard(tpl, candidate); err != nil {
			return Template{}, err
		}
	}
	if err := writeManifestAtomic(manifestPath, append(data, '\n')); err != nil {
		return Template{}, err
	}
	return candidate, nil
}

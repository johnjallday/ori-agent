package sessionhttp

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/agentappearance"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type everydayHire struct {
	WorkspaceID string `json:"workspace_id"`
	Review      string `json:"review"`
	Name        string `json:"name"`
	Character   string `json:"character"`
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	// Only a found place's role takes these: a new manager's brief, or one of the
	// person's own agents instead of a new one.
	Brief    string `json:"brief,omitempty"`
	Existing string `json:"existing,omitempty"`
}

const (
	hireChanged     = "This role changed. Reopen Quick setup to check the workspace."
	hireTaken       = "That name is already in use. Choose a different name."
	hireUnavailable = "Couldn’t verify this hire. Retry to check the saved team."
	hireAgentGone   = "That agent changed or can’t be chosen any more. Choose again."
	hireBrief       = "Write a brief of up to 300 characters, without passwords or keys."
)

// fits says a choice has the shape its role takes. An agent the person already
// has brings its own name, face, model and brief.
func (c everydayHire) fits(key string) bool {
	if slices.Contains(everydayKeys[:], key) {
		return c.Brief == "" && c.Existing == ""
	}
	return everydayFoundKey.MatchString(key) && (c.Existing == "" || c.Name+c.Character+c.Provider+c.Model+c.Brief == "")
}

// brief is the brief a new manager is hired with, or "" when it cannot be.
func (c everydayHire) brief() string {
	brief, err := personalassistant.NormalizeFolderBrief(c.Brief)
	if err != nil {
		return ""
	}
	return brief
}

// requestedRoles adds a row for each hire whose place is no longer on the list:
// its folder changed, or its workspace is gone. The place comes from the saved
// workspaces, never from the request.
func (h *Handler) requestedRoles(owner, hq string, hires map[string]everydayHire, rows []everydayFolder) []everydayFolder {
	var added []everydayPlace
	for _, key := range slices.Sorted(maps.Keys(hires)) {
		if slices.ContainsFunc(rows, func(row everydayFolder) bool { return row.Key == key }) {
			continue
		}
		if added == nil {
			added = h.addedPlaces(owner, hq)
		}
		row := everydayFolder{Key: key, found: true}
		if i := slices.IndexFunc(added, func(place everydayPlace) bool { return place.key == key }); i >= 0 {
			row = h.foundFolder(added[i], h.everydayGuards(), owner, hq, "")
		}
		row.HireProblem = cmp.Or(row.Problem, hireChanged)
		rows = append(rows, row)
	}
	return rows
}

// Check the whole requested team for name collisions before the first write.
// A changed folder or a failed write is local to that role, and so is a found
// place's own bad choice; the response always carries the saved state of the
// other workspaces.
func (h *Handler) hireEveryday(ctx context.Context, owner string, req everydayRequest, rows []everydayFolder, models []folderagent.HireModel) {
	profiles := store.ReadStaffingSnapshot(ctx, h.agentStore)
	// Profiles that are there already: a hire that stopped halfway, or an agent
	// the person chose.
	chosen := make(map[string]store.StaffingSelection)
	names := make(map[string]*everydayFolder)
	var taken []string
	if h.agentStore != nil {
		taken = h.agentStore.ListAgents()
	}
	var agents []everydayAgent
	if profiles.Complete {
		agents = h.everydayAgents(ctx, owner, profiles)
	}
	invalid := false
	for i := range rows {
		row := &rows[i]
		choice, selected := req.Hires[row.Key]
		if !selected || row.HireProblem != "" {
			continue
		}
		if row.WorkspaceID != choice.WorkspaceID || row.Problem != "" {
			row.HireProblem = hireChanged
			continue
		}
		// A response can be lost after attachment. Report the current holder,
		// not a second hire or an attempt to impose the old display name.
		if row.Manager != "" {
			continue
		}
		if row.HireReview != choice.Review {
			row.HireProblem = hireChanged
			continue
		}
		if !profiles.Complete || h.workspaceTaskStore == nil {
			row.HireProblem = hireUnavailable
			continue
		}
		if choice.Existing != "" {
			// Seated, not adopted: the same agent may take several places.
			index := slices.IndexFunc(agents, func(a everydayAgent) bool { return a.Name == choice.Existing })
			if index < 0 {
				row.HireProblem = hireAgentGone
				continue
			}
			chosen[row.Key] = store.StaffingSelection{Name: agents[index].Name, Witness: agents[index].witness}
			continue
		}
		source, ok := h.pendingEverydayProfile(*row, profiles)
		if !ok {
			row.HireProblem = hireUnavailable
			continue
		}
		if source.Name != "" {
			if req.FirstSteps && source.Name != choice.Name {
				row.HireProblem = "An earlier hire is unfinished. Check its saved name before continuing."
				continue
			}
			chosen[row.Key] = source
			continue
		}
		name := strings.ToLower(choice.Name)
		if other := names[name]; other != nil {
			other.HireProblem, row.HireProblem = hireTaken, hireTaken
			invalid = invalid || !other.found
		} else {
			row.HireProblem = choice.validate(taken, models)
			if row.found && row.HireProblem == "" && choice.brief() == "" {
				row.HireProblem = hireBrief
			}
		}
		names[name] = row
		invalid = invalid || (row.HireProblem != "" && !row.found)
	}
	if invalid {
		return
	}
	for i := range rows {
		row := &rows[i]
		choice, selected := req.Hires[row.Key]
		if !selected || row.HireProblem != "" || row.Manager != "" {
			continue
		}
		if ctx.Err() != nil {
			row.HireProblem = hireUnavailable
			continue
		}
		h.attachEveryday(context.WithoutCancel(ctx), owner, req.HQ, row, choice, chosen[row.Key])
	}
}

func (c everydayHire) validate(taken []string, models []folderagent.HireModel) string {
	if c.Name == "" || c.Name != strings.Join(strings.Fields(c.Name), " ") || c.Name == "." || c.Name == ".." ||
		utf8.RuneCountInString(c.Name) > folderagent.AgentNameMaxRunes || strings.ContainsAny(c.Name, `/\:`) || strings.IndexFunc(c.Name, unicode.IsControl) >= 0 {
		return "Choose a one-line name of up to 60 characters without slashes or colons."
	}
	// Exact /api/agents routes are reserved even with an empty roster.
	if strings.EqualFold(c.Name, "catalog") || strings.EqualFold(c.Name, "hire") || slices.ContainsFunc(taken, func(name string) bool { return strings.EqualFold(name, c.Name) }) {
		return hireTaken
	}
	if _, err := agentappearance.ResolveAssignableCharacter(c.Character); err != nil {
		return "Choose an available appearance."
	}
	if (c.Model != "" || c.Provider != "") && !slices.ContainsFunc(models, func(m folderagent.HireModel) bool {
		return m.Provider == c.Provider && m.Model == c.Model
	}) {
		return "Choose an available model."
	}
	return ""
}

// The definition may have landed just before a crash. Its root source and
// the exact vacancy must agree, even if the agent has since been renamed.
func (h *Handler) pendingEverydayProfile(row everydayFolder, snapshot store.StaffingSnapshot) (store.StaffingSelection, bool) {
	var found store.StaffingSelection
	for _, candidate := range snapshot.Profiles {
		profile, ok := h.agentStore.GetAgent(candidate.Name)
		if !ok || profile == nil {
			return found, false
		}
		if !profile.WorkspaceManager.ManagesWorkspace(row.WorkspaceID) {
			continue
		}
		if profile.WorkspaceManager.EverydayReview != row.HireReview || found.Name != "" {
			return found, false
		}
		found = store.StaffingSelection{Name: candidate.Name, Witness: candidate.Witness}
	}
	return found, true
}

func (h *Handler) attachEveryday(ctx context.Context, owner, hq string, row *everydayFolder, choice everydayHire, source store.StaffingSelection) {
	unlock := projectconnection.LockAttachCommit()
	defer unlock()
	row.HireProblem = hireChanged
	if h.folderManager.EverydayHQ(ctx, owner) != hq {
		return
	}
	fresh, ok := h.everydayRow(*row, owner, hq, "")
	if row.found && fresh.Problem != "" {
		row.HireProblem = fresh.Problem
		return
	}
	if !ok || fresh.WorkspaceID != choice.WorkspaceID || fresh.HireReview != choice.Review {
		return
	}
	row.HireProblem = hireUnavailable
	var seed seedAgentsResult
	if source.Name == "" {
		if _, ok := h.agentStore.(store.StaffingProfileCreator); !ok {
			return
		}
		version, err := agentappearance.ResolveAssignableCharacter(choice.Character)
		if err != nil {
			return
		}
		brief := folderagent.WorkspaceManagerBrief(row.Key)
		if row.found {
			brief = choice.brief()
		}
		config := folderAgentConfig(row.Key, FolderAgentWorkspaceRequest{Mandate: brief, Character: choice.Character, CharacterVersion: version, Provider: choice.Provider, Model: choice.Model})
		config.SystemPrompt = blankWorkspaceManagerPrompt + " Your purpose: " + strings.TrimSuffix(brief, ".") + ". No file access is implied. Never claim to have explored the folder without a reviewed look."
		config.WorkspaceManager = &agent.WorkspaceManagerProvenance{WorkspaceID: row.WorkspaceID, EverydayReview: row.HireReview}
		if err := h.createSeededProfile(ctx, &seed, choice.Name, config); err != nil || len(seed.OwnedSources) != 1 {
			if errors.Is(err, store.ErrStaffingNameTaken) {
				row.HireProblem = hireTaken
			}
			return
		}
		source = seed.OwnedSources[0]
	}
	if h.folderManager.EverydayHQ(ctx, owner) != hq {
		h.rollbackSeededAgents(seed)
		row.HireProblem = hireChanged
		return
	}
	// Use the ordinary source fence and snapshot write, NOT the ordinary
	// fill-role endpoint: that endpoint would also initiate a linked look.
	err := h.updateOrdinaryRoleWithSources(ctx, row.WorkspaceID, []store.StaffingSelection{source}, func(ws *workspace.Workspace) error {
		ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
		if err != nil || ref == nil || ref.Path != row.Path || ws.ParentID != "" || !h.OrdinaryWorkspace(ws) ||
			!h.stillRowsFolder(ws, ref, row, owner, hq) || row.vacancy(ws, owner, hq) != choice.Review {
			return errors.New("everyday vacancy changed")
		}
		ws.AgentInstances = workspace.AgentInstancesFromNames(source.Name)
		lead := &ws.AgentInstances[0]
		lead.Role, lead.RoleID, lead.RoleSource = blankManagerRoleLabel, blankManagerRoleID, workspace.RoleSourceCreated
		if choice.Existing != "" {
			lead.RoleSource = workspace.RoleSourceAssigned
		}
		return ws.SetEntryAgentName(source.Name)
	})
	saved, _ := h.everydayRow(*row, owner, hq, "")
	if saved.WorkspaceID == choice.WorkspaceID && saved.Manager == source.Name {
		saved.Hired = true
		*row = saved
	} else if err != nil {
		h.rollbackSeededAgents(seed)
		if choice.Existing != "" && errors.Is(err, store.ErrStaffingSourceChanged) {
			row.HireProblem = hireAgentGone
		}
	}
}

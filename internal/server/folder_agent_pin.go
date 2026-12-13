package server

import (
	"errors"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The folder agent's Toolbox pin (PRD FR9, decision 3A). During the first
// look its own runtime sees only the anchor binding's listing tools; the
// content tools join in the same step that records Set it up or another look
// started from the report (whatever its button is named). The binding itself
// never changes: the pin is what narrows, and the runtime intersects it with
// the binding's current allowlist.
var (
	folderAgentListingTools = folderagent.ListingTools()
	folderAgentContentTools = []string{"read_file", "read_text_file", "read_media_file", "read_multiple_files"}
)

const (
	folderAgentToolboxName       = "First look"
	folderAgentToolboxProvenance = folderagent.FirstLookProvenance
)

var errFolderAgentNoAnchorBinding = errors.New("the workspace has no anchor binding")

// pinFolderAgentToolbox pins the agent's First look Toolbox: listing tools
// only, or listing plus content tools once the owner chose Set it up or
// started another look from the report. It is idempotent; a widened pin is
// never narrowed again. A Toolbox already made keeps the description it was
// made with.
func pinFolderAgentToolbox(ws *workspace.Workspace, agentName string, readContents bool) error {
	if ws == nil {
		return errors.New("no workspace")
	}
	instance, ok := ws.FindAgentInstance(agentName, "")
	if !ok || instance == nil {
		return errors.New("the folder's agent is not in this workspace")
	}
	bindingID := ""
	for _, binding := range ws.GetMCPBindings() {
		if binding.Alias == workspace.AnchorFolderMCPAlias {
			bindingID = binding.ID
			break
		}
	}
	if bindingID == "" {
		return errFolderAgentNoAnchorBinding
	}
	tools := append([]string(nil), folderAgentListingTools...)
	if readContents {
		tools = append(tools, folderAgentContentTools...)
	}
	toolboxID := "folder-agent-" + instance.ID
	refs := []workspace.ToolboxMCPRef{{BindingID: bindingID, AllowedTools: tools, Required: true}}

	current, exists := ws.GetToolbox(toolboxID)
	switch {
	case !exists:
		name := folderAgentToolboxName
		if _, taken := ws.FindToolboxByName(name); taken {
			name = folderAgentToolboxName + " · " + strings.TrimSpace(agentName)
		}
		created, err := ws.CreateToolbox(workspace.ToolboxDefinition{
			ID: toolboxID, Name: name, Status: workspace.ToolboxStatusActive,
			Description: "What " + agentName + " may use on the folder: listing only, until you choose Set it up or start another look from its report.",
			MCPBindings: refs, Provenance: folderAgentToolboxProvenance, Actor: "Ori",
		})
		if err != nil {
			return err
		}
		current = created
	case readContents && !pinReadsContents(current):
		updated, err := ws.SaveToolboxVersion(toolboxID, current.Skills, refs, folderAgentToolboxProvenance, "Ori")
		if err != nil {
			return err
		}
		current = updated
	}
	_, err := ws.SetToolboxAssignment(workspace.AgentToolboxAssignment{
		AgentInstanceID: instance.ID, ToolboxID: current.ID, ToolboxVersion: current.Version,
		Provenance: folderAgentToolboxProvenance, Actor: "Ori",
	})
	return err
}

func pinReadsContents(def *workspace.ToolboxDefinition) bool {
	for _, ref := range def.MCPBindings {
		if slices.Contains(ref.AllowedTools, folderAgentContentTools[0]) {
			return true
		}
	}
	return false
}

type folderAgentPins struct{ store workspace.Store }

// Release removes the agent's first-look assignment so it works with the
// workspace's tools, including those Set it up just added. The Toolbox
// itself stays in the workspace's history.
func (p folderAgentPins) Release(workspaceID, agentName string) error {
	return p.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		instance, ok := ws.FindAgentInstance(agentName, "")
		if !ok || instance == nil {
			return nil
		}
		assignment, ok := ws.GetToolboxAssignment(instance.ID)
		if !ok || assignment == nil || assignment.ToolboxID != "folder-agent-"+instance.ID {
			return nil
		}
		return ws.DeleteToolboxAssignment(instance.ID)
	})
}

// Activate the dormant connection and pin the listing-only recipe in the
// same update. Never make an enabled, unpinned intermediate state durable.
func (p folderAgentPins) PinEveryday(review folderagent.EverydayLook) error {
	return p.store.Update(review.WorkspaceID, func(ws *workspace.Workspace) error {
		current, ok := folderagent.ReviewEverydayLook(ws)
		if !ok || current != review {
			return errFolderAgentNoAnchorBinding
		}
		binding := ws.MCPBindings[0]
		binding.Enabled = true
		if err := ws.UpsertProvisionedMCPBinding(binding); err != nil {
			return err
		}
		return pinFolderAgentToolbox(ws, review.Agent, false)
	})
}

// The workspace can change after the start request and before this write.
func (p folderAgentPins) PinAssigned(workspaceID, agentName string) error {
	return p.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		lead, ok := ws.FindUniqueAgentInstance(agentName, "")
		if !ok {
			return errors.New("the assigned agent changed")
		}
		for _, b := range ws.GetMCPBindings() {
			if b.Alias == workspace.AnchorFolderMCPAlias && b.Enabled && folderagent.ListingPinAllowed(ws, lead.ID, b.ID) {
				return pinFolderAgentToolbox(ws, agentName, false)
			}
		}
		return errors.New("the anchor binding or assigned toolbox changed")
	})
}

func (p folderAgentPins) Pin(workspaceID, agentName string, readContents bool) error {
	return p.store.Update(workspaceID, func(ws *workspace.Workspace) error {
		return pinFolderAgentToolbox(ws, agentName, readContents)
	})
}

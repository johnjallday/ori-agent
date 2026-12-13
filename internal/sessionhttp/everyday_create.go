package sessionhttp

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/agentappearance"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/session"
)

// Internal only. The public workspace creator has no switch for choosing a
// workspace ID, overriding an owner, or claiming a Quick setup receipt.
type everydayCreateKey struct{}
type everydayCreate struct {
	id, owner, hq string
	folder        everydayFolder
}

func everydayID(review string) string {
	return uuid.NewHash(sha256.New(), uuid.NameSpaceURL, []byte("ori:everyday:"+review), 8).String()
}

func (h *Handler) setupEveryday(ctx context.Context, owner, hq string, row *everydayFolder, review string) {
	row.Review = ""
	if row.Problem != "" {
		return
	}
	if row.witness(owner, hq) != review {
		*row = everydayFolder{Key: row.Key, Problem: "The folder changed. Reopen Quick setup to review its location."}
		return
	}
	id := everydayID(review)
	if row.WorkspaceID != "" {
		// Includes a lost response, and a parallel ordinary create. Never
		// re-staff or change permissions on either one.
		row.Added = row.WorkspaceID == id
		return
	}
	row.Problem = "Couldn’t finish setup. Retry to check this folder."
	if ctx.Err() != nil || h.agentStore == nil || h.folderManager.EverydayHQ(ctx, owner) != hq {
		return
	}
	base := map[string]string{"documents": "Documents", "downloads": "Downloads", "desktop": "Desktop"}[row.Key]
	name := base
	for i := 2; h.WorkspaceNameTaken(ctx, name); i++ {
		if i > 100 {
			return
		}
		name = fmt.Sprintf("%s %d", base, i)
	}
	// Finish one confirmed entry even if the connection drops. Do not start
	// later entries on a cancelled request. A late error (e.g. welcome
	// registration) cannot undo a durable row, sidecar and manager.
	quick := everydayCreate{id: id, owner: owner, hq: hq, folder: *row}
	createCtx := context.WithValue(context.WithoutCancel(ctx), everydayCreateKey{}, quick)
	_, createErr := h.createFromTemplate(createCtx, createWorkspaceRequest{Name: name, AnchorPath: row.Path})
	for _, result := range h.everydayFolders(owner, "") {
		if result.Key != row.Key || result.witness(owner, hq) != review || result.WorkspaceID == "" || result.Problem != "" {
			continue
		}
		if result.WorkspaceID != id && createErr == nil {
			return
		}
		result.Added = result.WorkspaceID == id
		*row = result
		return
	}
}

// Re-resolve both at preflight and inside the ordinary attach commit lock.
// The pending primary row must not conflict with its own sidecar. Unlike
// validateAnchorPath this path refuses a portable marker without reading it.
func (h *Handler) validateCreationAnchor(ctx context.Context, path, ignoreID string) (string, *anchorPathError) {
	quick, ok := ctx.Value(everydayCreateKey{}).(everydayCreate)
	if !ok {
		return h.validateAnchorPath(path, ignoreID)
	}
	if (ignoreID == "" || ignoreID == quick.id) && h.folderManager.EverydayHQ(ctx, quick.owner) == quick.hq {
		for _, row := range h.everydayFolders(quick.owner, ignoreID) {
			if row.Key == quick.folder.Key && row.Path == path && row.identity == quick.folder.identity && row.Problem == "" && row.WorkspaceID == "" {
				return path, nil
			}
		}
	}
	return "", anchorError("folder_review_changed", "The folder changed. Review it again.", http.StatusConflict)
}

func (h *Handler) seedEverydayManager(ctx context.Context, ws *session.Workspace, quick everydayCreate, seed *seedAgentsResult) error {
	// An interrupted operation can have saved the profile before its row.
	// Only the workspace's own provenance can reconcile that gap, not a
	// matching display name. Ambiguous evidence is never a reason to hire.
	var name string
	for _, candidate := range h.agentStore.ListAgents() {
		profile, ok := h.agentStore.GetAgent(candidate)
		if !ok || profile == nil {
			return errors.New("unavailable agent profile")
		}
		if profile.WorkspaceManager.ManagesWorkspace(quick.id) {
			if name != "" {
				return errors.New("ambiguous folder manager")
			}
			name = candidate
		}
	}
	if name == "" {
		name = h.proposeWorkspaceManagerName(ws.Name)
		if name == "" {
			return errors.New("no free folder manager name")
		}
		character := folderagent.PreferredCharacter(h.folderManager.KnownRootPolicy(quick.folder.Path))
		version, err := agentappearance.ResolveAssignableCharacter(character)
		if err != nil {
			return err
		}
		brief := folderagent.WorkspaceManagerBrief(quick.folder.Key)
		config := folderAgentConfig(ws.Name, FolderAgentWorkspaceRequest{Mandate: brief, Character: character, CharacterVersion: version})
		config.SystemPrompt = blankWorkspaceManagerPrompt + " Your purpose: " + brief + ". No file access is implied. Never claim to have explored the folder without a reviewed look."
		config.WorkspaceManager = &agent.WorkspaceManagerProvenance{WorkspaceID: quick.id}
		if h.systemModelReader != nil {
			config.LLMProvider, config.Model = h.systemModelReader.GetSystemModel()
		}
		if err := h.createSeededProfile(ctx, seed, name, config); err != nil {
			return err
		}
	}
	setWorkspaceEntryAgent(ws, name)
	markBlankManagerAttachment(ws, name, true)
	seed.EntrySet = true
	return nil
}

package chathttp

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

// A deliberately read-only dependency. There is no path from chat to a
// reader invocation, permission change, or workspace/desktop open.
type recentManagerProjection interface {
	ManagerGrant(context.Context, string, projectlibrary.ManagerAuthority) (string, error)
	ForManager(context.Context, string, projectlibrary.ManagerAuthority, string) (projectlibrary.ManagerRecents, error)
}

func (h *Handler) SetRecentProjects(service *projectlibrary.RecentProjects) {
	h.recentProjects = service
}

// A grouped Song assistant gets only a canonical navigation destination. No
// catalog rows, reader, or Home grant are consulted to construct this link.
func (h *Handler) recentProjectsOwnerGuidance(r *http.Request, ag *resolvedChatAgent) string {
	if ag == nil || !ag.WorkspaceCopy || ag.WorkspaceTools == nil || h.userProvider == nil || h.workspaceStore == nil || !workspace.ExactLocalOrigin(r) {
		return ""
	}
	p := ag.WorkspaceTools
	if p.taskID != "" || p.workspaceID == "" || p.executingInstanceID == "" {
		return ""
	}
	child, err := h.workspaceStore.Get(p.workspaceID)
	if err != nil || child == nil || child.Status == workspace.StatusTrashed || child.Status == workspace.StatusMissing {
		return ""
	}
	link := child.GetAssistantProjectLink()
	if link == nil || link.ProjectProvider == nil {
		return ""
	}
	key := link.Key.Normalize()
	app, reviewed := folderdigest.ProjectAppForHome(key.PluginID, key.ProgramID)
	if !reviewed || link.ProjectProvider.PluginID != app.ReaderPluginID ||
		link.ProjectProvider.BlueprintID != app.BlueprintID || link.ProjectProvider.BlueprintVersion < app.BlueprintSince ||
		link.ID != workspace.AssistantProjectLinkID(link.StationWorkspaceID, child.ID) || !workspace.AssistantProjectLinkMirrorsAgree(h.workspaceStore, child) {
		return ""
	}
	bound := false
	for _, b := range link.ProjectBindings.Bindings {
		if b.RoleID == app.ProjectRole && b.AgentInstanceID == p.executingInstanceID && b.AgentName == p.executingAgent {
			bound = true
			break
		}
	}
	if !bound {
		return ""
	}
	owner, err := h.userProvider.CurrentUserID(r.Context())
	if err != nil || owner == "" || owner != child.OwnerUserID {
		return ""
	}
	home, err := h.workspaceStore.Get(link.StationWorkspaceID)
	if err != nil || home == nil || home.OwnerUserID != owner || home.Kind != "group" || home.Status == workspace.StatusTrashed || home.Status == workspace.StatusMissing || !workspace.IsCanonicalWorkspaceSlug(home.FolderSlug) {
		return ""
	}
	state := home.GetAssistantProgramState()
	if state == nil || key.OwnerUserID != owner || state.Key.Normalize() != key || !slices.Contains(state.LinkedProjectIDs, child.ID) {
		return ""
	}
	// The panel lives on the Home's page with its Project shelf (home-song-tree
	// R34); the workspace page forwards an older link's anchor there.
	route := "/workspaces/" + url.PathEscape(home.FolderSlug) + "/assistant#" + app.RecentPanelID()
	return fmt.Sprintf("For questions about %[1]s Recent Projects, offer the owner [Refresh from %[1]s](%[2]s) in their Base. This is navigation, not a command. You cannot refresh, read sibling projects, or say what was opened from this project.", app.Name, route)
}

// A nil disclosed set means this turn has not received even an empty view.
// Once it has, follow-ups are reads of the same songs, not arbitrary tools.
type recentChatAccess struct {
	read      func(context.Context) (projectlibrary.ManagerRecents, error)
	disclosed map[string]bool
}

func (p *WorkspaceToolProvider) usedRecentChatView() bool {
	return p != nil && p.recentChat != nil && p.recentChat.disclosed != nil
}

func (a *recentChatAccess) forMatchedEntry(tool toolapi.Tool) toolapi.Tool {
	return &nativeUtilityTool{definition: tool.Definition(), call: func(ctx context.Context, raw string) (string, error) {
		var query struct {
			EntryID string `json:"entry_id"`
		}
		if err := workspacecontinuity.DecodeDocument([]byte(raw), &query, 4096); err != nil || !a.disclosed[query.EntryID] {
			return "", projectlibrary.ErrUnavailable
		}
		// The ordinary detail/session tool checks its own Home Manager authority.
		// Don't release the result if the session, grant or match changed meanwhile.
		result, err := tool.Call(ctx, raw)
		if err != nil {
			return "", err
		}
		current, err := a.read(ctx)
		if err == nil && slices.ContainsFunc(current.Rows, func(r projectlibrary.ManagerRecentRow) bool { return r.ID == query.EntryID }) {
			return result, nil
		}
		return "", projectlibrary.ErrUnavailable
	}}
}

func isRecentChatQuery(raw string) bool {
	var q struct {
		View string `json:"view"`
	}
	return workspacecontinuity.DecodeDocument([]byte(raw), &q, 128) == nil && q.View == "recent_projects"
}

func (h *Handler) attachRecentChatView(r *http.Request, requested *chatRouteContext, route normalizedChatRouteContext, agent executionAgentResolution, ag *resolvedChatAgent) {
	if h.recentProjects == nil || h.userProvider == nil || h.sessionStore == nil || !workspace.ExactLocalOrigin(r) {
		return
	}
	if requested == nil || route.WorkspaceID == "" || requested.WorkspaceID != route.WorkspaceID || route.TaskID != "" ||
		(route.Surface != "workspace_detail" && route.Surface != "workspace_chat") {
		return
	}
	if ag == nil || !ag.WorkspaceCopy || ag.WorkspaceTools == nil || ag.WorkspaceTools.executingInstanceID == "" ||
		!agent.isResolved() || agent.usesCompatibilityFallback() {
		return
	}
	sid := h.getSessionID(r)
	p := ag.WorkspaceTools
	who := p.managerAuthority()
	if sid == "" || who.HomeID != route.WorkspaceID || who.AgentName != agent.Name {
		return
	}
	owner, err := h.userProvider.CurrentUserID(r.Context())
	if err != nil || owner == "" {
		return
	}
	epoch, err := h.recentProjects.ManagerGrant(r.Context(), owner, who)
	if err != nil || epoch == "" {
		return
	}
	ownerForSession := func(ctx context.Context) string {
		session, err := h.sessionStore.GetSession(ctx, sid)
		if err != nil || session == nil || session.ID != sid || session.FolderID != who.HomeID || session.AgentName != who.AgentName {
			return ""
		}
		user, err := h.userProvider.CurrentUserID(ctx)
		if err != nil {
			return ""
		}
		return user
	}
	if ownerForSession(r.Context()) != owner {
		return
	}
	p.recentChat = &recentChatAccess{read: func(ctx context.Context) (projectlibrary.ManagerRecents, error) {
		if p.managerAuthority() != who || ownerForSession(ctx) != owner || r.Context().Err() != nil {
			return projectlibrary.ManagerRecents{}, projectlibrary.ErrUnavailable
		}
		return h.recentProjects.ForManager(ctx, owner, who, epoch)
	}}
}

package sessionhttp

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// chatGuide is the guide of the workspace's current manager, or nil for
// anyone else. The chat handler has already checked the conversation.
func (h *Handler) chatGuide(ctx context.Context, owner, id, name, instance string) (*workspace.Workspace, *baseGuide) {
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.EntryAgentName() != name || instance == "" {
		return nil, nil
	}
	lead, ok := ws.FindUniqueAgentInstance(name, "")
	if !ok || lead.ID != instance {
		return nil, nil
	}
	g, err := h.readManagerGuide(ctx, ws, owner)
	if err != nil {
		return nil, nil
	}
	return ws, g
}

// changeable is false while a BASE.md the owner has not approved is on disk.
// A suggestion must never be the way to replace or approve that file.
func (g *baseGuide) changeable() bool {
	return g.FileStatus == "saved" || g.FileStatus == "new" || g.FileStatus == "missing"
}

// GuideTeaching reports whether this is the current manager of the owner's
// Quick setup Documents workspace, and whether its guide can take a suggestion.
func (h *Handler) GuideTeaching(ctx context.Context, owner, id, name, instance string) (teaches, suggests bool) {
	ws, g := h.chatGuide(ctx, owner, id, name, instance)
	teaches = g != nil && ws.Kind == "workspace"
	return teaches, teaches && g.changeable()
}

// CheckGuideUpdate returns the section title a suggestion would change, or
// what the manager has to correct. It saves nothing.
func (h *Handler) CheckGuideUpdate(ctx context.Context, owner, id, name, instance, section, guidance string) (string, error) {
	ws, g := h.chatGuide(ctx, owner, id, name, instance)
	if g == nil || ws.Kind != "workspace" || !g.changeable() {
		return "", errors.New("the guide can't take a suggestion now; the owner can check it with Teach " + name)
	}
	section = strings.TrimSpace(section)
	if !safeGroupLabel(section) {
		return "", errors.New("section must be a short plain title, without paths or addresses")
	}
	if !welcomeText(guidance, 240) {
		return "", errors.New("guidance must be one line of 240 characters or fewer")
	}
	var titles []string
	if g.Guide != nil {
		for _, p := range g.Guide.Projects {
			if strings.EqualFold(p.Title, section) {
				if p.Description == guidance {
					return "", fmt.Errorf("%q already says this", p.Title)
				}
				return p.Title, nil
			}
			titles = append(titles, p.Title)
		}
	}
	if len(titles) >= maxLookHighlights {
		return "", fmt.Errorf("the guide is full; change one of its sections: %s", strings.Join(titles, ", "))
	}
	return section, nil
}

const guideUpdateOpen = `SELECT 1 FROM chat_guide_updates u JOIN messages m ON m.id=u.message_id JOIN sessions s ON s.id=m.session_id
	WHERE u.message_id=? AND u.state='open' AND u.workspace_id=? AND s.workspace_id=u.workspace_id AND s.agent_name=?`

// openGuideUpdate is sql.ErrNoRows for a suggestion that was settled in
// another window or came from another manager's conversation.
func openGuideUpdate(ctx context.Context, db rowReader, ws *workspace.Workspace, g *baseGuide) error {
	var one int
	return db.QueryRowContext(ctx, guideUpdateOpen, g.update, ws.ID, g.Manager).Scan(&one)
}

// settleGuideUpdate runs in the transaction of the save the owner approved, so
// a suggestion is saved once and never without the guide.
func settleGuideUpdate(ctx context.Context, tx *sql.Tx, ws *workspace.Workspace, g *baseGuide) error {
	if g.update == "" {
		return nil
	}
	if err := openGuideUpdate(ctx, tx, ws, g); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE chat_guide_updates SET state='saved' WHERE message_id=?`, g.update)
	return err
}

// handleGuideUpdateDecline handles POST /api/sessions/{id}/guide-update/decline:
// "Not now" on a suggested change to the guide. It touches no guide.
func (h *Handler) handleGuideUpdateDecline(w http.ResponseWriter, r *http.Request, sessionID string) {
	sessionID, messageID, ok := replyMark(w, r, sessionID)
	if !ok {
		return
	}
	var declined bool
	err := errors.ErrUnsupported
	if updates, ok := h.store.(session.GuideUpdateStore); ok {
		declined, err = updates.DeclineGuideUpdate(r.Context(), sessionID, messageID)
	}
	if err != nil {
		logger.Warn("Guide update could not be declined", logger.Fields{"session_id": sessionID, "message_id": messageID, "error": err})
		_ = orihttp.RespondJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "guide_update_unavailable", "message": "The suggestion could not be dismissed right now."})
		return
	}
	orihttp.WriteJSON(w, map[string]any{"declined": declined})
}

// openUpdateFor is the conversation's newest suggestion while it waits for
// the owner.
func (h *Handler) openUpdateFor(ctx context.Context, sess *session.Session) *session.GuideUpdate {
	updates, ok := h.store.(session.GuideUpdateStore)
	if !ok {
		return nil
	}
	update, err := updates.LatestGuideUpdate(ctx, sess.ID)
	if err != nil {
		logger.Debug("Guide update could not be read", logger.Fields{"session_id": sess.ID, "error": err})
		return nil
	}
	if update == nil || update.State != session.GuideUpdateOpen || update.WorkspaceID != sess.FolderID {
		return nil
	}
	return update
}

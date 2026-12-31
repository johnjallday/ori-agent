package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// Teaching the Documents manager in ordinary chat.
//
// The current manager of the owner's Quick setup Documents workspace is told
// how to work with the guide (BASE.md) and may suggest one change to it beside
// a reply. The tool only records the suggestion on this turn. The host stores
// it with the reply, the drawer shows it as an editable card, and the guide
// changes only when the owner saves that card. Like the offer button, the tool
// exists only in the owner's own drawer turn, and every call checks the
// conversation again.

// GuideTeacher answers for the guide of a Documents workspace. The session
// handler implements it and repeats every ownership check on each call.
type GuideTeacher interface {
	// GuideTeaching reports whether this agent is the current manager of the
	// owner's Documents workspace, and whether its guide can take a suggestion.
	GuideTeaching(ctx context.Context, owner, workspaceID, name, instance string) (teaches, suggests bool)
	// CheckGuideUpdate returns the title of the section a suggestion would
	// change, or what the agent has to correct.
	CheckGuideUpdate(ctx context.Context, owner, workspaceID, name, instance, section, guidance string) (string, error)
}

// SetGuideTeacher connects the Documents guide to its manager's chat.
func (h *Handler) SetGuideTeacher(teacher GuideTeacher) {
	h.guideTeacher = teacher
}

// guideTeaching is one turn of the owner with the Documents manager.
type guideTeaching struct {
	who      projectlibrary.ManagerAuthority
	owner    string
	suggests bool
}

// guideUpdateSlot is the request-local permission to suggest a change.
type guideUpdateSlot struct {
	turn  *chatTurnRecord
	check func(ctx context.Context, section, guidance string) (string, error)
}

func (h *Handler) guideTeachingFor(ctx context.Context, r *http.Request, requested *chatRouteContext, route normalizedChatRouteContext,
	agent executionAgentResolution, ag *resolvedChatAgent, sessionID string) *guideTeaching {
	if h.guideTeacher == nil {
		return nil
	}
	who, owner, home := h.ownManagerChat(ctx, r, requested, route, agent, ag, sessionID)
	if home == nil {
		return nil
	}
	teaches, suggests := h.guideTeacher.GuideTeaching(ctx, owner, who.HomeID, who.AgentName, who.AgentInstanceID)
	if !teaches {
		return nil
	}
	return &guideTeaching{who: who, owner: owner, suggests: suggests}
}

// attachGuideUpdate lets this turn suggest a change. The card is drawn in the
// drawer, so another chat surface gets no tool.
func (h *Handler) attachGuideUpdate(r *http.Request, requested *chatRouteContext, route normalizedChatRouteContext,
	agent executionAgentResolution, ag *resolvedChatAgent, sessionID string, teaching *guideTeaching) {
	turn := chatTurnOf(r.Context())
	if teaching == nil || !teaching.suggests || turn == nil || route.Origin != replyOfferPanelOrigin {
		return
	}
	ag.WorkspaceTools.guideUpdate = &guideUpdateSlot{turn: turn, check: func(ctx context.Context, section, guidance string) (string, error) {
		now := h.guideTeachingFor(ctx, r, requested, route, agent, ag, sessionID)
		if now == nil || !now.suggests || now.owner != teaching.owner {
			return "", errors.New("a guide change can only be suggested in the owner's own conversation with this workspace's manager")
		}
		return h.guideTeacher.CheckGuideUpdate(ctx, now.owner, now.who.HomeID, now.who.AgentName, now.who.AgentInstanceID, section, guidance)
	}}
}

func (p *WorkspaceToolProvider) guideUpdateEnabled() bool {
	return p != nil && p.guideUpdate != nil && p.taskID == "" && p.runTaskID == ""
}

const guideTeachingGuidance = `## How the owner works with Documents
BASE.md is the owner's guide to these folders. When it settles what they ask, follow it and say in a few words which guidance you used.
When their request depends on a choice that neither BASE.md nor the owner has settled, ask one short question about that choice before you answer. Never present a guess as the way they work, and ask nothing that this request doesn't need.
Guidance never gives permission to open, send, share, move or change a file.
`

const guideSuggestGuidance = `When the owner corrects you or tells you a lasting way they use these folders, answer them and call propose_guide_update in the same turn. For this, use it instead of a rule or note in Memory. It only suggests a change. The owner can edit, save or dismiss it, so never say BASE.md changed.`

// guideTeachingPrompt is what the Documents manager is told about the guide,
// beside the approved guide itself.
func (h *Handler) guideTeachingPrompt(ctx context.Context, teaching *guideTeaching, ag *resolvedChatAgent, sessionID string) string {
	if teaching == nil {
		return ""
	}
	if ag == nil || !ag.WorkspaceTools.guideUpdateEnabled() {
		return guideTeachingGuidance + "You can’t change BASE.md in this conversation. The owner can, with “Teach " + teaching.who.AgentName + "” in the Documents Overview."
	}
	prompt := guideTeachingGuidance + guideSuggestGuidance
	updates, ok := h.sessionStore.(session.GuideUpdateStore)
	if !ok {
		return prompt
	}
	last, err := updates.LatestGuideUpdate(ctx, sessionID)
	if err != nil || last == nil || last.State != session.GuideUpdateDeclined {
		return prompt
	}
	return prompt + "\nThe owner dismissed your last suggestion for " + strconv.Quote(last.Section) + ": " + strconv.Quote(last.Guidance) +
		". BASE.md doesn’t say it. Don’t suggest the same change again unless they ask."
}

func (p *WorkspaceToolProvider) guideUpdateTool() toolapi.Tool {
	return &nativeUtilityTool{
		definition: toolapi.ToolDefinition{
			Name: "propose_guide_update",
			Description: "Suggest one change to BASE.md, the owner's guide to this Documents workspace, beside the reply you are writing now. " +
				"Use it when the owner corrects you or tells you a lasting way they use these folders, not for a choice that is only about this request. " +
				"It saves nothing: the owner sees the current and the suggested guidance under your reply, can edit it, and saves or dismisses it. " +
				"Write your reply so it is complete without the suggestion. At most once per reply.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"section": map[string]any{
						"type":        "string",
						"description": "Required. The exact title of the section to change, or a short plain title for a new one.",
					},
					"guidance": map[string]any{
						"type": "string",
						"description": "Required. The complete guidance the section will hold, on one line of at most 240 characters. " +
							"Keep what still applies from its current guidance. State only what the owner said, naming the folders or files.",
					},
				},
				"required": []string{"section", "guidance"},
			},
		},
		call: func(ctx context.Context, args string) (string, error) {
			if !p.guideUpdateEnabled() {
				return "", errors.New("a guide change can't be suggested here")
			}
			var req struct {
				Section  string `json:"section"`
				Guidance string `json:"guidance"`
			}
			if err := json.Unmarshal([]byte(args), &req); err != nil {
				return "", fmt.Errorf("invalid arguments: %w", err)
			}
			guidance := strings.TrimSpace(req.Guidance)
			section, err := p.guideUpdate.check(ctx, req.Section, guidance)
			if err != nil {
				return "", err
			}
			if !p.guideUpdate.turn.acceptGuideUpdate(session.GuideUpdate{WorkspaceID: p.workspaceID, Section: section, Guidance: guidance}) {
				return "", errors.New("only one suggested change per reply")
			}
			return marshalToolResponse(map[string]any{
				"status":  "suggested",
				"message": "The owner will see this suggestion under your reply and decide. BASE.md has not changed. Write your reply as usual.",
			})
		},
	}
}

// saveTurnGuideUpdate stores the turn's suggestion with the reply it stored. A
// reply with no words carries none.
func (h *Handler) saveTurnGuideUpdate(ctx context.Context, turn *chatTurnRecord, messageID, content string) {
	update, ok := turn.pendingGuideUpdate()
	if !ok || strings.TrimSpace(content) == "" {
		return
	}
	updates, ok := h.sessionStore.(session.GuideUpdateStore)
	if !ok {
		return
	}
	update.MessageID = messageID
	if err := updates.SaveGuideUpdate(ctx, update); err != nil {
		logger.Warn("Guide update could not be stored", logger.Fields{"message_id": messageID, "error": err})
		return
	}
	turn.storedGuideUpdate(update)
}

// acceptGuideUpdate records the turn's suggestion. Only the first is accepted.
func (t *chatTurnRecord) acceptGuideUpdate(update session.GuideUpdate) bool {
	if t == nil {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.guideUpdate != nil {
		return false
	}
	t.guideUpdate = &update
	return true
}

// pendingGuideUpdate is the accepted suggestion not yet stored with a reply.
func (t *chatTurnRecord) pendingGuideUpdate() (session.GuideUpdate, bool) {
	if t == nil {
		return session.GuideUpdate{}, false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.guideUpdate == nil || t.guideUpdate.MessageID != "" {
		return session.GuideUpdate{}, false
	}
	return *t.guideUpdate, true
}

func (t *chatTurnRecord) storedGuideUpdate(update session.GuideUpdate) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.guideUpdate = &update
}

// guideUpdateFor is the suggestion stored with one reply, or nil.
func (t *chatTurnRecord) guideUpdateFor(messageID string) *session.GuideUpdate {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.guideUpdate == nil || t.guideUpdate.MessageID != messageID {
		return nil
	}
	update := *t.guideUpdate
	return &update
}

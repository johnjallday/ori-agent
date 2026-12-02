package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// One next step as a button (PRD keep-reply-as-note, FR30–FR43).
//
// A workspace entry agent may attach one offer to the reply it is writing: a
// button whose text is exactly the message it sends for the owner when
// pressed. The tool only records the offer on this turn; the host stores it
// with the reply once the reply is stored, and drops it when the turn writes
// no reply. Pressing the button sends an ordinary message through the
// drawer's own Send, so it grants the agent nothing (FR41).
//
// Exposure is the risk, because the workspace tool set is handed to more
// than the drawer. The tool exists only in an owner-started drawer turn with
// the workspace's entry agent (FR34): ChatHandler attaches a request-local
// slot only after checking that, and every call checks the conversation
// again. Task runs, scheduled and delegated runs build their tools through
// background factories and never get a slot.

const (
	replyOfferReplyMaxChars = 80
	replyOfferQuestionChars = 140
	replyOfferPanelOrigin   = "personal_assistant_panel"
)

// errOneOfferPerReply is the refusal the agent reads for a second offer in one
// turn, worded as FR33 gives it.
var errOneOfferPerReply = errors.New("Only one offer per reply.") //nolint:staticcheck // ST1005: the agent reads this exact sentence (PRD FR33).

// The guidance lives here, in the tool's description, so Managers created
// before this feature get it too (FR42).
const replyOfferToolDescription = "Attach one suggested next message to the reply you are writing now. " +
	"The owner sees it under your reply as a button whose text is exactly `reply`; pressing it sends that text to you as the owner's next message, and nothing else happens. " +
	"Use it only when there is one clear next piece of work you can do for the owner right after this reply, and word `reply` as the owner asking for it " +
	"(for example \"Make a shopping list for four from this menu\"). " +
	"Never use it to ask the owner for information or to offer a choice, and never more than once per reply. " +
	"Write your reply so it is complete without the button, and do not mention the button in it."

// replyOfferSlot is the request-local permission to make an offer in this
// turn. stillOwned re-checks the conversation at call time.
type replyOfferSlot struct {
	turn       *chatTurnRecord
	stillOwned func(context.Context) bool
}

// replyOfferEnabled reports whether this provider may offer the tool.
func (p *WorkspaceToolProvider) replyOfferEnabled() bool {
	return p != nil && p.replyOffer != nil && p.replyOffer.turn != nil && p.taskID == "" && p.runTaskID == ""
}

// validateReplyOffer returns the offer the host would show, or the refusal
// the agent reads (FR32). A refused call shows nothing.
func validateReplyOffer(question, reply string) (session.ReplyOffer, error) {
	question, reply = strings.TrimSpace(question), strings.TrimSpace(reply)
	switch {
	case reply == "":
		return session.ReplyOffer{}, fmt.Errorf("reply is required: the button's text, which is the message sent for the owner")
	case strings.ContainsAny(reply, "\r\n"):
		return session.ReplyOffer{}, fmt.Errorf("reply must be one line")
	case strings.HasPrefix(reply, "/"):
		// The drawer reads a leading "/" as a command it runs itself (/task,
		// /note); an offer only sends words (FR41).
		return session.ReplyOffer{}, fmt.Errorf("reply must be a message, not a command starting with /")
	case utf8.RuneCountInString(reply) > replyOfferReplyMaxChars:
		return session.ReplyOffer{}, fmt.Errorf("reply must be %d characters or fewer", replyOfferReplyMaxChars)
	case strings.ContainsAny(question, "\r\n"):
		return session.ReplyOffer{}, fmt.Errorf("question must be one line")
	case utf8.RuneCountInString(question) > replyOfferQuestionChars:
		return session.ReplyOffer{}, fmt.Errorf("question must be %d characters or fewer", replyOfferQuestionChars)
	}
	return session.ReplyOffer{Question: question, Reply: reply}, nil
}

func (p *WorkspaceToolProvider) replyOfferTool() toolapi.Tool {
	return &nativeUtilityTool{
		definition: toolapi.ToolDefinition{
			Name:        "offer_next_step",
			Description: replyOfferToolDescription,
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"question": map[string]any{
						"type":        "string",
						"description": fmt.Sprintf("Optional. One short line shown above the button, at most %d characters.", replyOfferQuestionChars),
					},
					"reply": map[string]any{
						"type":        "string",
						"description": fmt.Sprintf("Required. The button's text, which is exactly the message sent for the owner when pressed. One line, at most %d characters.", replyOfferReplyMaxChars),
					},
				},
				"required": []string{"reply"},
			},
		},
		call: func(ctx context.Context, args string) (string, error) {
			slot := p.replyOffer
			if !p.replyOfferEnabled() || slot.stillOwned == nil || !slot.stillOwned(ctx) {
				return "", fmt.Errorf("offers can only be made in the owner's own conversation with this workspace's lead")
			}
			var req struct {
				Question string `json:"question"`
				Reply    string `json:"reply"`
			}
			if err := json.Unmarshal([]byte(args), &req); err != nil {
				return "", fmt.Errorf("invalid arguments: %w", err)
			}
			offer, err := validateReplyOffer(req.Question, req.Reply)
			if err != nil {
				return "", err
			}
			if !slot.turn.acceptOffer(offer) {
				return "", errOneOfferPerReply
			}
			return marshalToolResponse(map[string]any{
				"status":  "attached",
				"message": "The owner will see a button with this text under your reply. Write your reply as usual.",
			})
		},
	}
}

// attachReplyOffer gives this turn's workspace tools the offer slot when the
// turn is the owner's own, started from the drawer, with the workspace's entry
// agent (FR34). Any doubt leaves the tool out.
func (h *Handler) attachReplyOffer(r *http.Request, requested *chatRouteContext, route normalizedChatRouteContext, agent executionAgentResolution, ag *resolvedChatAgent) {
	turn := chatTurnOf(r.Context())
	if turn == nil || ag == nil || ag.WorkspaceTools == nil || h.sessionStore == nil || h.workspaceStore == nil {
		return
	}
	if !workspace.ExactLocalOrigin(r) || requested == nil || route.Origin != replyOfferPanelOrigin {
		return
	}
	workspaceID := strings.TrimSpace(route.WorkspaceID)
	if workspaceID == "" || route.TaskID != "" || strings.TrimSpace(requested.WorkspaceID) != workspaceID {
		return
	}
	if !agent.isResolved() || agent.usesCompatibilityFallback() {
		return
	}
	sessionID := strings.TrimSpace(h.getSessionID(r))
	if sessionID == "" {
		return
	}
	ws, err := h.workspaceStore.Get(workspaceID)
	if err != nil || ws == nil || !strings.EqualFold(strings.TrimSpace(ws.EntryAgentName()), agent.Name) {
		return
	}
	// The personal assistant's Personal HQ never gets offers (FR34).
	if h.hqVisibility.IsDesignatedHQ != nil {
		hq, err := h.hqVisibility.IsDesignatedHQ(r.Context(), workspaceID)
		if err != nil || hq {
			return
		}
	}
	owned := func(ctx context.Context) bool {
		sess, err := h.sessionStore.GetSession(ctx, sessionID)
		return err == nil && sess != nil && sess.ID == sessionID &&
			strings.TrimSpace(sess.FolderID) == workspaceID && strings.EqualFold(strings.TrimSpace(sess.AgentName), agent.Name)
	}
	if !owned(r.Context()) {
		return
	}
	ag.WorkspaceTools.replyOffer = &replyOfferSlot{turn: turn, stillOwned: owned}
}

// saveTurnOffer stores the offer this turn accepted with the reply it stored.
// A reply with no words carries no offer (FR33).
func (h *Handler) saveTurnOffer(ctx context.Context, turn *chatTurnRecord, messageID, content string) {
	offer, ok := turn.pendingOffer()
	if !ok || strings.TrimSpace(content) == "" {
		return
	}
	marks, ok := h.sessionStore.(session.ReplyMarkStore)
	if !ok {
		return
	}
	offer.MessageID = messageID
	if err := marks.SaveReplyOffer(ctx, offer); err != nil {
		logger.Warn("Reply offer could not be stored", logger.Fields{"message_id": messageID, "error": err})
		return
	}
	turn.storedOffer(offer)
}

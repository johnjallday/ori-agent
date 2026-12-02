package sessionhttp

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// Turn a reply into a note, step one: the agent organizes it.
//
// "Turn into a note" asks the conversation's agent to rewrite one of its
// stored replies as a note: a title, then the reply's content under headings,
// every fact kept and the conversational lines left out. The agent runs on its
// own model with no tools, so its only output is text. Nothing is saved here.
// The drawer puts the title in the name field and holds the content, and the
// owner's Enter saves both through POST /reply-notes (one note per press, as
// before). The call is a model turn and is recorded in the usage record like
// one.

const (
	replyNoteCodeOrganizeUnavailable = "organize_unavailable"
	replyNoteCodeOrganizeFailed      = "organize_failed"

	replyNoteDraftTimeout   = 3 * time.Minute
	replyNoteDraftMaxTokens = 4096
	replyNoteContentMax     = 64 << 10
	replyNoteTitleChars     = 60
	replyNoteAskChars       = 2000

	replyNoteOrganizeUnavailableMessage = "This agent’s model is not available, so the reply could not be organized. Nothing was saved."
	replyNoteOrganizeFailedMessage      = "The reply could not be organized. Nothing was saved."
)

// ReplyNoteChat is one model call, made the way llm providers make it.
type ReplyNoteChat func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error)

// ReplyNoteModel resolves the model a workspace conversation's agent runs on
// and returns the call with its model name. The call records its own usage.
type ReplyNoteModel func(ctx context.Context, workspaceID, agentName string) (ReplyNoteChat, string, error)

// SetReplyNoteModel wires the agent's model for "Turn into a note". Without
// it, organizing is refused and the drawer offers to save the reply as written.
func (h *Handler) SetReplyNoteModel(resolve ReplyNoteModel) {
	h.replyNoteModel = resolve
}

type replyNoteDraftRequest struct {
	MessageID string `json:"message_id"`
}

// replyNoteDraft is the organized note the owner confirms before saving.
type replyNoteDraft struct {
	MessageID string `json:"message_id"`
	// Title is empty when the agent wrote none; the drawer then names the note.
	Title   string `json:"title"`
	Content string `json:"content"`
}

// handleReplyNoteDraft handles POST /api/sessions/{id}/reply-notes/draft.
func (h *Handler) handleReplyNoteDraft(w http.ResponseWriter, r *http.Request, sessionID string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	var req replyNoteDraftRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	draft, refusal := h.draftReplyNote(r.Context(), strings.TrimSpace(sessionID), req)
	if refusal != nil {
		refusal.write(w)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{"draft": draft})
}

func (h *Handler) draftReplyNote(ctx context.Context, sessionID string, req replyNoteDraftRequest) (*replyNoteDraft, *replyNoteRefusal) {
	messageID := strings.TrimSpace(req.MessageID)
	if !isReplyNoteToken(sessionID) || !isReplyNoteToken(messageID) {
		return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, "Choose the reply to turn into a note. Nothing was saved."}
	}
	source, refusal := h.keepableReply(ctx, sessionID, messageID)
	if refusal != nil {
		return nil, refusal
	}
	unavailable := &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeOrganizeUnavailable, replyNoteOrganizeUnavailableMessage}
	if h.replyNoteModel == nil {
		return nil, unavailable
	}
	chat, model, err := h.replyNoteModel(ctx, source.workspaceID, source.agentName)
	if err != nil || chat == nil || strings.TrimSpace(model) == "" {
		fields := logger.Fields{"workspace_id": source.workspaceID, "agent": source.agentName}
		if err != nil {
			fields["error"] = err.Error()
		}
		logger.Warn("Turning a reply into a note: the agent's model is not available", fields)
		return nil, unavailable
	}

	callCtx, cancel := context.WithTimeout(ctx, replyNoteDraftTimeout)
	defer cancel()
	response, err := chat(callCtx, llm.ChatRequest{
		Model:        model,
		SystemPrompt: replyNoteSystemPrompt(source.agentName),
		Messages:     []llm.Message{{Role: llm.RoleUser, Content: replyNoteReference(source.ask, source.reply.Content)}},
		Temperature:  0.2,
		MaxTokens:    replyNoteDraftMaxTokens,
		// No tools: the reply is text the host parses and the owner confirms.
	})
	failed := &replyNoteRefusal{http.StatusBadGateway, replyNoteCodeOrganizeFailed, replyNoteOrganizeFailedMessage}
	if err != nil || response == nil {
		fields := logger.Fields{"workspace_id": source.workspaceID, "agent": source.agentName, "model": model}
		if err != nil {
			fields["error"] = err.Error()
		}
		logger.Warn("Turning a reply into a note: the agent could not organize it", fields)
		return nil, failed
	}
	if replyNoteDraftCut(response.FinishReason) {
		// A note cut at the token limit has lost its end: never offer half of it.
		logger.Warn("Turning a reply into a note: the organized note was cut off", logger.Fields{"workspace_id": source.workspaceID, "model": model})
		return nil, failed
	}
	title, content := parseReplyNoteDraft(response.Content)
	if content == "" || len(content) > replyNoteContentMax {
		return nil, failed
	}
	return &replyNoteDraft{MessageID: messageID, Title: title, Content: content}, nil
}

// replyNoteSystemPrompt tells the agent how to turn its reply into a note.
func replyNoteSystemPrompt(agentName string) string {
	who := strings.TrimSpace(agentName)
	if who == "" {
		who = "this workspace's agent"
	}
	return "You are " + who + ". The owner of this workspace wants one of your chat replies kept as a note they can come back to. Rewrite that reply as the note.\n\n" +
		"Write Markdown in this shape:\n" +
		"- The first line is \"# \" and a title of a few words that names what the note is about as a whole, not one of its sections. " +
		"Keep it under 40 characters and never over 60, for example \"# Duck Course menu\".\n" +
		"- Then the content, organized under \"##\" headings with short paragraphs and lists. A table may stay a table.\n\n" +
		"Keep every fact, quantity, name, step and recommendation in the reply. Add nothing else, except what the owner's message gave " +
		"when the note needs it to stand on its own (for example, the list the reply is about). " +
		"Write a reference note, not a message: leave out greetings, questions to the owner, remarks about the conversation, " +
		"and any offer of further work or suggested next step that the owner has not asked for. " +
		"State recommendations directly rather than as \"I'd…\".\n\n" +
		"Reply with the note only."
}

// replyNoteReference is what the agent organizes: its reply, and the owner's
// message it answered so the title names the subject.
func replyNoteReference(ask, reply string) string {
	var b strings.Builder
	if ask = strings.TrimSpace(ask); ask != "" {
		if utf8.RuneCountInString(ask) > replyNoteAskChars {
			ask = string([]rune(ask)[:replyNoteAskChars]) + "…"
		}
		b.WriteString("The owner asked:\n")
		b.WriteString(ask)
		b.WriteString("\n\n")
	}
	b.WriteString("Your reply:\n")
	b.WriteString(strings.TrimSpace(reply))
	return b.String()
}

func replyNoteDraftCut(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "max_tokens", llm.FinishReasonLength, "length_exceeded":
		return true
	}
	return false
}

// parseReplyNoteDraft splits the agent's note into its title (the first line,
// when it is a "# " heading) and the content after it. A note wrapped whole in
// a code fence is unwrapped first.
func parseReplyNoteDraft(raw string) (title, content string) {
	text := strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n"))
	text = unwrapNoteFence(text)
	lines := strings.Split(text, "\n")
	first := 0
	for first < len(lines) && strings.TrimSpace(lines[first]) == "" {
		first++
	}
	if first < len(lines) {
		if heading, ok := strings.CutPrefix(strings.TrimSpace(lines[first]), "# "); ok {
			if title = replyNoteTitle(heading); title != "" {
				text = strings.Join(lines[first+1:], "\n")
			}
		}
	}
	return title, strings.TrimSpace(text)
}

func unwrapNoteFence(text string) string {
	if !strings.HasPrefix(text, "```") || !strings.HasSuffix(text, "```") {
		return text
	}
	newline := strings.IndexByte(text, '\n')
	if newline < 0 || newline >= len(text)-3 {
		return text
	}
	inner := text[newline+1 : len(text)-3]
	if strings.Contains(inner, "```") {
		// Fences inside: the outer ones are not one wrapper.
		return text
	}
	return strings.TrimSpace(inner)
}

// replyNoteTitle is a heading as a note name: marks removed, spaces collapsed,
// trailing punctuation dropped, cut at a word to 60 characters (FR18).
func replyNoteTitle(heading string) string {
	heading = strings.TrimRight(strings.TrimSpace(heading), "#")
	heading = strings.NewReplacer("**", "", "__", "", "`", "").Replace(heading)
	heading = strings.Join(strings.Fields(heading), " ")
	heading = strings.TrimRight(heading, " .,;:")
	if utf8.RuneCountInString(heading) > replyNoteTitleChars {
		cut := string([]rune(heading)[:replyNoteTitleChars])
		if space := strings.LastIndex(cut, " "); space > 0 {
			cut = cut[:space]
		}
		heading = strings.TrimRight(cut, " .,;:")
	}
	return heading
}

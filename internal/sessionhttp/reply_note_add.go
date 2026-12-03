package sessionhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
)

// Add a reply to the conversation's note (PRD conversation-note, FR20–FR34).
//
// "Add to <note>" asks the conversation's agent to write the note again with
// one of its stored replies in it: one call on the agent's own model, with no
// tools and no chat message, recorded in the usage record like "Turn into a
// note" (reply_note_draft.go). It is not sent through /api/chat, where a
// typed-save shortcut could catch it. The agent answers with line edits to
// the numbered note, which the host applies to the exact text it read: asked
// for the whole note, models dropped lines they took for chat remarks (an
// owner's own line among them), and every line the reply does not change must
// stay (FR25). The host saves at once, through the
// note store's ordinary update and file sync, and only if the note is still
// what the agent was given (session.SameNoteVersion, the rule Undo uses). The
// kept copy for Undo is recorded with the reply's record in the same step;
// if that record cannot be written the note is put back.
//
// The browser names the conversation, the reply, the note and an operation
// id. The server checks the reply is a stored reply of that workspace
// conversation and the note is that conversation's note, in its workspace
// (FR32). Adding never creates a note and never changes another one. The same
// operation changes the note once: a repeat after success returns the
// receipt, and identical requests in flight share one model call (FR29).

const (
	replyNoteCodeAddFailed       = "add_failed"
	replyNoteCodeAddUnavailable  = "add_unavailable"
	replyNoteCodeChangedWhileAdd = "note_changed_while_adding"
	replyNoteCodeNotConversation = "not_conversation_note"
	replyNoteCodeReplyKept       = "reply_kept"

	replyNoteAddFailedMessage        = "The reply could not be added. Nothing was changed."
	replyNoteChangedWhileAddMessage  = "The note changed while the reply was being added. Nothing was changed."
	replyNoteNotConversationMessage  = "That is no longer this conversation’s note. Nothing was changed."
	replyNoteReplyKeptMessage        = "This reply is already in a note. Nothing was changed."
	replyNoteAddInvalidMessage       = "Choose the reply and the note. Nothing was changed."
	replyNoteAddOperationPrefix      = "add:"
	replyNoteAddTimeout              = 3 * time.Minute
	replyNoteAddMaxTokens            = 8192
	replyNoteAddInputMax             = 48 << 10
	replyNoteAddNameInPromptMaxChars = 200
)

type addReplyNoteRequest struct {
	MessageID   string `json:"message_id"`
	NoteID      string `json:"note_id"`
	OperationID string `json:"operation_id"`
}

// addFlight is one add in progress, shared by identical requests.
type addFlight struct {
	done    chan struct{}
	receipt *replyNoteReceipt
	refusal *replyNoteRefusal
}

// replyNoteAdds holds the adds in progress in this process, by operation.
var replyNoteAdds = struct {
	sync.Mutex
	inFlight map[string]*addFlight
}{inFlight: map[string]*addFlight{}}

// handleReplyNoteAdd handles POST /api/sessions/{id}/reply-notes/add.
func (h *Handler) handleReplyNoteAdd(w http.ResponseWriter, r *http.Request, sessionID string) {
	if r.Method != http.MethodPost {
		_ = orihttp.RespondMethodNotAllowed(w)
		return
	}
	var req addReplyNoteRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	sessionID = strings.TrimSpace(sessionID)
	receipt, refusal := h.addReplyToNoteOnce(r.Context(), sessionID, req)
	if refusal != nil {
		// The line redraws the button the conversation now calls for (FR31).
		body := map[string]any{"error": refusal.code, "message": refusal.message}
		if marks, ok := h.replyMarks(); ok && isReplyNoteToken(sessionID) {
			if conversation := h.conversationNoteView(r.Context(), marks, sessionID); conversation != nil {
				body["conversation_note"] = conversation
			}
		}
		_ = orihttp.RespondJSON(w, refusal.status, body)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, h.replyLineAfter(r.Context(), sessionID, receipt.MessageID, map[string]any{"receipt": receipt}))
}

// addReplyToNoteOnce runs one add per operation: a request that arrives while
// the same operation is in flight waits for it and gets its answer.
func (h *Handler) addReplyToNoteOnce(ctx context.Context, sessionID string, req addReplyNoteRequest) (*replyNoteReceipt, *replyNoteRefusal) {
	key := sessionID + "\x00" + strings.TrimSpace(req.OperationID)
	replyNoteAdds.Lock()
	if flight, ok := replyNoteAdds.inFlight[key]; ok {
		replyNoteAdds.Unlock()
		select {
		case <-flight.done:
			return flight.receipt, flight.refusal
		case <-ctx.Done():
			return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeAddFailed, replyNoteAddFailedMessage}
		}
	}
	flight := &addFlight{done: make(chan struct{})}
	replyNoteAdds.inFlight[key] = flight
	replyNoteAdds.Unlock()
	defer func() {
		replyNoteAdds.Lock()
		delete(replyNoteAdds.inFlight, key)
		replyNoteAdds.Unlock()
		close(flight.done)
	}()
	flight.receipt, flight.refusal = h.addReplyToNote(ctx, sessionID, req)
	return flight.receipt, flight.refusal
}

func addedReceipt(messageID string, note *session.ReplyNote) *replyNoteReceipt {
	return &replyNoteReceipt{MessageID: messageID, NoteID: note.NoteID, Name: note.NoteName, Href: noteHref(note.NoteID), Kind: note.Kind}
}

func (h *Handler) addReplyToNote(ctx context.Context, sessionID string, req addReplyNoteRequest) (*replyNoteReceipt, *replyNoteRefusal) {
	failed := &replyNoteRefusal{http.StatusBadGateway, replyNoteCodeAddFailed, replyNoteAddFailedMessage}
	marks, ok := h.replyMarks()
	if !ok {
		return nil, &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeAddFailed, replyNoteAddFailedMessage}
	}
	messageID, noteID, operationID := strings.TrimSpace(req.MessageID), strings.TrimSpace(req.NoteID), strings.TrimSpace(req.OperationID)
	if !isReplyNoteToken(sessionID) || !isReplyNoteToken(messageID) || !isReplyNoteToken(operationID) || !isNoteRef(noteID) {
		return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, replyNoteAddInvalidMessage}
	}
	recordID := replyNoteAddOperationPrefix + operationID

	// 1. This exact add already happened (a retry after a lost answer).
	if done, err := marks.ReplyNoteByOperation(ctx, recordID); err != nil {
		return nil, failed
	} else if done != nil {
		if done.MessageID != messageID || done.NoteID != noteID {
			return nil, &replyNoteRefusal{http.StatusBadRequest, replyNoteCodeInvalid, replyNoteAddInvalidMessage}
		}
		return addedReceipt(messageID, done), nil
	}

	// 2. The reply must be a stored reply of a workspace conversation.
	source, refusal := h.keepableReply(ctx, sessionID, messageID)
	if refusal != nil {
		return nil, refusal
	}
	// 3. A reply already in a note shows that receipt and is not added again
	// (FR33), for example after another tab added it.
	if kept, err := marks.KeptReplyNote(ctx, messageID); err != nil {
		return nil, failed
	} else if kept != nil {
		if kept.NoteID == noteID {
			return addedReceipt(messageID, kept), nil
		}
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeReplyKept, replyNoteReplyKeptMessage}
	}
	// 4. The note must exist, in this workspace, and be the conversation's.
	note, err := h.store.GetNote(ctx, noteID)
	if errors.Is(err, session.ErrNoteNotFound) {
		return nil, &replyNoteRefusal{http.StatusNotFound, replyNoteCodeNoteMissing, replyNoteNoteMissingMessage}
	}
	if err != nil {
		return nil, failed
	}
	conversation, err := marks.ConversationNote(ctx, sessionID)
	if err != nil {
		return nil, failed
	}
	if note.WorkspaceID != source.workspaceID || conversation == nil || conversation.NoteID != noteID {
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeNotConversation, replyNoteNotConversationMessage}
	}
	given := session.VersionOf(note)
	if len(given.Content)+len(source.reply.Content) > replyNoteAddInputMax {
		// Too long to rewrite whole within the output limit (FR28).
		logger.Info("Adding a reply to a note: refused, the note and reply are too long", logger.Fields{"note_id": noteID, "bytes": len(given.Content) + len(source.reply.Content)})
		return nil, failed
	}

	// 5. The agent writes the note again with the reply in it.
	merged, refusal := h.mergeReplyIntoNote(ctx, source, given)
	if refusal != nil {
		return nil, refusal
	}
	if ctx.Err() != nil {
		// Cancelled while the agent wrote: nothing is changed (FR24).
		return nil, failed
	}

	// 6. Save only if the note is still what the agent was given (FR27), and
	// keep the copy for Undo in the same step.
	unlock := session.LockNoteWrite(noteID)
	defer unlock()
	current, err := h.store.GetNote(ctx, noteID)
	if errors.Is(err, session.ErrNoteNotFound) {
		return nil, &replyNoteRefusal{http.StatusNotFound, replyNoteCodeNoteMissing, replyNoteNoteMissingMessage}
	}
	if err != nil {
		return nil, failed
	}
	if current.WorkspaceID != source.workspaceID || !session.SameNoteVersion(session.VersionOf(current), given) {
		return nil, &replyNoteRefusal{http.StatusConflict, replyNoteCodeChangedWhileAdd, replyNoteChangedWhileAddMessage}
	}
	kept := session.VersionOf(current)
	current.Content = merged
	current.UpdatedAt = time.Now()
	if err := h.store.UpdateNote(ctx, current); err != nil {
		logger.Warn("Adding a reply to a note: the note could not be saved", logger.Fields{"note_id": noteID, "error": err})
		return nil, failed
	}
	h.syncNoteToFile(current)
	wrote := session.VersionOf(current)
	if err := marks.RecordReplyNote(ctx, session.ReplyNoteChange{
		OperationID: recordID, MessageID: messageID, WorkspaceID: source.workspaceID, NoteID: noteID,
		Kind: session.ReplyNoteAdded, Kept: &kept, Wrote: &wrote, ChangedAt: current.UpdatedAt,
	}); err != nil {
		// Without its record the change could not be undone: put the note back.
		logger.Warn("Adding a reply to a note: the record failed, putting the note back", logger.Fields{"note_id": noteID, "error": err})
		current.Name, current.Content, current.UpdatedAt = kept.Name, kept.Content, time.Now()
		if restoreErr := h.store.UpdateNote(ctx, current); restoreErr != nil {
			logger.Error("Adding a reply to a note: the note could not be put back", logger.Fields{"note_id": noteID, "error": restoreErr})
		}
		h.syncNoteToFile(current)
		return nil, failed
	}
	logger.Info("Reply added to the conversation's note", logger.Fields{"note_id": noteID, "message_id": messageID, "session_id": sessionID})
	return &replyNoteReceipt{MessageID: messageID, NoteID: noteID, Name: current.Name, Href: noteHref(noteID), Kind: session.ReplyNoteAdded, Undo: true}, nil
}

// mergeReplyIntoNote is the one model call: the note written again with the
// reply in it, or the refusal the line shows (FR28).
func (h *Handler) mergeReplyIntoNote(ctx context.Context, source *replySource, note session.NoteVersion) (string, *replyNoteRefusal) {
	unavailable := &replyNoteRefusal{http.StatusServiceUnavailable, replyNoteCodeAddUnavailable, replyNoteAddFailedMessage}
	failed := &replyNoteRefusal{http.StatusBadGateway, replyNoteCodeAddFailed, replyNoteAddFailedMessage}
	if h.replyNoteModel == nil {
		return "", unavailable
	}
	chat, model, err := h.replyNoteModel(ctx, source.workspaceID, source.agentName)
	if err != nil || chat == nil || strings.TrimSpace(model) == "" {
		fields := logger.Fields{"workspace_id": source.workspaceID, "agent": source.agentName}
		if err != nil {
			fields["error"] = err.Error()
		}
		logger.Warn("Adding a reply to a note: the agent's model is not available", fields)
		return "", unavailable
	}
	callCtx, cancel := context.WithTimeout(ctx, replyNoteAddTimeout)
	defer cancel()
	response, err := chat(callCtx, llm.ChatRequest{
		Model:        model,
		SystemPrompt: replyNoteAddSystemPrompt(source.agentName, note.Name),
		Messages:     []llm.Message{{Role: llm.RoleUser, Content: replyNoteAddReference(note, source.ask, source.reply.Content)}},
		// An edit that must copy the note: no room for variation.
		Temperature: 0,
		MaxTokens:   replyNoteAddMaxTokens,
		// No tools: the note is text the host checks and saves.
	})
	if err != nil || response == nil {
		fields := logger.Fields{"workspace_id": source.workspaceID, "agent": source.agentName, "model": model}
		if err != nil {
			fields["error"] = err.Error()
		}
		logger.Warn("Adding a reply to a note: the agent could not write the note", fields)
		return "", failed
	}
	if replyNoteDraftCut(response.FinishReason) {
		// A note cut at the limit has lost its end: never save half of it.
		logger.Warn("Adding a reply to a note: the note was cut off", logger.Fields{"workspace_id": source.workspaceID, "model": model})
		return "", failed
	}
	merged, err := applyNoteEdits(note.Content, response.Content)
	if err != nil || strings.TrimSpace(merged) == "" || len(merged) > replyNoteContentMax {
		fields := logger.Fields{"workspace_id": source.workspaceID, "model": model}
		if err != nil {
			fields["error"] = err.Error()
		}
		logger.Warn("Adding a reply to a note: the agent's edits could not be applied", fields)
		return "", failed
	}
	return merged, nil
}

// replyNoteAddSystemPrompt tells the agent how to add its reply to the note
// (FR25). The agent answers with edits to the numbered note, not the note
// itself: the host applies them to the exact text it read, so a line the
// reply does not change can never be lost, shortened or reworded.
func replyNoteAddSystemPrompt(agentName, noteName string) string {
	who := strings.TrimSpace(agentName)
	if who == "" {
		who = "this workspace's agent"
	}
	name := promptNoteName(noteName)
	return "You are " + who + ". The owner of this workspace keeps a note named \"" + name + "\". They want one of your chat replies added to it. " +
		"You are given the note with numbered lines. Answer with edits to it, not with the note.\n\n" +
		"What to change:\n" +
		"- Add every fact, quantity, name, step and recommendation in the reply that the note does not already say, under the heading where it belongs, " +
		"or under a new \"##\" heading when none fits.\n" +
		"- Where the reply changes something the note says, replace only the lines that say it, with the reply's version.\n" +
		"- Leave every other line as it is: do not touch, shorten or remove anything the reply does not change.\n" +
		"- From the reply, leave out greetings, questions to the owner, remarks about the conversation, and any offer of further work or suggested next step that the owner has not asked for. " +
		"State its recommendations directly rather than as \"I'd…\". Write Markdown that fits the note. The note's name does not change.\n\n" +
		"How to answer: one or more edits, each a header line and then the new lines.\n" +
		"- \"@@ after N\" inserts the lines that follow after line N of the note (\"@@ after 0\" inserts at the top).\n" +
		"- \"@@ replace A-B\" replaces lines A to B of the note (\"@@ replace A\" for one line) with the lines that follow.\n" +
		"Line numbers always refer to the note as given. Do not repeat lines you are not changing, and do not number your lines.\n\n" +
		"Example:\n@@ after 4\n## Sauce\n\n- 3 parts duck stock to 1 part dashi\n@@ replace 9\n- Serves 4\n\n" +
		"Reply with the edits only."
}

// noteEditHeader is one edit's header line: "@@ after N", "@@ replace A-B".
var noteEditHeader = regexp.MustCompile(`^@@\s*(after|replace)\s+(\d+)(?:\s*[-–]\s*(\d+))?\s*(?:@@)?\s*$`)

// noteEdit is one change the agent asked for, in the note's line numbers.
type noteEdit struct {
	replace    bool
	first, end int // after: first = end = N; replace: lines first..end
	lines      []string
}

// applyNoteEdits applies the agent's edits to the note it was given. Every
// line no edit names stays exactly as it was. Edits that name lines outside
// the note, overlap, or insert inside a replaced range are refused whole.
func applyNoteEdits(content, raw string) (string, error) {
	edits, err := parseNoteEdits(raw)
	if err != nil {
		return "", err
	}
	lines := strings.Split(content, "\n")
	count := len(lines)
	inserts := map[int][][]string{}
	replaces := map[int]noteEdit{}
	var ranges []noteEdit
	for _, edit := range edits {
		if edit.replace {
			if edit.first < 1 || edit.end < edit.first || edit.end > count {
				return "", fmt.Errorf("replace %d-%d is outside the note's %d lines", edit.first, edit.end, count)
			}
			for _, other := range ranges {
				if edit.first <= other.end && other.first <= edit.end {
					return "", fmt.Errorf("replace %d-%d overlaps %d-%d", edit.first, edit.end, other.first, other.end)
				}
			}
			ranges = append(ranges, edit)
			replaces[edit.first] = edit
			continue
		}
		if edit.first < 0 || edit.first > count {
			return "", fmt.Errorf("after %d is outside the note's %d lines", edit.first, count)
		}
		inserts[edit.first] = append(inserts[edit.first], edit.lines)
	}
	for after := range inserts {
		for _, r := range ranges {
			if after >= r.first && after < r.end {
				return "", fmt.Errorf("after %d falls inside replace %d-%d", after, r.first, r.end)
			}
		}
	}

	out := make([]string, 0, count+16)
	// insert adds a block, with a blank line around a new heading so it stays
	// its own Markdown block.
	insert := func(block []string, next string) {
		if len(block) == 0 {
			return
		}
		if strings.HasPrefix(strings.TrimSpace(block[0]), "#") && len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" {
			out = append(out, "")
		}
		out = append(out, block...)
		if strings.HasPrefix(strings.TrimSpace(next), "#") && strings.TrimSpace(block[len(block)-1]) != "" {
			out = append(out, "")
		}
	}
	lineAt := func(n int) string { // 1-based; "" past the end
		if n >= 1 && n <= count {
			return lines[n-1]
		}
		return ""
	}
	for _, block := range inserts[0] {
		insert(block, lineAt(1))
	}
	for n := 1; n <= count; n++ {
		if r, ok := replaces[n]; ok {
			// An empty replacement removes the lines: nothing in their place.
			insert(r.lines, lineAt(r.end+1))
			n = r.end
		} else {
			out = append(out, lines[n-1])
		}
		for _, block := range inserts[n] {
			insert(block, lineAt(n+1))
		}
	}
	return strings.Join(out, "\n"), nil
}

// parseNoteEdits reads the agent's answer: a whole-answer code fence is
// unwrapped, words before the first header are ignored, and each block's
// trailing blank lines are dropped. An answer with no edit is refused.
func parseNoteEdits(raw string) ([]noteEdit, error) {
	text := unwrapNoteFence(strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n")))
	// A fence opened after words ("Here are the edits:\n```") is skipped with
	// those words; its closing line is the answer's last line.
	if last := strings.LastIndex(text, "\n"); last >= 0 && strings.HasPrefix(strings.TrimSpace(text[last+1:]), "```") &&
		strings.Trim(strings.TrimSpace(text[last+1:]), "`") == "" {
		text = text[:last]
	}
	var edits []noteEdit
	var current *noteEdit
	finish := func() {
		if current == nil {
			return
		}
		for len(current.lines) > 0 && strings.TrimSpace(current.lines[len(current.lines)-1]) == "" {
			current.lines = current.lines[:len(current.lines)-1]
		}
		for len(current.lines) > 0 && strings.TrimSpace(current.lines[0]) == "" && !current.replace {
			current.lines = current.lines[1:]
		}
		edits = append(edits, *current)
		current = nil
	}
	for _, line := range strings.Split(text, "\n") {
		if match := noteEditHeader.FindStringSubmatch(strings.TrimSpace(line)); match != nil {
			finish()
			first, _ := strconv.Atoi(match[2])
			edit := noteEdit{replace: match[1] == "replace", first: first, end: first}
			if match[3] != "" {
				end, _ := strconv.Atoi(match[3])
				edit.end = end
			}
			if !edit.replace && match[3] != "" {
				return nil, fmt.Errorf("an insert names a range")
			}
			current = &edit
			continue
		}
		if current != nil {
			current.lines = append(current.lines, line)
		}
	}
	finish()
	if len(edits) == 0 {
		return nil, fmt.Errorf("no edits")
	}
	for _, edit := range edits {
		if !edit.replace && len(edit.lines) == 0 {
			return nil, fmt.Errorf("an insert after %d has no lines", edit.first)
		}
	}
	return edits, nil
}

func promptNoteName(name string) string {
	name = strings.Join(strings.Fields(name), " ")
	if utf8.RuneCountInString(name) > replyNoteAddNameInPromptMaxChars {
		name = string([]rune(name)[:replyNoteAddNameInPromptMaxChars]) + "…"
	}
	return name
}

// replyNoteAddReference is what the agent works from: the note as it is now,
// with numbered lines, the owner's message the reply answered, and the reply.
func replyNoteAddReference(note session.NoteVersion, ask, reply string) string {
	var b strings.Builder
	b.WriteString("The note \"")
	b.WriteString(promptNoteName(note.Name))
	b.WriteString("\" now reads, line by line:\n\n")
	for i, line := range strings.Split(note.Content, "\n") {
		b.WriteString(strconv.Itoa(i + 1))
		b.WriteString("| ")
		b.WriteString(strings.TrimRight(line, "\r"))
		b.WriteString("\n")
	}
	b.WriteString("\n---\n\n")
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

package chathttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The lead brings up tagging (lead-brings-up-tags 2.0). When the owner talks
// to a Base's lead in the Base's own chat while songs have no tags, Ori tells
// the lead how many, in one host-written line: a count and the field's and
// songs' words, never a song name, a tag, a tag kind or a path, and no new
// tool. "Once in a conversation" holds through what Ori sends, not the model's
// restraint alone: the line goes with the conversation's first message only.
// A later message gets it again only when it asks about tags, with the count
// read for that turn, so the lead never repeats a stale number. It is guidance:
// chat cannot see, set, suggest or remove a tag. Only the Base's own bound
// lead in the owner's own Base chat gets it; with nothing untagged, no tags
// field, a read-only Base or its package off, the instructions are byte for
// byte what they were.

// SetHomeTagsField supplies the ID of the tags field a Home's installed,
// enabled package declares ("" when none). Without it no lead is told anything.
func (h *Handler) SetHomeTagsField(field func(projectlibrary.Scope) string) {
	if h != nil {
		h.homeTagsField = field
	}
}

// SetBaseGuideContext supplies approved context for a verified Base or Documents manager.
func (h *Handler) SetBaseGuideContext(read func(context.Context, string, string, string, string) string) {
	h.baseGuideContext = read
}

// ownManagerChat is the owner's own conversation with the agent that runs a
// Base. The workspace is nil for every other turn.
func (h *Handler) ownManagerChat(ctx context.Context, r *http.Request, requested *chatRouteContext, route normalizedChatRouteContext,
	agent executionAgentResolution, ag *resolvedChatAgent, sessionID string) (who projectlibrary.ManagerAuthority, owner string, _ *workspace.Workspace) {
	if h == nil || h.workspaceStore == nil ||
		h.sessionStore == nil || h.userProvider == nil || r == nil || !workspace.ExactLocalOrigin(r) || sessionID == "" {
		return who, "", nil
	}
	// The owner's own conversation on the Base's own chat surface: no ticket,
	// no task run, no scan review, and a route the request asked for itself.
	if requested == nil || route.WorkspaceID == "" || requested.WorkspaceID != route.WorkspaceID || route.TaskID != "" ||
		(route.Surface != "workspace_detail" && route.Surface != "workspace_chat") {
		return who, "", nil
	}
	if ag == nil || !ag.WorkspaceCopy || ag.WorkspaceTools == nil || !agent.isResolved() || agent.usesCompatibilityFallback() {
		return who, "", nil
	}
	p := ag.WorkspaceTools
	if !p.ownerHomeChat || p.taskID != "" || p.runTaskID != "" || p.managerRun != (projectlibrary.ManagerRunContext{}) ||
		p.executingInstanceID == "" || p.workspaceID != route.WorkspaceID {
		return who, "", nil
	}
	who = p.managerAuthority()
	if who.HomeID != route.WorkspaceID || who.AgentName != agent.Name {
		return who, "", nil
	}
	owner, err := h.userProvider.CurrentUserID(ctx)
	if err != nil || owner == "" {
		return who, "", nil
	}
	home, err := h.workspaceStore.Get(who.HomeID)
	if err != nil || home == nil || home.OwnerUserID != owner {
		return who, "", nil
	}
	conversation, err := h.sessionStore.GetSession(ctx, sessionID)
	if err != nil || conversation == nil || conversation.ID != sessionID || conversation.FolderID != who.HomeID ||
		conversation.AgentName != who.AgentName {
		return who, "", nil
	}
	return who, owner, home
}

func (h *Handler) baseManagerPrompt(ctx context.Context, r *http.Request, requested *chatRouteContext,
	route normalizedChatRouteContext, agent executionAgentResolution, ag *resolvedChatAgent, sessionID, question string) string {
	who, owner, home := h.ownManagerChat(ctx, r, requested, route, agent, ag, sessionID)
	if home == nil {
		return ""
	}
	everyday := home.Kind == "workspace" && home.Shape() == workspace.ShapeAnchored && home.SharedData[workspace.EverydayRootKey] != nil
	if (home.Kind == "group" || everyday) && home.GetAssistantProgramState() == nil && h.baseGuideContext != nil {
		return h.baseGuideContext(ctx, owner, who.HomeID, who.AgentName, who.AgentInstanceID)
	}
	if h.homeTagsField == nil || h.projectLibraryEvidence == nil {
		return ""
	}
	// Only the Base's own bound primary lead, on a writable Base whose package
	// declares tags: the library repeats every check on this read.
	library := projectlibrary.NewStore(h.workspaceStore).WithProviderEvidence(h.projectLibraryEvidence).
		WithTagsField(h.homeTagsField)
	untagged, field, err := library.UntaggedForManager(who)
	if err != nil || field == "" {
		return "" // The library cannot be read: the turn runs as before.
	}
	first, err := h.firstMessageOfConversation(ctx, sessionID)
	if err != nil {
		return ""
	}
	var words *workspace.ProjectCardWords
	if state := home.GetAssistantProgramState(); state != nil {
		words = state.ProjectCardWords
	}
	label := tagsFieldLabel(words, field)
	asked := asksAboutTags(question, label)
	switch {
	case first && untagged > 0:
		return untaggedSongsLine(words, label, untagged, false)
	case !first && asked:
		// A number said earlier in this conversation may be stale: the owner's
		// question gets the count as it is now, none included.
		return untaggedSongsLine(words, label, untagged, true)
	}
	return ""
}

// firstMessageOfConversation reports whether the owner's message this turn,
// already stored, is the conversation's only one from the owner.
func (h *Handler) firstMessageOfConversation(ctx context.Context, sessionID string) (bool, error) {
	messages, err := h.sessionStore.GetMessages(ctx, sessionID)
	if err != nil {
		return false, err
	}
	owner := 0
	for _, message := range messages {
		if message.Role == session.RoleUser {
			owner++
		}
	}
	return owner == 1, nil
}

// tagsFieldLabel is the Base's own name for its tags field, lower-cased
// ("tags" when the words snapshot does not name it).
func tagsFieldLabel(words *workspace.ProjectCardWords, field string) string {
	if !words.Valid() {
		return "tags"
	}
	for _, declared := range words.Fields {
		if declared.ID == field {
			if label := strings.ToLower(strings.TrimSpace(declared.Label)); label != "" {
				return label
			}
		}
	}
	return "tags"
}

// untaggedSongsLine is the one host-written line: a count in the Base's words,
// where to tag, and what the lead may not do. again: a later message asked.
func untaggedSongsLine(words *workspace.ProjectCardWords, label string, untagged int, again bool) string {
	one, many := words.PromptNoun()
	var count string
	switch untagged {
	case 0:
		count = fmt.Sprintf("every %s in this Base has %s now", one, label)
	case 1:
		count = fmt.Sprintf("1 %s in this Base has no %s", one, label)
	default:
		count = fmt.Sprintf("%d %s in this Base have no %s", untagged, many, label)
	}
	lines := []string{"## Untagged " + many, "Right now, " + count + "."}
	if again {
		lines = append(lines, "The owner's message is about "+label+". If they ask how many have none, give this number: it is newer than any number said earlier in this conversation, so never repeat an older one. Say it plainly, without explaining where it came from.")
	} else {
		lines = append(lines, "In your reply, mention this once and briefly, whatever the owner asked about, and say they can add "+label+" from the "+one+" list's Add "+label+". Do not bring it up again later in this conversation.")
	}
	if untagged > 0 {
		lines = append(lines, "You cannot set, suggest or remove "+label+" in chat. The owner can ask for suggestions in Add "+label+" and only their Save applies them.")
	}
	lines = append(lines, "You cannot see an individual "+one+"'s "+label+" in chat. The tools omit them even when saved. If asked, say you cannot see them; do not infer them from a missing field.")
	return strings.Join(lines, "\n")
}

// asksAboutTags reports whether the owner's message names tagging: the field's
// own word or "tag", in any of its usual forms ("tags", "tagged", "untagged",
// "tagging"), as a whole word.
func asksAboutTags(question, label string) bool {
	stems := map[string]bool{"tag": true}
	for _, word := range strings.Fields(label) {
		if stem := strings.TrimSuffix(word, "s"); len(stem) > 1 {
			stems[stem] = true
		}
	}
	words := strings.FieldsFunc(strings.ToLower(question), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	for _, word := range words {
		word = strings.TrimPrefix(word, "un")
		for stem := range stems {
			rest, found := strings.CutPrefix(word, stem)
			if !found {
				continue
			}
			switch rest {
			case "", "s", "ed", "ing", "ged", "ging", "led", "ling":
				return true
			}
		}
	}
	return false
}

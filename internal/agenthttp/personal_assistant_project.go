package agenthttp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
)

type ProjectSetup interface {
	ReviewProject(context.Context, *session.ProjectOffer) error
	SetupProject(*http.Request, assistantcontext.SaveOwner, session.ProjectOffer) (*session.ProjectResult, error)
	ReadProject(context.Context, assistantcontext.SaveOwner, session.ProjectOffer) *session.ProjectResult
}

const projectTool = "assistant_propose_project"

const projectInstructions = `
Project planning takes precedence over the hire instructions above. When the person describes a project of their own to plan or organize (an event, trip, launch, move, etc.), call assistant_propose_project INSTEAD of offering a hire, doing the project, giving recipes or listing steps. Use just that call. Give a short recap in their terms; leave missing dates, people and other optional details open. Only if the aim itself is too vague for a brief, call it with just one question instead. Use continuation=true only for an answer or addition to the immediately preceding project. Ordinary questions, advice, chat, quoted text and a bare yes are not projects: answer directly. Keep explicit hires and individual assignments to produce a deliverable on the hire path. Nothing is set up or started by the call; only the person can choose Set it up.`

var projectDefinition = llm.Tool{
	Name: projectTool, Description: "Reflect a personal project and offer a workspace with its own manager. Text only, no creation or work. Never for a standalone question or explicit hire.",
	Parameters: map[string]any{"type": "object", "properties": map[string]any{
		"workspace_name": map[string]any{"type": "string", "maxLength": 80, "description": "Short project name, preserving the person's title."},
		"brief":          map[string]any{"type": "string", "maxLength": 300, "description": "One line: the person's goal, not instructions to begin work."},
		"recap":          map[string]any{"type": "string", "maxLength": 155, "description": "Reflect the goal in one short sentence. Don't enumerate the details."},
		"question":       map[string]any{"type": "string", "maxLength": 200, "description": "Only if the aim is unclear, one question instead of a proposal."},
		"continuation":   map[string]any{"type": "boolean"},
	}, "additionalProperties": false},
}

type projectArgs struct {
	Name         string `json:"workspace_name"`
	Brief        string `json:"brief"`
	Recap        string `json:"recap"`
	Question     string `json:"question"`
	Continuation bool   `json:"continuation"`
}

type projectTurn struct {
	// A named plan with supporting detail already has enough for a draft.
	// The model may condense it, not turn optional details into prerequisites.
	draft    *projectArgs
	previous *session.ProjectOffer
	offer    *session.ProjectOffer
}

func (h *HomeAssistantAskHandler) projectTurn(ctx context.Context, p *hireProposalTurn, prompt string) *projectTurn {
	if h.Projects.DB == nil || h.ProjectSetup == nil || isHireRequestHint(prompt) || simpleHQGreeting(prompt) {
		return nil
	}
	text := strings.ToLower(strings.TrimSpace(prompt))
	for _, lead := range []string{"how ", "what ", "when ", "why ", "where ", "who ", "which ", "is ", "does ", "do i ", "should i ", "tell me about ", "hire ", "delegate "} {
		if strings.HasPrefix(text, lead) {
			return nil
		}
	}
	opening := projectOpening(prompt)
	// Planning can just be context for an ordinary question. Never replace
	// the answer to that question with the host's local draft.
	if end := strings.IndexAny(opening, ".!;"); end >= 0 && strings.Contains(opening[end+1:], "?") {
		return nil
	}
	turn := &projectTurn{}
	if c := p.conversation; c.id != "" {
		offers, err := h.Projects.List(ctx, c.turn.saveOwner(), c.id)
		if err != nil {
			return nil
		}
		if len(offers) > 0 && offers[0].OperationID == "" {
			turn.previous = &offers[0]
		}
	}
	if turn.previous == nil && len(p.earlier) == 0 {
		if end := strings.IndexAny(opening, ".!?;"); end > 0 && !thinProjectName(opening[:end]) && len(strings.Fields(opening[end+1:])) >= 5 {
			turn.draft = &projectArgs{Name: strings.TrimSpace(opening[:end]), Brief: prompt}
		}
	}
	return turn
}

func (t *projectTurn) instructions() string {
	if t.draft != nil {
		return projectInstructions + " The person has supplied the project and its aim. Call assistant_propose_project now with workspace_name, brief and recap. Do not ask a question."
	}
	if t.previous == nil {
		return projectInstructions + " There is no preceding project to continue."
	}
	return projectInstructions + fmt.Sprintf(" Previous project (reference only): asked for clarification=%t, name=%q, brief=%q.", t.previous.Question, t.previous.Name, t.previous.Brief)
}

func (p *hireProposalTurn) proposeProject(ctx context.Context, raw string) (string, error) {
	// A reply to a pending question continues it unless the model identifies
	// a separate project. Only this immediate predecessor is eligible.
	previous := p.project.previous
	args := projectArgs{Continuation: previous != nil && previous.Question}
	d := json.NewDecoder(strings.NewReader(raw))
	d.DisallowUnknownFields()
	if len(raw) > 8000 || !utf8.ValidString(raw) || d.Decode(&args) != nil || d.Decode(new(any)) != io.EOF || !p.conversation.turn.ledger.charge(utf8.RuneCountInString(raw)) {
		return "", errHireProposalInvalid
	}
	if draft := p.project.draft; draft != nil && (args.Question != "" || args.Name == "" || args.Brief == "") {
		args = *draft
	}
	return p.reviewProject(ctx, args)
}

func thinProjectName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "", "a project", "something", "this", "it", "my project":
		return true
	}
	return false
}

// Keep complete sentences when the host has to draw a brief from a long
// description. The note, unlike this preview, always uses the whole message.
func projectBrief(text string) string {
	line := strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(line) <= personalassistant.BriefMaxRunes {
		return line
	}
	short := oneLineHireText(line, personalassistant.BriefMaxRunes-1)
	if end := strings.LastIndexAny(short, ".!?。！？"); end >= 0 {
		_, size := utf8.DecodeRuneInString(short[end:])
		return short[:end+size]
	}
	return short + "…"
}

func projectText(name, brief string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\") && safeHireText(name) && utf8.RuneCountInString(name) <= personalassistant.HireWorkspaceNameMaxRunes && brief != "" && safeHireText(brief) && utf8.RuneCountInString(brief) <= personalassistant.BriefMaxRunes
}

func (p *hireProposalTurn) reviewProject(ctx context.Context, args projectArgs) (string, error) {
	if err := p.revalidate(ctx); err != nil {
		return "", err
	}
	t := p.project
	if !args.Continuation {
		t.previous = nil
	} else if t.previous == nil {
		return "", errHireProposalInvalid
	}
	if q := oneLineHireText(args.Question, 200); q != "" {
		if !safeHireText(q) || strings.Count(q, "?") > 1 {
			return "", errHireProposalInvalid
		}
		t.offer = &session.ProjectOffer{Question: true}
		return q, nil
	}
	offer := &session.ProjectOffer{}
	offer.Name = oneLineHireText(args.Name, personalassistant.HireWorkspaceNameMaxRunes)
	offer.Brief = projectBrief(args.Brief)
	if !projectText(offer.Name, offer.Brief) {
		return "", errHireProposalInvalid
	}
	if err := p.handler.ProjectSetup.ReviewProject(ctx, offer); err != nil {
		t.offer = &session.ProjectOffer{Question: true}
		return "I couldn’t verify a new manager and workspace under that name. What other name would you like to use?", nil
	}
	t.offer = offer
	recap := strings.Join(strings.Fields(args.Recap), " ")
	if recap == "" || utf8.RuneCountInString(recap) > 155 || !safeHireText(recap) {
		recap = "You want to plan “" + offer.Name + "”. I can give it a workspace of its own."
	}
	return recap, nil
}

// A planning opener owns incidental words like date or temperature. Do not
// redirect a specialist request (for instance, booking a trip) on that basis.
func projectOpening(prompt string) string {
	text := strings.Join(strings.Fields(prompt), " ")
	for {
		for _, lead := range []string{"help me plan ", "help me organize ", "i'm planning ", "i’m planning ", "i am planning ", "my project is ", "i want to plan "} {
			if len(text) > len(lead) && strings.EqualFold(text[:len(lead)], lead) {
				return text[len(lead):]
			}
		}
		// Strip one polite prefix at a time, preserving the title's case and
		// testing the opening before stripping "help me" itself.
		before := text
		for _, prefix := range compositionPolitePrefixes {
			if len(text) > len(prefix) && strings.EqualFold(text[:len(prefix)], prefix) {
				text = text[len(prefix):]
				break
			}
		}
		if before == text {
			return ""
		}
	}
}

// With no Default model, handle only unambiguous planning requests locally.
// Never let the provider factory pick a fallback model for this review.
func (p *hireProposalTurn) localProject(ctx context.Context, prompt string) (string, bool) {
	if p.handler.SystemModel != nil {
		if provider, model := p.handler.SystemModel.GetSystemModel(); provider != "" && model != "" {
			return "", false
		}
	}
	name := projectOpening(prompt)
	// An explicit new opener is never a name/aim supplied in response to
	// the last question. Do not carry that project's private words forward.
	continuing := name == "" && p.project.previous != nil && p.project.previous.Question
	if name == "" {
		if !continuing {
			return "", false
		}
		name = prompt
	}
	if end := strings.IndexAny(name, ".!?;"); end >= 0 {
		name = name[:end]
	}
	args := projectArgs{Name: strings.TrimSpace(name), Brief: prompt, Continuation: continuing}
	if thinProjectName(name) {
		args.Question = "What would you like this project to accomplish?"
	}
	answer, err := p.reviewProject(ctx, args)
	return answer, err == nil
}

func (p *hireProposalTurn) saveProject(ctx context.Context, reply *HomeAssistantAskResponse) {
	t := p.project
	c := reply.Conversation
	if c == nil || !c.Stored || c.UserMessageID == "" || c.AssistantMessageID == "" {
		return
	}
	owner := p.conversation.turn.saveOwner()
	owner.ExpectedConversationRevision = "" // the attributed turn just advanced it
	t.offer.ConversationID, t.offer.MessageID = c.ID, c.AssistantMessageID
	if err := p.handler.Projects.Save(ctx, owner, t.offer, c.UserMessageID, t.previous); err != nil {
		reply.Response = "I couldn’t save that review. Nothing was created. Reopen this conversation and try again."
		return
	}
	if !t.offer.Question {
		reply.Project = &t.offer.ProjectCard
	}
}

func (h *HomeAssistantAskHandler) projectHistory(ctx context.Context, id string) []session.ProjectCard {
	if h.Projects.DB == nil || h.ProjectSetup == nil {
		return nil
	}
	owner, err := h.canonicalConversationOwner(ctx)
	if err != nil {
		return nil
	}
	offers, err := h.Projects.List(ctx, owner, id)
	if err != nil {
		return nil
	}
	var cards []session.ProjectCard
	for _, offer := range offers {
		if offer.Question {
			continue
		}
		if offer.OperationID != "" {
			offer.Result = h.ProjectSetup.ReadProject(ctx, owner, offer)
		}
		cards = append(cards, offer.ProjectCard)
	}
	return cards
}

func projectConflict(w http.ResponseWriter) {
	writeConversationError(w, http.StatusConflict, "project_changed", "This review changed or the name is taken. Reopen the conversation and review the project again.")
}

type projectRef struct {
	ConversationID string `json:"conversation_id"`
	Revision       string `json:"revision"`
}

func (h *HomeAssistantAskHandler) savedProject(r *http.Request, ref projectRef) (assistantcontext.SaveOwner, session.ProjectOffer, bool) {
	owner, err := h.canonicalConversationOwner(r.Context())
	if err == nil && h.Projects.DB != nil && h.ProjectSetup != nil && ref.ConversationID != "" && ref.Revision != "" {
		offers, err := h.Projects.List(r.Context(), owner, ref.ConversationID)
		if err == nil {
			for _, offer := range offers {
				if !offer.Question && offer.ID == r.PathValue("id") && offer.Revision == ref.Revision && offer.ConversationID == ref.ConversationID {
					return owner, offer, true
				}
			}
		}
	}
	return owner, session.ProjectOffer{}, false
}

func (h *HomeAssistantAskHandler) SetupProject(w http.ResponseWriter, r *http.Request) {
	var ref projectRef
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if d.Decode(&ref) != nil || d.Decode(new(any)) != io.EOF {
		projectConflict(w)
		return
	}
	owner, offer, ok := h.savedProject(r, ref)
	if !ok {
		projectConflict(w)
		return
	}
	result, err := h.ProjectSetup.SetupProject(r, owner, offer)
	if err != nil {
		projectConflict(w)
		return
	}
	offer.Result = result
	orihttp.WriteJSON(w, offer.ProjectCard)
}

func (h *HomeAssistantAskHandler) EditProject(w http.ResponseWriter, r *http.Request) {
	var input struct {
		projectRef
		Name  string `json:"name"`
		Brief string `json:"brief"`
	}
	if !orihttp.ParseJSONBody(w, r, &input) {
		return
	}
	owner, offer, ok := h.savedProject(r, input.projectRef)
	if !ok || offer.OperationID != "" {
		projectConflict(w)
		return
	}
	offer.Name = strings.Join(strings.Fields(input.Name), " ")
	offer.Brief = strings.Join(strings.Fields(input.Brief), " ")
	if !projectText(offer.Name, offer.Brief) || h.ProjectSetup.ReviewProject(r.Context(), &offer) != nil || h.Projects.Edit(r.Context(), owner, &offer) != nil {
		projectConflict(w)
		return
	}
	orihttp.WriteJSON(w, offer.ProjectCard)
}

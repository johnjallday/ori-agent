package chathttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type connectedChatTool struct {
	toolapi.Tool
	runtime string
}
type writeProposal struct {
	setup     *setupProposal
	resolveHQ func(context.Context) (*connectedChatTool, error) // revalidate the pinned HQ grant, never search by bare tool name
	index     int
	requested string // includes a utility alias whose access policy may be narrower
	runtime   string
	original  toolapi.Tool // pinned target; a replacement server never receives these arguments
	call      session.WriteCardCall
}
type waitingWrites struct {
	reads         []session.ServerRead
	calls         []writeProposal
	validateOwner func(context.Context) error // optional attended-turn authority
}

func (w *waitingWrites) discard() error {
	var err error
	for _, c := range w.calls {
		if c.setup != nil && c.setup.discard != nil {
			err = errors.Join(err, c.setup.discard())
		}
	}
	return err
}

func preparedArguments(t toolapi.Tool, args string) (string, error) {
	if p, ok := t.(interface{ PrepareArguments(string) (string, error) }); ok {
		return p.PrepareArguments(args)
	}
	return args, nil
}

func (h *Handler) inspectConnectedCall(ctx context.Context, ag *resolvedChatAgent, t *connectedChatTool, args string) (*writeProposal, string, error) {
	args, err := preparedArguments(t.Tool, args)
	if err != nil {
		return nil, "", err
	}
	wsID, server, id, scoped := workspace.ParseRuntimeMCPServerName(t.runtime)
	tool := t.Definition().Name
	label := t.runtime
	var binding *workspace.MCPBinding
	var locations []string
	if scoped {
		if wsID != ag.route.WorkspaceID || h.workspaceStore == nil {
			return nil, "", errors.New("connection is not available in this workspace")
		}
		ws, err := h.workspaceStore.Get(wsID)
		if err != nil {
			return nil, "", err
		}
		label = server
		b, ok := ws.ChatMCPBinding(id)
		if !ok {
			return nil, "", errors.New("connection is no longer available")
		}
		if !b.Enabled || b.ServerName != server || !b.ToolAllowed(tool) {
			return nil, "", errors.New("connection or tool is no longer enabled")
		}
		binding = b
		if b.DeleteToolMode != workspace.DeleteToolsOptIn && b.ManagedFiles && h.fileStore != nil && b.ServerName == "filesystem" {
			if fs, ok := t.Tool.(interface{ StandardFilesystem() bool }); ok && fs.StandardFilesystem() {
				if own, err := h.fileStore.GetFolderPath(wsID); err == nil {
					var direct bool
					direct, locations = ws.ChatFileWriteScope(*b, own, tool, args)
					if direct {
						return nil, args, nil
					}
				}
			}
		}
		if b.Alias != "" {
			label = b.Alias
		}
	}
	var direct, mark, canDelete bool
	if binding == nil || binding.DeleteToolMode == workspace.DeleteToolsOptIn || !binding.ManagedFiles || !workspace.ChatFilesystemWrite(tool) {
		direct, mark, canDelete, err = chatCallPolicy(ctx, binding, t.Tool)
		if err != nil {
			return nil, "", err
		}
	} else {
		canDelete = tool == "delete_file"
	}
	if direct {
		return nil, args, nil
	}
	choice := ""
	if mark {
		choice = uuid.NewString()
	}
	return &writeProposal{runtime: t.runtime, original: t.Tool, call: session.WriteCardCall{Connection: label, Tool: tool, CanDelete: canDelete, Arguments: args, State: "Waiting", ReadChoice: choice, Locations: locations}}, args, nil
}

type writeInbox struct {
	mu        sync.Mutex
	bySession map[string]*pendingWriteCard
}
type pendingWriteCard struct {
	mu      sync.Mutex
	view    session.WriteCard
	message *pendingMessage // set for a message card, which has no batch to run
	route   normalizedChatRouteContext
	batch   ExecuteToolCallsResult
	resume  func(http.ResponseWriter, context.Context, ExecuteToolCallsResult)
	timer   *time.Timer
}

// Each request owns its own deadlines. Only the transcript, original turn
// record, and loop counters survive a pause, not the ResponseWriter or CLI.
func (h *Handler) driveWriteAwareLoop(w http.ResponseWriter, base, ctx context.Context, ag *resolvedChatAgent, agentName, sessionID, content string, calls []llm.ToolCall, callbacks func(context.Context, context.Context) boundedToolLoopCallbacks, finish func(http.ResponseWriter, context.Context, boundedToolLoopResult)) {
	var drive func(http.ResponseWriter, context.Context, context.Context, boundedToolLoopConfig)
	drive = func(w http.ResponseWriter, base, ctx context.Context, cfg boundedToolLoopConfig) {
		result := h.runBoundedToolLoop(content, calls, cfg, callbacks(ctx, base))
		cp := result.checkpoint
		if cp == nil {
			finish(w, base, result)
			return
		}
		turn := chatTurnOf(base)
		h.showWriteCard(w, base, ag.route, agentName, sessionID, cp.batch, func(w http.ResponseWriter, next context.Context, batch ExecuteToolCallsResult) {
			if turn != nil {
				next = context.WithValue(next, chatTurnKey{}, turn)
			}
			ctx, cancel := context.WithTimeout(next, ChatRequestTimeout)
			defer cancel()
			fresh, err := h.resolveEffectiveAgent(agentName, ag.route)
			if err != nil {
				if batch.setupChanged {
					writeJSONResponse(w, map[string]any{"response": "The server is ready. Send a new message to use it; the agent could not continue this reply."})
					return
				}
				writeErrorResponse(w, "Agent is no longer available for a follow-up.")
				return
			}
			if fresh.Settings.Provider != ag.Settings.Provider || fresh.Settings.Model != ag.Settings.Model {
				if batch.setupChanged {
					writeJSONResponse(w, map[string]any{"response": "The server is ready. The model changed during setup; send a new message to use it."})
					return
				}
				writeErrorResponse(w, "The agent’s model changed while this request waited. Your decision is saved; start a new turn with the new model.")
				return
			}
			// Keep only turn-local context. Dispatch and persistence must not
			// restore a tool grant or agent setting removed during the pause.
			fresh.memoryRecipient = ag.memoryRecipient
			fresh.WorkspaceTools = ag.WorkspaceTools
			if fresh.WorkspaceTools != nil && fresh.WorkspaceTools.pictureLook != nil {
				fresh.WorkspaceTools.pictureLook.Until = pictureLooksUntil()
			}
			fresh.Messages = ag.Messages
			fresh.turnSkill = ag.turnSkill
			if batch.setupChanged {
				fresh.refreshedTools = h.buildChatToolList(fresh, agentName, ag.turnSkill)
			} else {
				fresh.refreshedTools = ag.refreshedTools
			}
			*ag = *fresh
			cp.batch = batch
			drive(w, next, ctx, boundedToolLoopConfig{resume: cp})
		})
	}
	drive(w, base, ctx, boundedToolLoopConfig{})
}

func (h *Handler) showWriteCard(w http.ResponseWriter, ctx context.Context, route normalizedChatRouteContext, agentName, sessionID string, batch ExecuteToolCallsResult, resume func(http.ResponseWriter, context.Context, ExecuteToolCallsResult)) {
	card, err := h.saveWaitingCard(ctx, route, agentName, sessionID, batch, resume)
	if err != nil {
		writeErrorResponse(w, err.Error())
		return
	}
	writeJSONResponse(w, map[string]any{"write_card": card, "response": "Waiting for your decision."})
}

func (h *Handler) saveWaitingCard(ctx context.Context, route normalizedChatRouteContext, agentName, sessionID string, batch ExecuteToolCallsResult, resume func(http.ResponseWriter, context.Context, ExecuteToolCallsResult)) (*session.WriteCard, error) {
	owned := false
	defer func() {
		if !owned {
			_ = batch.waiting.discard() // startup cleanup retries unowned checkouts
		}
	}()
	if _, ok := h.sessionStore.(session.WriteCardStore); !ok || sessionID == "" || route.WorkspaceID == "" {
		return nil, errors.New("nothing ran on this connection. Open the workspace conversation and ask again")
	}
	p := &pendingWriteCard{view: session.WriteCard{ServerReads: batch.waiting.reads, ID: uuid.NewString(), SessionID: sessionID, WorkspaceID: route.WorkspaceID, Agent: agentName, State: "Waiting"}, route: route, batch: batch, resume: resume}
	type key struct{ runtime, tool string }
	choices := make(map[key]string)
	for _, c := range batch.waiting.calls {
		if c.call.ReadChoice != "" {
			k := key{c.runtime, c.call.Tool}
			if choice := choices[k]; choice != "" {
				c.call.ReadChoice = choice
			} else {
				choices[k] = c.call.ReadChoice
			}
		}
		p.view.Calls = append(p.view.Calls, c.call)
	}
	view, err := h.holdCard(ctx, p)
	owned = err == nil
	return view, err
}

// holdCard saves a new card and makes it the conversation's one waiting card.
func (h *Handler) holdCard(ctx context.Context, p *pendingWriteCard) (*session.WriteCard, error) {
	store, ok := h.sessionStore.(session.WriteCardStore)
	sessionID := p.view.SessionID
	if !ok || sessionID == "" || p.view.WorkspaceID == "" {
		return nil, errors.New("this conversation cannot hold a request")
	}
	h.dismissWaitingWrites(ctx, sessionID)
	h.writes.mu.Lock()
	defer h.writes.mu.Unlock()
	if h.writes.bySession == nil {
		h.writes.bySession = make(map[string]*pendingWriteCard)
	}
	if h.writes.bySession[sessionID] != nil || store.SaveWriteCard(ctx, p.view, true) != nil {
		return nil, errors.New("could not save this request in its conversation. The proposed calls did not run")
	}
	h.writes.bySession[sessionID] = p
	p.timer = time.AfterFunc(30*time.Minute, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		h.closeWaiting(ctx, p, "Expired")
	})
	return p.viewCopy(), nil
}

func (h *Handler) waitingCard(id string) *pendingWriteCard {
	h.writes.mu.Lock()
	defer h.writes.mu.Unlock()
	return h.writes.bySession[id]
}
func (h *Handler) forgetCard(p *pendingWriteCard) {
	h.writes.mu.Lock()
	defer h.writes.mu.Unlock()
	if h.writes.bySession[p.view.SessionID] == p {
		delete(h.writes.bySession, p.view.SessionID)
	}
	p.timer.Stop()
}
func (h *Handler) dismissWaitingWrites(ctx context.Context, id string) {
	if p := h.waitingCard(id); p != nil {
		h.closeWaiting(ctx, p, "Not run")
	}
}
func (h *Handler) closeWaiting(ctx context.Context, p *pendingWriteCard, state string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	h.closeWaitingLocked(ctx, p, state)
}

func (h *Handler) closeWaitingLocked(ctx context.Context, p *pendingWriteCard, state string) {
	if p.view.State != "Waiting" {
		if p.message != nil { // it ended, but that could not be saved
			_ = h.saveMessage(ctx, p)
			h.forgetCard(p)
		}
		return
	}
	p.message.letGo()
	if message := p.view.Message(); message != nil {
		message.Line, message.Fix, message.Asking = "", "", false
	}
	p.view.State = state
	cleanupErr := p.batch.waiting.discard()
	if state == "Expired" {
		p.view.Notice = "This request expired. Ask again."
	}
	for i := range p.view.Calls {
		if p.view.Calls[i].State == "Waiting" {
			p.view.Calls[i].State = "Not run"
		}
	}
	if cleanupErr != nil {
		p.view.Notice = cleanupErr.Error()
	}
	_ = h.sessionStore.(session.WriteCardStore).SaveWriteCard(context.WithoutCancel(ctx), p.view, false)
	h.forgetCard(p)
}

// resolveApprovedCall checks today's agent, allowlist, binding and scope. A
// different matching tool on another server cannot stand in for this one.
func (h *Handler) resolveApprovedCall(ctx context.Context, p *pendingWriteCard, c writeProposal) (*connectedChatTool, error) {
	if err := h.managerGuard.Check(p.view.WorkspaceID); err != nil {
		return nil, err
	}
	if c.resolveHQ != nil {
		return c.resolveHQ(ctx)
	}
	ag, err := h.resolveEffectiveAgent(p.view.Agent, p.route)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(ag.MCPServers, c.runtime) {
		return nil, errors.New("this connection is no longer available")
	}
	ag.MCPServers = []string{c.runtime}
	resolved, _ := h.findTool(ag, c.requested)
	bound, ok := resolved.(*connectedChatTool)
	if !ok || bound.runtime != c.runtime || bound.Definition().Name != c.call.Tool {
		if reason := h.switchedOffReason(ag, c.call.Tool); reason != "" {
			return nil, errors.New(reason)
		}
		return nil, errors.New("this tool is no longer available on the connection")
	}
	args, err := preparedArguments(bound.Tool, c.call.Arguments)
	if err != nil || args != c.call.Arguments {
		return nil, errors.New("the connection's arguments changed; ask again")
	}
	return bound, nil
}

// cardAnswer is all a page may say about a card. Text and Person belong to the
// Send press of a message card; every other card takes a decision only.
type cardAnswer struct {
	ID     string  `json:"id"`
	Choice string  `json:"choice"`
	Text   *string `json:"text"`
	Person *string `json:"person"`
}

// WriteCardHandler accepts identifiers and a decision, never tool arguments.
// For a message card it also takes the words and which listed person.
func (h *Handler) WriteCardHandler(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if !isTrustedChatRequestSource(r) {
		orihttp.Forbidden(w, "Request origin not allowed")
		return
	}
	var in cardAnswer
	if !orihttp.ParseJSONBody(w, r, &in) {
		return
	}
	sid := h.getSessionID(r)
	ctx := r.Context()
	store, ok := h.sessionStore.(session.WriteCardStore)
	if !ok || sid == "" {
		orihttp.NotFound(w, "No such request in this conversation")
		return
	}
	p := h.waitingCard(sid)
	card, err := store.ReadWriteCard(ctx, sid, in.ID)
	if err != nil {
		orihttp.NotFound(w, "No such request in this conversation")
		return
	}
	if (in.Text != nil || in.Person != nil) && (card.Message() == nil || in.Choice != "send") {
		orihttp.BadRequest(w, "This request takes a decision only")
		return
	}
	// A message card may have ended a wait since it was saved. One that sends
	// just now is locked, and what is saved says so.
	if p != nil && p.view.ID == in.ID && p.message != nil && in.Choice == "status" && p.mu.TryLock() {
		h.refreshMessage(ctx, p)
		showMessage(w, p)
		p.mu.Unlock()
		return
	}
	if p == nil || p.view.ID != in.ID || in.Choice == "status" {
		writeJSONResponse(w, map[string]any{"write_card": card})
		return
	}
	p.mu.Lock()
	if p.view.State != "Waiting" {
		writeJSONResponse(w, map[string]any{"write_card": p.view})
		p.mu.Unlock()
		return
	}
	if p.message != nil {
		h.answerMessage(w, r, p, in)
		p.mu.Unlock()
		return
	}
	// Validate the entire HQ batch before marking a tool or executing its first
	// call. Losing any grant expires the card, rather than partially applying it.
	if validate := p.batch.waiting.validateOwner; validate != nil {
		err := validate(ctx)
		for i, c := range p.batch.waiting.calls {
			if err != nil {
				break
			}
			if p.view.Calls[i].State == "Waiting" {
				_, err = h.resolveApprovedCall(ctx, p, c)
			}
		}
		if err != nil {
			h.closeWaitingLocked(ctx, p, "Expired")
			writeJSONResponse(w, map[string]any{"write_card": p.view})
			p.mu.Unlock()
			return
		}
	}
	mark := in.Choice != "confirm" && in.Choice != "decline"
	if mark {
		matched := false
		for i, row := range p.view.Calls {
			if row.ReadChoice != "" && row.ReadChoice == in.Choice {
				if row.State != "Waiting" {
					writeJSONResponse(w, map[string]any{"write_card": p.view})
					p.mu.Unlock()
					return
				}
				if err := h.markChatRead(ctx, p, p.batch.waiting.calls[i]); err != nil {
					p.mu.Unlock()
					orihttp.Conflict(w, err.Error())
					return
				}
				matched = true
				p.view.Notice = row.Tool + " now runs without asking in this workspace. Undo with Ask again in the workspace toolbox."
				break
			}
		}
		if !matched {
			p.mu.Unlock()
			orihttp.BadRequest(w, "Unknown decision")
			return
		}
	}
	// Save the claim before the first external effect. An interrupted response
	// is never a reason to replay a write.
	p.view.State = "Running"
	if err := store.SaveWriteCard(ctx, p.view, false); err != nil {
		p.view.State = "Waiting"
		p.mu.Unlock()
		orihttp.Conflict(w, "Conversation changed; nothing ran")
		return
	}
	failed := false
	for i, c := range p.batch.waiting.calls {
		row := &p.view.Calls[i]
		if row.State != "Waiting" || (mark && row.ReadChoice != in.Choice && !failed) {
			continue
		}
		result := &p.batch.Results[c.index]
		switch {
		case in.Choice == "decline":
			row.State = "Declined"
			result.Result = "The person declined this call. It did not run."
			if c.setup != nil && c.setup.discard != nil {
				if err := c.setup.discard(); err != nil {
					row.Error = err.Error()
					result.Result += " " + row.Error
				}
			}
		case failed:
			row.State = "Not run"
			result.Result = "Not run because an earlier call failed."
		default:
			var err error
			if c.setup != nil {
				callCtx, cancel := context.WithTimeout(ctx, ToolExecutionTimeout)
				result.Result, err = h.applySetup(callCtx, p, c)
				cancel()
				p.batch.setupChanged = err == nil
				if err != nil && c.setup.discard != nil {
					err = errors.Join(err, c.setup.discard())
				}
			} else if _, err = h.resolveApprovedCall(ctx, p, c); err == nil {
				callCtx, cancel := context.WithTimeout(ctx, ToolExecutionTimeout)
				result.Result, err = c.original.Call(callCtx, c.call.Arguments)
				cancel()
			}
			result.Success = err == nil
			row.State = "Ran"
			if err != nil {
				failed = true
				row.State = "Failed"
				row.Error = err.Error()
				result.Result = fmt.Sprintf("Call failed: %v", err)
				if c.setup != nil {
					row.Error, result.Result = setupFailure(err)
				}
			}
		}
	}
	if failed {
		for i, row := range p.view.Calls {
			if row.State == "Waiting" {
				p.view.Calls[i].State = "Not run"
				p.batch.Results[p.batch.waiting.calls[i].index].Result = "Not run because a call failed."
			}
		}
	}
	if !failed && mark && slices.ContainsFunc(p.view.Calls, func(c session.WriteCardCall) bool { return c.State == "Waiting" }) {
		p.view.State = "Waiting"
		err := store.SaveWriteCard(context.WithoutCancel(ctx), p.view, false)
		if err != nil {
			h.forgetCard(p)
			p.mu.Unlock()
			orihttp.InternalError(w, "Could not save the updated request")
			return
		}
		writeJSONResponse(w, map[string]any{"write_card": p.view})
		p.mu.Unlock()
		return
	}
	p.view.State = "Ran"
	if failed {
		p.view.State = "Failed"
	} else if in.Choice == "decline" {
		p.view.State = "Declined"
	}
	for i, c := range p.batch.waiting.calls {
		p.batch.Results[c.index].cardState = p.view.Calls[i].State
	}
	saveErr := store.SaveWriteCard(context.WithoutCancel(ctx), p.view, false)
	h.forgetCard(p)
	batch := p.batch
	batch.waiting = nil
	// Always feed confirmed/declined calls to the model, even a JSON array
	// result that would otherwise short-circuit to structured rendering.
	batch.CombinedResult, _, _ = processToolResultsCommon(batch.Results)
	batch.HasStructuredResult = false
	batch.StructuredData = nil
	resume := p.resume
	p.mu.Unlock()
	if saveErr != nil {
		orihttp.InternalError(w, "Could not save the final state. Do not retry this action.")
		return
	}
	resume(w, ctx, batch)
}

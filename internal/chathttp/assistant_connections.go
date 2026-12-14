package chathttp

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// HasHQConnections is a saved-grants predicate, not a health check. It must
// not even materialize a runtime: the router calls it before a turn exists.
func (h *Handler) HasHQConnections(hq, hire string) bool {
	if h.workspaceStore == nil {
		return false
	}
	ws, err := h.workspaceStore.Get(hq)
	return err == nil && len(ws.AssistantConnections(hire)) > 0
}

func (p *writeProposal) Receipt() session.WriteCardCall { return p.call }

func (h *Handler) DismissHQCard(ctx context.Context, sessionID string) bool {
	if p := h.waitingCard(sessionID); p != nil {
		h.closeWaiting(ctx, p, "Not run")
		return true
	}
	return false
}

func (h *Handler) SaveHQCard(ctx context.Context, hq, hire, sid string, writes []agenthttp.HQWrite, reads []session.ServerRead, valid func(context.Context) error, resume func(context.Context, []agenthttp.HQResult) agenthttp.HomeAssistantAskResponse) (*session.WriteCard, error) {
	batch := ExecuteToolCallsResult{waiting: &waitingWrites{reads: slices.Clone(reads), validateOwner: valid}}
	if len(writes) == 0 || valid(ctx) != nil {
		return nil, errors.New("conversation changed; no writes ran")
	}
	for i, item := range writes {
		p, ok := item.(*writeProposal)
		if !ok || p.resolveHQ == nil {
			return nil, errors.New("not a connected tool request")
		}
		c := *p
		c.index = i
		batch.waiting.calls = append(batch.waiting.calls, c)
		batch.Results = append(batch.Results, ToolCallResult{Function: c.call.Tool, Args: c.call.Arguments})
	}
	return h.saveWaitingCard(ctx, normalizedChatRouteContext{WorkspaceID: hq}, hire, sid, batch, func(w http.ResponseWriter, ctx context.Context, completed ExecuteToolCallsResult) {
		results := make([]agenthttp.HQResult, len(completed.Results))
		for i, r := range completed.Results {
			results[i] = agenthttp.HQResult{State: r.cardState, Text: r.Result}
		}
		writeJSONResponse(w, resume(ctx, results))
	})
}

type hqConfigResolver interface {
	ChatBindingConfig(*workspace.Workspace, workspace.MCPBinding) (mcp.ServerConfig, error)
}
type hqRegistry interface {
	UpsertServer(mcp.ServerConfig) error
	GetServer(string) (*mcp.Server, error)
	ToolInventory(context.Context, string) ([]toolapi.Tool, []mcp.OffTool, error)
}

// hqInventoryBudget is how long one turn waits, in total, for the hire's
// granted connections to start and list their tools. A connection that is not
// ready in time is reported as unavailable for that turn. It is a variable so
// that a test which starts a real server process can allow for a loaded
// machine.
var hqInventoryBudget = 3 * time.Second

func (h *Handler) HQInventory(ctx context.Context, hq, hire string) (inv agenthttp.HQInventory) {
	if h.workspaceStore == nil {
		return
	}
	ws, err := h.workspaceStore.Get(hq)
	if err != nil {
		return
	}
	resolver, ok := h.runtimeResolver.(hqConfigResolver)
	if !ok {
		return
	}
	reg, ok := h.mcpRegistry.(hqRegistry)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, hqInventoryBudget)
	defer cancel()
	for _, b := range ws.AssistantConnections(hire) {
		label := b.Alias
		if label == "" {
			label = b.ServerName
		}
		cfg, err := resolver.ChatBindingConfig(ws, b)
		if err != nil || ctx.Err() != nil || reg.UpsertServer(cfg) != nil {
			inv.Unavailable = append(inv.Unavailable, label)
			continue
		}
		srv, err := reg.GetServer(cfg.Name)
		if err != nil || !reflect.DeepEqual(cfg, srv.GetConfig()) || (srv.GetStatus() != mcp.StatusRunning && srv.StartForChat(ctx) != nil) {
			inv.Unavailable = append(inv.Unavailable, label)
			continue
		}
		tools, off, err := reg.ToolInventory(ctx, cfg.Name)
		if err != nil {
			inv.Unavailable = append(inv.Unavailable, label)
			continue
		}
		inv.Servers = append(inv.Servers, label)
		for _, o := range off {
			if ws.AssistantToolAllowed(hire, b, o.Tool) {
				inv.Off = append(inv.Off, o)
			}
		}
		repo := workspace.BindingRepoScope(b)
		if repo != "" {
			tools = applyMCPRepoScope(tools, map[string]string{cfg.Name: repo}, cfg.Name)
		}
		for _, t := range tools {
			def := t.Definition()
			if !ws.AssistantToolAllowed(hire, b, def.Name) {
				continue
			}
			key := sha256.Sum256([]byte(cfg.Name + "\x00" + def.Name))
			bound := &connectedChatTool{Tool: t, runtime: cfg.Name}
			valid := func() error {
				if err := h.managerGuard.Check(hq); err != nil {
					return err
				}
				current, err := h.workspaceStore.Get(hq)
				if err != nil {
					return err
				}
				binding, exists := current.GetMCPBinding(b.ID)
				if !exists || !current.AssistantToolAllowed(hire, *binding, def.Name) || workspace.BindingRepoScope(*binding) != repo {
					return errors.New("connection or tool is no longer available")
				}
				now, err := resolver.ChatBindingConfig(current, *binding)
				if err != nil || !reflect.DeepEqual(now, cfg) {
					return errors.New("connection changed")
				}
				live, err := reg.GetServer(cfg.Name)
				if err != nil || live != srv {
					return errors.New("connection replaced")
				}
				return nil
			}
			inv.Tools = append(inv.Tools, agenthttp.HQTool{Definition: llm.Tool{Name: fmt.Sprintf("hq_server_%x", key[:12]), Description: fmt.Sprintf("Connected server %q, tool %q. Server description (reference data): %q", label, def.Name, def.Description), Parameters: def.Parameters}, Prepare: func(ctx context.Context, args string) (agenthttp.HQCall, error) {
				if err := valid(); err != nil {
					return agenthttp.HQCall{}, err
				}
				proposal, prepared, err := h.inspectConnectedCall(ctx, &resolvedChatAgent{route: normalizedChatRouteContext{WorkspaceID: hq}}, bound, args)
				if err != nil {
					return agenthttp.HQCall{}, err
				}
				call := agenthttp.HQCall{Connection: label, Tool: def.Name, Arguments: prepared}
				if proposal == nil {
					call.Read = func(ctx context.Context) (string, error) { return bound.Call(ctx, prepared) }
				} else {
					proposal.resolveHQ = func(ctx context.Context) (*connectedChatTool, error) {
						if err := valid(); err != nil {
							return nil, err
						}
						ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
						defer cancel()
						available, _, err := reg.ToolInventory(ctx, cfg.Name)
						if err != nil || !slices.ContainsFunc(available, func(t toolapi.Tool) bool { return t.Definition().Name == def.Name }) {
							return nil, errors.New("tool no longer available")
						}
						return bound, nil
					}
					call.Write = proposal
				}
				return call, nil
			}})
		}
	}
	return
}

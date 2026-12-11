package chathttp

import (
	"context"
	"errors"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only raw composer input reaches this function. Split complete URL tokens:
// never accept a prefix of a URL carrying credentials, a query, or a fragment.
func pastedRepositoryLinks(text string) map[string]string {
	var out map[string]string
	for _, token := range strings.FieldsFunc(text, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune("<>\"'`()[]", r) }) {
		key := plugin.CanonicalChatLink(token)
		if key == "" {
			continue
		}
		if out == nil {
			out = map[string]string{}
		}
		out[key] = token
		if len(out) >= 16 {
			break
		}
	}
	return out
}

func (h *Handler) installProposal(ctx context.Context, ws *workspace.Workspace, ag *resolvedChatAgent, instance, sid, address string) (*writeProposal, error) {
	key := plugin.CanonicalChatLink(address)
	store, ok := h.sessionStore.(session.ChatPastedLinkStore)
	if !ok || key == "" {
		return nil, errors.New("paste the plain HTTPS repository link yourself in this workspace conversation")
	}
	source, err := store.ChatPastedLink(ctx, sid, ws.ID, ag.WorkspaceTools.executingAgent, key)
	if err != nil || plugin.CanonicalChatLink(source) != key {
		return nil, errors.New("paste that link yourself in this workspace conversation before asking to install it")
	}
	mgr := h.setup.plugins
	if mgr == nil {
		return nil, errors.New("the Plugins page installer is unavailable")
	}
	for _, entry := range reviewedintegration.All() {
		if plugin.CanonicalChatLink(entry.SourceRepository) == key {
			return nil, errors.New("use the Plugins page to install this plugin at its reviewed release")
		}
	}
	candidate, err := mgr.PrepareChatCandidate(ctx, source)
	if err != nil {
		return nil, err
	}
	report := candidate.Review
	if _, found := reviewedintegration.ForPlugin(report.Name); found {
		return nil, errors.Join(errors.New("use the Plugins page for a reviewed plugin"), candidate.Discard())
	}
	d := &session.SetupDisclosure{Action: "install", PreviewOnly: true, Name: report.Name, Version: report.Version, Workspace: ws.Name, Source: source, Installed: candidate.AlreadyInstalled, Commands: report.MCPCommands, Skills: report.Skills, Warnings: report.Warnings}
	for _, u := range report.Unsupported {
		d.Unsupported = append(d.Unsupported, u.Kind+": "+u.Detail)
	}
	return &writeProposal{call: session.WriteCardCall{Setup: d, Tool: "Install", Connection: d.Name, State: "Waiting"}, setup: &setupProposal{instance: instance, discard: candidate.Discard, apply: func(context.Context) (string, error) {
		return "", errors.New("this preview is not installable yet; use the Plugins page")
	}}}, nil
}

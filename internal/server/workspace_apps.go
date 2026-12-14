package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/web"
	"github.com/johnjallday/ori-agent/internal/workspaceapp"
)

func (b *ServerBuilder) initializeWorkspaceApps() {
	if b.workspaceFileStore == nil || b.vaultStore == nil || b.userProvider == nil {
		return
	}
	// Use the canonical file store, as the creator does: the session adapter
	// omits the reviewed BuildSummary and file version.
	h := workspaceapp.New(b.userProvider, b.workspaceFileStore, b.vaultStore, b.resetWork)
	// Only API text providers; never hand the design request to an agent CLI.
	h.Advisor = func() workspaceapp.Advisor {
		if b.configManager == nil || b.llmFactory == nil || !b.configManager.IsSystemModelConfigured() {
			return workspaceapp.Advisor{}
		}
		p, m := b.configManager.GetSystemModel()
		provider, err := b.llmFactory.GetProvider(p)
		if err != nil {
			return workspaceapp.Advisor{}
		}
		bounded, _ := provider.(llm.BoundedTextProvider)
		return workspaceapp.Advisor{Provider: bounded, Model: m}
	}
	h.Destination = func() string {
		if b.configManager == nil || b.llmFactory == nil || !b.configManager.IsSystemModelConfigured() {
			return ""
		}
		p, m := b.configManager.GetSystemModel()
		switch p {
		case "claude", "openai", "gemini", "ollama", "lmstudio":
			return p + " / " + m
		}
		return ""
	}
	h.Design = func(ctx context.Context, destination, goal string) (workspaceapp.Design, error) {
		var d workspaceapp.Design
		model, e := resolveWorkspaceBuildModel(b.st, b.configManager, b.llmFactory, "")
		if e != nil || destination != model.ProviderName+" / "+model.Model {
			return d, errors.New("model changed")
		}
		result, e := model.Provider.Chat(ctx, llm.ChatRequest{Model: model.Model, SystemPrompt: workspaceapp.DesignerPrompt, Messages: []llm.Message{{Role: llm.RoleUser, Content: goal}}, MaxTokens: 1000, Isolated: true})
		if e != nil {
			return d, e
		}
		dec := json.NewDecoder(strings.NewReader(llm.StripCodeFence(result.Content)))
		dec.DisallowUnknownFields()
		if dec.Decode(&d) != nil || dec.Decode(new(any)) != io.EOF {
			return d, errors.New("invalid proposal")
		}
		return d, nil
	}
	h.FollowUps = b.followUpService
	h.HQ = func(ctx context.Context, owner string) string {
		if b.personalHQService == nil {
			return ""
		}
		status, e := b.personalHQService.Status(ctx, owner)
		if e != nil || status == nil || !status.Valid || status.UserID != owner {
			return ""
		}
		return status.WorkspaceID
	}
	if b.taskScheduler != nil {
		b.taskScheduler.SetPrivateAppPoll(h.Poll)
	}
	b.server.workspaceApps = h
}

// A dedicated host document keeps private fields out of shared page scripts,
// capture helpers and the dashboard bridge. All executable assets ship with Ori.
func serveWorkspaceApp(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	page, e := web.Static.ReadFile("static/workspace-app.html")
	if e != nil {
		http.Error(w, "Private app unavailable", http.StatusServiceUnavailable)
		return
	}
	_, _ = w.Write(page)
}

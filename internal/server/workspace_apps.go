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
	if b.vaultHandler != nil {
		b.vaultHandler.Recovery = h.RecoveryCatalog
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

const workspaceRecordPath = "/api/workspace-surface"

func (s *Server) serveWorkspaceSurface(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	proof := s.workspaceApps.FrameProof(r)
	if proof == "" {
		http.Error(w, "Reopen the workspace.", http.StatusForbidden)
		return
	}
	page, err := web.Static.ReadFile("static/workspace-app.html")
	if err != nil {
		http.Error(w, "Unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// The proof contains only decimal time, a separator and a hexadecimal MAC.
	doc := strings.Replace(string(page), `<html lang="en">`, `<html lang="en" data-surface="`+proof+`">`, 1)
	doc = strings.Replace(doc, `/js/modules/workspace-app.js`, `/workspace-surface-assets/workspace-app.js`, 1)
	doc = strings.Replace(doc, `/css/workspace-app.css`, `/workspace-surface-assets/workspace-app.css`, 1)
	_, _ = io.WriteString(w, doc)
}

// The opaque frame can load these public static modules without credentials.
func serveWorkspaceSurfaceModule(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("module")
	var path, contentType string
	switch name {
	case "workspace-app.css":
		path, contentType = "static/css/workspace-app.css", "text/css; charset=utf-8"
	case "workspace-app.js", "workspace-app-browser.js", "workspace-app-connections.js", "workspace-app-private.js", "workspace-app-files.js", "workspace-app-operations.js", "workspace-app-changes.js", "workspace-app-queries.js", "workspace-app-setup.js", "workspace-app-evidence.js", "workspace-app-reports.js", "workspace-app-window.js":
		path, contentType = "static/js/modules/"+name, "text/javascript; charset=utf-8"
	default:
		http.NotFound(w, r)
		return
	}
	asset, err := web.Static.ReadFile(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	_, _ = w.Write(asset)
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

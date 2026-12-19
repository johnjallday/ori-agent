package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// Get validates the owner's designated HQ and its entry instance. Neither
// provider availability nor the chat evidence selector conveys this authority.
func (b *ServerBuilder) awayAssistant(ctx context.Context, owner string) awayreview.Assistant {
	current, err := b.userProvider.CurrentUserID(ctx)
	if err != nil || current != owner || !b.server.folderSearchReady() || b.personalAssistantService == nil {
		return awayreview.Assistant{}
	}
	a, err := b.personalAssistantService.Get(ctx, owner)
	if err != nil || a == nil || a.State != personalassistant.APIStateActive || !a.Availability.PersonalHQ.Available || !a.Availability.AgentInstance.Available {
		return awayreview.Assistant{}
	}
	return awayreview.Assistant{ID: a.AssistantID, HQ: a.HQWorkspaceID, Instance: a.HQAgentInstanceID, Name: a.DisplayName}
}

func (b *ServerBuilder) awayDesktop(ctx context.Context, owner string, scope awayreview.Scope) func(string) awayreview.Choices {
	read := b.workspaceHandler.AwayDesktop(ctx, owner, scope.Workspace, scope.Reference, scope.Root.Path)
	return func(path string) awayreview.Choices {
		choice := read(path)
		return awayreview.Choices{Desktop: choice.Title, Reason: choice.Reason, Pinned: choice.Pinned, CanGroup: choice.CanGroup}
	}
}

func (b *ServerBuilder) awayChoices(ctx context.Context, owner, key string, scope awayreview.Scope, path string) awayreview.Choices {
	var c awayreview.Choices
	switch key {
	case "documents":
		c.Convention = b.libraryPreference(ctx, owner, scope.Workspace, scope.Manager)
	case "downloads":
		c.Destination, c.Reason, c.Example, c.DownloadLearning = b.workspaceHandler.AwayDownload(scope.Workspace, scope.Reference, scope.Root.Path, path, scope.Root.AllowsFolder)
	case "desktop":
		c = b.awayDesktop(ctx, owner, scope)(path)
	}
	return c
}

func (s *Server) awayReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner, ok := s.chatFolderOwner(r)
	if !ok {
		http.Error(w, "Local owner required", http.StatusForbidden)
		return
	}
	if s.away == nil {
		http.Error(w, "Unavailable", http.StatusServiceUnavailable)
		return
	}
	var req awayreview.Request
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF {
		http.Error(w, "Invalid choice", http.StatusBadRequest)
		return
	}
	v, err := s.away.Do(r.Context(), owner, req)
	if errors.Is(err, awayreview.ErrChanged) {
		http.Error(w, "Review choices again", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "Unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

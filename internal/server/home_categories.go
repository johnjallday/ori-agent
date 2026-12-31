package server

import (
	"encoding/json"
	"io"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (s *Server) handleHomeCategories(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner, ok := s.chatFolderOwner(r)
	if !ok || !workspace.ExactLocalOrigin(r) || s.Storage.PersonalAssistant == nil {
		orihttp.Forbidden(w, "Open Categories locally in Ori.")
		return
	}
	var req struct {
		HQ     string   `json:"hq"`
		Action string   `json:"action"`
		Roots  []string `json:"roots"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.Action != "scan" {
		_ = orihttp.RespondBadRequest(w, "Choose locations in Categories.")
		return
	}
	binding, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(r.Context(), owner)
	if err != nil || binding.HQWorkspaceID != req.HQ {
		orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
		return
	}
	scope := owner + "\x00" + req.HQ + "\x00" + binding.AssistantID
	review, err := s.Handlers.Session.ScanCategories(r.Context(), scope, req.Roots)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, "Couldn’t scan these locations. Check your selection and retry.")
		return
	}
	orihttp.Success(w, review)
}

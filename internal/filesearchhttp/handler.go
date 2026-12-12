// Package filesearchhttp exposes local browser actions, not agent tools.
package filesearchhttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

const Prefix = "/api/file-search/"

type Handler struct {
	Service *filesearch.Service
	Users   userprofile.UserProvider
	// Accepted records first-open landing only, never on cancel or a failed grant.
	Accepted       func() error
	WorkspaceIDs   func(context.Context, string) (map[string]bool, error)
	WorkspaceReady func() bool // established profile only; independent of the starting-page preference
}

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	peer, _, e := net.SplitHostPort(r.RemoteAddr)
	site := r.Header.Get("Sec-Fetch-Site")
	if e != nil || !net.ParseIP(peer).IsLoopback() || (site != "" && site != "same-origin") || r.URL.RawQuery != "" {
		http.Error(w, "Local search only.", http.StatusForbidden)
		return
	}
	op := strings.TrimPrefix(r.URL.Path, Prefix)
	read := op == "sources"
	if (read && r.Method != "GET") || (!read && r.Method != "POST") {
		w.WriteHeader(405)
		return
	}
	owner, e := learningmissionshttp.LocalOwner(r, h.Users, !read)
	if e != nil || (read && r.Header.Get("X-Ori-Search") != "1") {
		http.Error(w, "Local search only.", http.StatusForbidden)
		return
	}
	if h.Service == nil {
		http.Error(w, "Folder search is unavailable.", http.StatusServiceUnavailable)
		return
	}
	// Files' place carries a term, a scope and a list of page counts, which the
	// page escapes into one JSON string: a full one is past the usual limit.
	limit := int64(2048)
	if op == "library" {
		limit = 24 << 10
	}
	if op == "files-place" {
		limit = 8192
	}
	decode := func(v any) bool {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
		d.DisallowUnknownFields()
		if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
			http.Error(w, "Invalid request.", http.StatusBadRequest)
			return false
		}
		return true
	}
	var out any
	switch op {
	case "library":
		if h.WorkspaceReady == nil || !h.WorkspaceReady() || r.Header.Get("X-Ori-Search") != "1" {
			http.Error(w, "Local library only.", http.StatusForbidden)
			return
		}
		var in filesearch.LibraryRequest
		if !decode(&in) {
			return
		}
		out, e = h.Service.Library(r.Context(), owner, in)
	case "desk-place":
		var in struct {
			Tab   string                `json:"tab"`
			Place *filesearch.DeskPlace `json:"place"`
		}
		if !decode(&in) {
			return
		}
		out, e = h.Service.DeskPlace(owner, in.Tab, in.Place)
	case "files-place":
		var in struct {
			Tab   string                 `json:"tab"`
			Place *filesearch.FilesPlace `json:"place"`
		}
		if !decode(&in) {
			return
		}
		out, e = h.Service.FilesPlace(owner, in.Tab, in.Place)
	case "map-place":
		var in struct {
			Tab   string               `json:"tab"`
			Place *filesearch.MapPlace `json:"place"`
		}
		if !decode(&in) {
			return
		}
		out, e = h.Service.MapPlace(owner, in.Tab, in.Place)
	case "sources":
		out, e = h.Service.Sources(r.Context(), owner)
	case "begin":
		var in struct {
			Kind string `json:"kind"`
		}
		if !decode(&in) {
			return
		}
		var id string
		id, e = h.Service.Begin(owner, in.Kind)
		out = map[string]string{"intent": id}
	case "review", "resume-review":
		if h.WorkspaceReady == nil || !h.WorkspaceReady() {
			http.Error(w, "Complete workspace setup first.", http.StatusConflict)
			return
		}
		var in struct {
			Intent string `json:"intent"`
		}
		if !decode(&in) {
			return
		}
		if op == "review" {
			out, e = h.Service.Review(r.Context(), owner, in.Intent)
		} else {
			out, e = h.Service.ResumeReview(r.Context(), owner, in.Intent)
		}
	case "review-source", "review-link", "connect":
		if h.WorkspaceReady == nil || !h.WorkspaceReady() {
			http.Error(w, "Complete workspace setup first.", http.StatusConflict)
			return
		}
		switch op {
		case "review-link":
			// Make searchable from a linked folder's row: the two ids only, never a path.
			var in struct {
				Workspace string `json:"workspace"`
				Link      string `json:"link"`
			}
			if !decode(&in) {
				return
			}
			out, e = h.Service.ReviewLink(r.Context(), owner, in.Workspace, in.Link)
		case "review-source":
			var in struct {
				ID string `json:"id"`
			}
			if !decode(&in) {
				return
			}
			out, e = h.Service.ReviewSource(r.Context(), owner, in.ID)
		default: // connect
			var in struct {
				Intent    string `json:"intent"`
				Workspace string `json:"workspace"`
				Link      string `json:"link"`
				Verify    bool   `json:"verify_current_link"`
			}
			if !decode(&in) {
				return
			}
			out, e = h.Service.Connect(r.Context(), owner, in.Intent, in.Workspace, in.Link, in.Verify)
		}
	case "select":
		if h.WorkspaceReady != nil && h.WorkspaceReady() {
			http.Error(w, "Review the workspace and filename search together. Reload Files to continue.", http.StatusConflict)
			return
		}
		var in struct {
			Intent string `json:"intent"`
		}
		if !decode(&in) {
			return
		}
		source, err := h.Service.Select(r.Context(), owner, in.Intent)
		out, e = source, err
		if err == nil && source != nil && h.Accepted != nil && h.Accepted() != nil {
			http.Error(w, "Folder added, but the starting page could not be saved. Reload to check.", http.StatusConflict)
			return
		}
	case "query":
		var in struct {
			filesearch.Filters
			Term      string          `json:"term"`
			Source    json.RawMessage `json:"source"`
			Workspace json.RawMessage `json:"workspace_id"`
			Cursor    string          `json:"cursor"`
			Limit     int             `json:"limit"`
		}
		if !decode(&in) {
			return
		}
		// Only omission means all grants. A malformed picker value must never widen a query.
		var source string
		if in.Source != nil && (json.Unmarshal(in.Source, &source) != nil || source == "") {
			http.Error(w, "Invalid source.", http.StatusBadRequest)
			return
		}
		q := filesearch.Request{Term: in.Term, Location: source, Cursor: in.Cursor, Limit: in.Limit, Filters: in.Filters}
		if in.Workspace == nil {
			out, e = h.Service.Search(r.Context(), owner, q)
			break
		}
		var root string
		// A linked row narrows to both a workspace and one source. An
		// unlink must fail closed rather than fall back to the personal grant.
		if json.Unmarshal(in.Workspace, &root) != nil || root == "" || len(root) > 256 {
			e = filesearch.ErrRequest
			break
		}
		if h.WorkspaceIDs == nil {
			e = filesearch.ErrUnavailable
			break
		}
		ids, err := h.WorkspaceIDs(r.Context(), root)
		if err != nil || !ids[root] {
			e = filesearch.ErrMissing
			break
		}
		q.Workspaces = ids
		out, e = h.Service.Search(r.Context(), owner, q)
	case "remove":
		var in struct {
			ID string `json:"id"`
		}
		if !decode(&in) {
			return
		}
		e = h.Service.Remove(r.Context(), owner, in.ID)
	case "agent-folders", "agent-review", "agent-share", "agent-decline":
		if h.WorkspaceReady == nil || !h.WorkspaceReady() {
			e = filesearch.ErrUnavailable
			break
		}
		switch op {
		case "agent-folders":
			var in filesearch.AgentTarget
			if !decode(&in) {
				return
			}
			out, e = h.Service.AgentFolders(r.Context(), owner, in)
		case "agent-review":
			var in filesearch.AgentRequest
			if !decode(&in) {
				return
			}
			out, e = h.Service.ReviewAgentSearch(r.Context(), owner, in)
		default:
			var in struct {
				Token string `json:"token"`
			}
			if !decode(&in) {
				return
			}
			if op == "agent-share" {
				out, e = h.Service.ShareAgentSearch(r.Context(), owner, in.Token)
			} else {
				h.Service.DeclineAgentSearch(owner, in.Token)
			}
		}
	case "history":
		var in struct {
			Source string `json:"source"`
			Term   string `json:"term"`
		}
		if !decode(&in) {
			return
		}
		out, e = h.Service.History(r.Context(), owner, in.Source, in.Term)
	case "open-workspace":
		var in struct {
			ID         string `json:"id"`
			Generation int    `json:"generation"`
			Workspace  string `json:"workspace"`
			Link       string `json:"link"`
		}
		if !decode(&in) {
			return
		}
		out, e = h.Service.OpenWorkspace(r.Context(), owner, in.ID, in.Generation, in.Workspace, in.Link)
	case "open", "reveal":
		var in struct {
			ID         string `json:"id"`
			Generation int    `json:"generation"`
			Workspace  string `json:"workspace"`
			Link       string `json:"link"`
		}
		if !decode(&in) {
			return
		}
		e = h.Service.ActLinked(r.Context(), owner, in.ID, in.Generation, op == "reveal", in.Workspace, in.Link)
	case "updates":
		var in struct {
			ID         string `json:"id"`
			Generation int    `json:"generation"`
			Enabled    *bool  `json:"enabled"`
		}
		if !decode(&in) {
			return
		}
		if in.Enabled == nil {
			e = filesearch.ErrRequest
			break
		}
		e = h.Service.SetUpdates(r.Context(), owner, in.ID, in.Generation, *in.Enabled)
	case "refresh":
		var in struct {
			ID         string `json:"id"`
			Generation int    `json:"generation"`
		}
		if !decode(&in) {
			return
		}
		e = h.Service.Refresh(r.Context(), owner, in.ID, in.Generation)
	default:
		w.WriteHeader(404)
		return
	}
	if e != nil {
		status := 409
		switch {
		case errors.Is(e, filesearch.ErrRequest):
			status = 400
		case errors.Is(e, filesearch.ErrUnavailable):
			status = 503
		}
		message := e.Error()
		http.Error(w, strings.ToUpper(message[:1])+message[1:]+".", status)
		return
	}
	_ = json.NewEncoder(w).Encode(out)
}

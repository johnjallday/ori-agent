package workspaceapp

import (
	"bytes"
	"encoding/json"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// Match the private surface's owner and browser boundary, including for
// multipart uploads. No workspace or user identity comes from the request.
func (h *Handler) RecoveryCatalog(r *http.Request) *vault.RecoveryCatalog {
	if !loopback(r) || r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("Origin") == "" {
		return nil
	}
	owner, err := learningmissionshttp.LocalOwner(r, h.Users, false)
	if err != nil {
		return nil
	}
	ids, err := h.Workspaces.List()
	if err != nil {
		return nil
	}
	c := &vault.RecoveryCatalog{Owner: owner, Workspaces: map[string]vault.RecoveryWorkspace{}, Sanitize: restoreData}
	for _, id := range ids {
		ws, err := h.Workspaces.Get(id)
		if err == nil && ws != nil && ws.OwnerUserID == owner && ws.ID == id && ws.Kind != "group" {
			c.Workspaces[id] = vault.RecoveryWorkspace{Created: ws.CreatedAt, Name: ws.Name, Slug: ws.FolderSlug}
		}
	}
	return c
}

// An export password protects transport; it does not authorize future jobs,
// pending HQ notices, browser sources, or access to a provider. Reject unknown
// fields rather than losing data from a newer schema in an older application.
func restoreData(raw json.RawMessage, draft bool) (json.RawMessage, error) {
	if !json.Valid(raw) || !bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) {
		return nil, vault.ErrImportBundleInvalid
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if draft {
		var v designDraft
		if err := d.Decode(&v); err != nil {
			return nil, err
		}
		return json.Marshal(v)
	}
	var s State
	if err := d.Decode(&s); err != nil {
		return nil, err
	}
	if s.Active != nil && s.Active.validate(nil) != nil {
		return nil, vault.ErrImportBundleInvalid
	}
	s.Routine, s.Sources, s.Wanted, s.Pending = nil, nil, nil, nil
	s.DecisionLinks = nil
	s.ToolMode = "off"
	return json.Marshal(s)
}

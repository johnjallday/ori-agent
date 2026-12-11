package workspace

import (
	"errors"
	"mime"
	"net/http"
	"slices"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// SetDeleteTool is the one local consent operation. Discover outside the
// store lock, then edit only this choice on the same revision of the binding.
func (h *HTTPHandler) SetDeleteTool(w http.ResponseWriter, r *http.Request) {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		orihttp.BadRequest(w, "application/json required")
		return
	}
	var req struct {
		Tool string `json:"tool"`
		On   *bool  `json:"on"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if req.Tool == "" || req.On == nil {
		orihttp.BadRequest(w, "tool and on are required")
		return
	}
	id, bid := r.PathValue("workspaceID"), r.PathValue("bindingID")
	ws, err := h.store.Get(id)
	if err != nil {
		orihttp.NotFound(w, "workspace unavailable")
		return
	}
	b, ok := ws.GetMCPBinding(bid)
	if !ok || !b.Enabled || b.DeleteToolMode != DeleteToolsOptIn || !b.ToolAllowed(req.Tool) || h.deleteCatalog == nil {
		orihttp.Conflict(w, "Connection changed; refresh the toolbox.")
		return
	}
	names, err := h.deleteCatalog.DeleteToolNames(r.Context(), ws, *b)
	if err != nil || !slices.Contains(names, req.Tool) {
		orihttp.Conflict(w, "This delete tool is not currently listed.")
		return
	}
	err = h.store.Update(id, func(current *Workspace) error { return current.setDeleteTool(*b, req.Tool, *req.On) })
	if err != nil {
		orihttp.Conflict(w, err.Error())
		return
	}
	orihttp.WriteJSON(w, map[string]bool{"success": true})
}
func (w *Workspace) setDeleteTool(expected MCPBinding, name string, on bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	for i := range w.MCPBindings {
		b := &w.MCPBindings[i]
		if b.ID != expected.ID {
			continue
		}
		if b.ServerName != expected.ServerName || !b.UpdatedAt.Equal(expected.UpdatedAt) || !b.CreatedAt.Equal(expected.CreatedAt) || !b.Enabled || b.DeleteToolMode != DeleteToolsOptIn {
			break
		}
		b.EnabledDeleteTools = slices.DeleteFunc(b.EnabledDeleteTools, func(s string) bool { return s == name })
		if on {
			b.EnabledDeleteTools = append(b.EnabledDeleteTools, name)
		}
		b.UpdatedAt = time.Now()
		w.UpdatedAt = b.UpdatedAt
		return nil
	}
	return errors.New("connection changed; refresh the toolbox")
}

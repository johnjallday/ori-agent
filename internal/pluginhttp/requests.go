package pluginhttp

import (
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/plugin"
)

// The request record (plugin dashboards PRD 37, 38): what a plugin's page
// asked Ori to fetch, shown on the plugin's details page.

// SetRequestLog installs the request record. Without it the record endpoint
// answers an empty list.
func (h *Handler) SetRequestLog(log *outsidefetch.RequestLog) {
	h.keysMu.Lock()
	h.requests = log
	h.keysMu.Unlock()
}

func (h *Handler) requestLog() *outsidefetch.RequestLog {
	h.keysMu.RLock()
	defer h.keysMu.RUnlock()
	return h.requests
}

// RequestsHandler answers GET /api/plugins/{name}/requests: the plugin's
// newest 200 outside requests, newest first. Each entry has the time, the
// workspace, the host, the path without its query, the result, the size and
// whether a key was attached, and nothing else.
func (h *Handler) RequestsHandler(w http.ResponseWriter, r *http.Request) {
	installed, found, err := h.installedPlugin(r.PathValue("name"))
	if err != nil {
		orihttp.InternalError(w, "The installed plugins could not be read.")
		return
	}
	if !found {
		orihttp.NotFound(w, "That plugin is not installed.")
		return
	}
	entries, err := h.requestLog().List(plugin.DashboardOwnerID(installed.Name))
	if err != nil {
		orihttp.InternalError(w, "Ori could not read this plugin's outside requests.")
		return
	}
	if entries == nil {
		entries = []outsidefetch.RecordEntry{}
	}
	orihttp.WriteJSON(w, map[string]any{"plugin": installed.Name, "requests": entries, "limit": outsidefetch.MaxRecorded})
}

// forgetRequests deletes an uninstalled plugin's record.
func (h *Handler) forgetRequests(name string) bool {
	log := h.requestLog()
	if log == nil {
		return false
	}
	if err := log.DeletePlugin(plugin.DashboardOwnerID(name)); err != nil {
		logger.Warn("A plugin's request record could not be deleted", logger.Fields{"plugin": name, "error_type": errorKind(err)})
		return false
	}
	return true
}

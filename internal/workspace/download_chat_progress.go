package workspace

import (
	"context"
	"encoding/json"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// Opt-in progress on the original POST: no polling endpoint, background job
// or stored document state. Before the first event normal HTTP statuses apply.
type inboxProgress struct {
	w                http.ResponseWriter
	cancel           context.CancelFunc
	enabled, started bool
}

func (p *inboxProgress) report(message string) {
	if !p.enabled {
		return
	}
	if !p.started {
		p.w.Header().Set("Content-Type", "application/x-ndjson")
		p.started = true
	}
	if err := json.NewEncoder(p.w).Encode(map[string]string{"progress": message}); err != nil {
		p.cancel()
		return
	}
	if f, ok := p.w.(http.Flusher); ok {
		f.Flush()
	}
}

// respond ends a chat turn or a card's request: in the stream once that has
// started, otherwise as ordinary JSON.
func (p *inboxProgress) respond(result any, files []inboxEvidence, err error) {
	if p.started {
		p.finish(result, files, err)
		return
	}
	if setup, ok := err.(*InboxModelSetup); ok {
		writeJSON(p.w, http.StatusServiceUnavailable, orihttp.APIError{Code: "inbox_model_required", Message: setup.Reason, Details: setup})
		return
	}
	if err != nil {
		writeMoveRefusal(p.w, err)
		return
	}
	writeJSON(p.w, http.StatusOK, result)
}

// Once the status line is committed, the last record carries the result or
// the original refusal status so the same draft/review recovery still applies.
func (p *inboxProgress) finish(result any, files []inboxEvidence, err error) {
	if err != nil {
		refusal, ok := err.(*moveRefusal)
		if !ok {
			refusal = refuse(http.StatusInternalServerError, "Chat unavailable.")
		}
		failure := map[string]any{"status": refusal.status, "message": refusal.message}
		if files != nil {
			failure["files"] = files // receipts only, after final version check
		}
		result = failure
	}
	if err := json.NewEncoder(p.w).Encode(result); err != nil {
		p.cancel()
	}
}

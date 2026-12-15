package workspace

import (
	"context"
	"encoding/json"
	"net/http"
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

// Once the status line is committed, the last record carries the result or
// the original refusal status so the same draft/review recovery still applies.
func (p *inboxProgress) finish(review *inboxChatReview, err error) {
	var result any = review
	if err != nil {
		refusal, ok := err.(*moveRefusal)
		if !ok {
			refusal = refuse(http.StatusInternalServerError, "Chat unavailable.")
		}
		failure := map[string]any{"status": refusal.status, "message": refusal.message}
		if review != nil {
			failure["files"] = review.Files // receipts only, after final version check
		}
		result = failure
	}
	if err := json.NewEncoder(p.w).Encode(result); err != nil {
		p.cancel()
	}
}

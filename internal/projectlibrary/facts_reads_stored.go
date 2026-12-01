package projectlibrary

import "time"

// The receipts of the read turn an earlier Ori had (assistant-reads-projects).
// Nothing writes or shows one any more: a fill request's receipt took their place.
// The key stays decode-only because the document is decoded strictly and a Home
// saved by that Ori still holds it.

const maxFactsReads = 8

var factsReadReasons = map[string]bool{
	"": true, "no_model": true, "assistant_missing": true, "no_assistant": true, "plugin_update": true, "plugin_failed": true,
	"time_limit": true, "restarted": true, "details_off": true, "no_call": true, "model_error": true,
}

// FactsReadRun is one of those receipts. Counts only, never a path.
type FactsReadRun struct {
	ID         string     `json:"id"`
	Boot       string     `json:"boot"`
	Trigger    string     `json:"trigger"`
	ScanIDs    []string   `json:"scan_ids,omitempty"`
	Status     string     `json:"status"`
	Reason     string     `json:"reason,omitempty"`
	AgentName  string     `json:"agent_name,omitempty"`
	Model      string     `json:"model,omitempty"`
	Targets    int        `json:"targets"`
	Read       int        `json:"read"`
	TooLarge   int        `json:"too_large"`
	Unreadable int        `json:"unreadable"`
	Changed    int        `json:"changed"`
	Left       int        `json:"left"`
	Tokens     int        `json:"tokens,omitempty"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

func factsReadsValid(runs []FactsReadRun) bool {
	if len(runs) > maxFactsReads {
		return false
	}
	seen := map[string]bool{}
	for _, run := range runs {
		if run.ID == "" || !validText(run.ID, 80) || seen[run.ID] || !validText(run.Boot, 80) || run.Boot == "" ||
			(run.Trigger != "learn" && run.Trigger != "scan") || len(run.ScanIDs) > 64 ||
			!validText(run.AgentName, 160) || !validText(run.Model, 160) || !factsReadReasons[run.Reason] ||
			run.Targets < 0 || run.Read < 0 || run.TooLarge < 0 || run.Unreadable < 0 || run.Changed < 0 || run.Left < 0 ||
			run.Tokens < 0 || run.StartedAt.IsZero() || (run.FinishedAt != nil && run.FinishedAt.Before(run.StartedAt)) {
			return false
		}
		for _, id := range run.ScanIDs {
			if id == "" || !validText(id, 160) {
				return false
			}
		}
		switch run.Status {
		case "started":
			if run.FinishedAt != nil || run.Reason != "" {
				return false
			}
		case "finished", "stopped":
			if run.FinishedAt == nil {
				return false
			}
		default:
			return false
		}
		seen[run.ID] = true
	}
	return true
}

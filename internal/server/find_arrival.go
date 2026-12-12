package server

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/namesearch"
	"github.com/johnjallday/ori-agent/internal/web"
)

// Find -> Files is a navigation, not a saved preference. Carry the private
// query in a bounded same-origin POST body; the rendered page consumes it once.
func findArrival(w http.ResponseWriter, r *http.Request, data *web.TemplateData, workspaceID string) bool {
	if r.Method != http.MethodPost {
		return true
	}
	scheme := "http://"
	if r.TLS != nil {
		scheme = "https://"
	}
	if r.Header.Get("Origin") != scheme+r.Host || (r.Header.Get("Sec-Fetch-Site") != "" && r.Header.Get("Sec-Fetch-Site") != "same-origin") {
		http.Error(w, "Same-origin navigation required.", http.StatusForbidden)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	if r.ParseForm() != nil || (workspaceID == "" && r.URL.RawQuery != "view=tree") || (workspaceID != "" && r.URL.RawQuery != "mode=files") || r.PostForm.Get("workspace") != workspaceID {
		http.Error(w, "Files destination unavailable.", http.StatusBadRequest)
		return false
	}
	term, key := r.PostForm.Get("term"), r.PostForm.Get("row")
	if strings.TrimSpace(term) == "" || !utf8.ValidString(term) || len(term) > namesearch.MaxTermBytes || utf8.RuneCountInString(term) > namesearch.MaxTermRunes || len(key) > 2048 {
		http.Error(w, "Invalid Files search.", http.StatusBadRequest)
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	data.Extra["FindArrivalTerm"] = term
	data.Extra["FindArrivalKey"] = key
	data.Extra["FindArrivalFilters"] = r.PostForm.Get("filters")
	return true
}

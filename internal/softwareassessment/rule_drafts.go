package softwareassessment

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/ruledraft"
)

// SplitRuleDrafts removes the optional machine-readable trailer before the
// result becomes a ticket, hire excerpt, Next task or later model context.
// A malformed trailer loses its suggestions, never the assessment itself.
func SplitRuleDrafts(reply string, sources []string) (string, []ruledraft.Draft) {
	lines := strings.Split(strings.ReplaceAll(reply, "\r\n", "\n"), "\n")
	for i, line := range lines {
		header, tail, ok := strings.Cut(strings.Trim(strings.TrimSpace(line), "#* "), ":")
		if !ok || !strings.EqualFold(strings.TrimSpace(header), "Suggested rules") {
			continue
		}
		report := strings.TrimSpace(strings.Join(lines[:i], "\n"))
		payload := strings.TrimSpace(tail + "\n" + strings.Join(lines[i+1:], "\n"))
		payload = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(payload, "```json"), "```"))
		var drafts []ruledraft.Draft
		if json.Unmarshal([]byte(payload), &drafts) != nil {
			return report, nil
		}
		var result []ruledraft.Draft
		for _, d := range drafts {
			if slices.Contains(sources, d.File) {
				result = append(result, d)
				if len(result) == ruledraft.Max {
					break
				}
			}
		}
		return report, result
	}
	return reply, nil
}

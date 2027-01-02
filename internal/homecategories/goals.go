package homecategories

import "strings"

// Production keeps the confirmed studio label distinct from broad Music.
func Production(category string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(category), " "), "Music Production")
}

// ReviewGoal restricts model input to preset outcomes. Drafts stay local.
func ReviewGoal(category, key string) string {
	switch key {
	case "surprise":
		return "Surprise me"
	case "find":
		return "Find related folders"
	case "track":
		if Production(category) {
			return "Track my recording projects"
		}
	case "revisit":
		if Production(category) {
			return "Find a song to revisit"
		}
	}
	return ""
}

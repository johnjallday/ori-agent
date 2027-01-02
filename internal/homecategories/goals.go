package homecategories

import "strings"

// Goals are a closed set. A typed draft is never a valid provider input.
func Production(category string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(category), " "), "Music Production")
}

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

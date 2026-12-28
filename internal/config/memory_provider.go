package config

import (
	"slices"
	"strings"
)

// MemoryProvider identifies a recipient, never a model family. Claude Code
// and Codex are separate recipients from the corresponding API providers.
func MemoryProvider(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "anthropic" {
		name = "claude"
	}
	if !slices.Contains(ValidProviders(), name) {
		return ""
	}
	return name
}

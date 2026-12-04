package projectlibrary

import (
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Home's approved rules in the Manager's bounded turns after a scan
// (docs/architecture/project-library.md, "Bounded Manager review turn"). Each
// turn reads them once, at its start, and every model call of the turn carries
// them whole, after the part's own instructions. They are guidance and grant
// nothing: each part's tools, the turn's caps and the host's fixed lines stay
// as they are. Their own tokens ride outside the turn's budget, so a turn that
// finished without them still finishes, and the budget bounds the rest exactly
// as it did.

// turnRules is the Home's approved rules as one turn sends them.
type turnRules struct {
	count   int
	section string
	// perCall is the section's estimated tokens: what one call carrying it adds.
	perCall int
}

// rulesForTurn reads the Home's approved rules for a turn that is starting,
// with the reader chat uses: a rule waiting for approval on this computer is
// never among them. When Memory cannot be read the turn runs without rules.
// No rule's text is logged.
func (r *ManagerRunner) rulesForTurn(homeID string) turnRules {
	if r.host.Rules == nil {
		return turnRules{}
	}
	rules, err := r.host.Rules(homeID)
	if err != nil {
		logger.Warn("Library Manager turn runs without the Home's rules: Memory could not be read",
			logger.Fields{"home_id": homeID, "error": err.Error()})
		return turnRules{}
	}
	section := workspace.RenderUnattendedRulesPromptSection(rules)
	if section == "" {
		return turnRules{}
	}
	return turnRules{count: len(rules), section: section, perCall: estimateRulesTokens(section)}
}

// system is a part's instructions followed by the rules, or exactly the part's
// own instructions when the Home has none.
func (t turnRules) system(instructions string) string {
	if t.section == "" {
		return instructions
	}
	return instructions + "\n\n" + t.section
}

// estimateRulesTokens is what the rules add to one call: 3.5 bytes a token for
// ASCII and 1.25 tokens for every other character. Calibrated against Claude's
// own count (2026-12-04, findings-home-manager-rules.md): twenty 300-character
// rules cost 1,860 tokens a call in English and 7,100 in Chinese, where this
// gives 1,843 and 7,588. The repository's bytes/4 (token_budget.go) ran 13 to
// 14% low, which would have let the rules eat the rest of the turn's headroom.
func estimateRulesTokens(text string) int {
	ascii, other := 0, 0
	for _, char := range text {
		if char < utf8.RuneSelf {
			ascii++
		} else {
			other++
		}
	}
	return (2*ascii+6)/7 + (5*other+3)/4
}

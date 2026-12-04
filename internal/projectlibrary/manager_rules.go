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

// estimateRulesTokens is what the rules add to one call: four bytes a token
// for ASCII, the repository's ratio (internal/workspace/token_budget.go), and
// a token for every other character, where bytes/4 would undercount.
func estimateRulesTokens(text string) int {
	ascii, other := 0, 0
	for _, char := range text {
		if char < utf8.RuneSelf {
			ascii++
		} else {
			other++
		}
	}
	return (ascii+3)/4 + other
}

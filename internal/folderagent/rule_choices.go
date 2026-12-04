package folderagent

import (
	"fmt"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const StepRules = "keep-rules"
const omitRule = "omit-rule:"

type RuleChoice struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

func (s *Service) readRuleChoices(rec *Record) {
	rec.RuleChoices = nil
	rec.RuleRevision = ""
	if rec.RuleSource == "" || rec.RootPolicy == folderlook.RootUnresolved || s.deps.Rules == nil {
		return
	}
	pending, err := s.deps.Rules.RuleProposals(rec.WorkspaceID)
	if err != nil {
		return
	}
	for _, p := range pending {
		if p.Kind == "add" && p.Source == workspace.ProposalFromLook && p.SourceID == rec.RuleSource {
			rec.RuleChoices = append(rec.RuleChoices, RuleChoice{ID: p.ID, Text: p.Text})
		}
	}
	if len(rec.RuleChoices) > 0 {
		view, err := s.deps.Rules.RuleView(rec.WorkspaceID)
		if err != nil {
			rec.RuleChoices = nil
			return
		}
		rec.RuleRevision = view.Revision
	}
}
func (r Record) ruleStep() folderlook.Step {
	title := fmt.Sprintf("Keep %d %s for working in %s", len(r.RuleChoices), plural(len(r.RuleChoices), "rule", "rules"), r.FolderName)
	return folderlook.Step{Handle: StepRules, Kind: StepRules, Name: "workspace rules", Title: title, Default: true}
}
func (p *Plan) bindRules(rec Record, selected []string) {
	p.RuleRevision = rec.RuleRevision
	for _, c := range rec.RuleChoices {
		omit := omitRule + c.ID
		if slices.Contains(selected, omit) {
			p.Selected = append(p.Selected, omit)
		} else {
			p.RuleIDs = append(p.RuleIDs, c.ID)
		}
	}
	if len(p.RuleIDs) > 0 {
		p.Lines = append(p.Lines, personalassistant.FolderPlanLine{Kind: StepRules, Name: fmt.Sprintf("Save %d %s in Memory", len(p.RuleIDs), plural(len(p.RuleIDs), "checked rule", "checked rules"))})
	}
}

// adviceOrRulesOnly says the plan changes nothing but Memory (rules, and a
// linked folder's "what it is" line; hire-starts-look PRD 38) and advice.
func adviceOrRulesOnly(p Plan) bool {
	if len(p.RuleIDs) == 0 && p.RememberText == "" {
		return filingAdviceOnly(p.Lines)
	}
	return !slices.ContainsFunc(p.Lines, func(l personalassistant.FolderPlanLine) bool {
		return l.Kind != StepRules && l.Kind != StepRemember && l.Kind != FolderPlanFilingAdvice && l.Kind != personalassistant.FolderPlanFolder
	})
}
func knownRuleOmission(id string, choices []RuleChoice) bool {
	value, ok := strings.CutPrefix(id, omitRule)
	return ok && slices.ContainsFunc(choices, func(c RuleChoice) bool { return c.ID == value })
}

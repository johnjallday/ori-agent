package workspacerun

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestMissionBridgeReviewOffersOnlyFromTheTurnThatWasAsked(t *testing.T) {
	for _, tc := range []struct {
		name, origin     string
		ordinal          int
		answer           string
		asked, completed bool
	}{
		{"due cadence", workspace.MissionOriginCadence, 2, `{"items":[],"rules_review":[{"kind":"add","text":"Keep bounces","reason":"Folder look found Bounces"}]}`, true, true},
		{"manual without cadence", workspace.MissionOriginManual, 3, `{"items":[],"rules_review":[]}`, true, true},
		{"old answer", workspace.MissionOriginManual, 3, `{"findings":[]}`, true, false},
		{"malformed optional field", workspace.MissionOriginManual, 3, `{"items":[],"rules_review":"bad"}`, true, false},
		{"baseline", workspace.MissionOriginCadence, 1, `{"items":[],"rules_review":[]}`, false, false},
		{"first goal", workspace.MissionOriginFirstGoal, 2, `{"items":[]}`, false, false},
		{"first look", workspace.MissionOriginHireFirstLook, 2, `{"items":[]}`, false, false},
		{"event", workspace.MissionOriginEvent, 2, `{"items":[]}`, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fs, err := workspace.NewFileStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			ws := makeMissionWorkspace(t, fs)
			mem := workspace.NewMemoryStore(fs).WithRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "rules.json")))
			b := bridgeAnswering(t, fs, tc.answer)
			called := 0
			b.beginRulesReview = func(id string) (*workspace.RuleReview, error) {
				called++
				if id != ws.ID {
					t.Fatal(id)
				}
				return mem.BeginRuleReview(ws, false, time.Now(), time.Now())
			}
			ctx := context.Background()
			id, err := b.TriggerMissionRunOpts(ctx, ws.ID, tc.ordinal, workspace.MissionRunOptions{Origin: tc.origin})
			if err != nil {
				t.Fatal(err)
			}
			run, err := b.store.GetRun(ctx, ws.ID, id)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(run.Prompt, "rules_review") != tc.asked || (called == 1) != tc.asked {
				t.Fatal("wrong review eligibility")
			}
			fresh, _ := fs.Get(ws.ID)
			rec := fresh.MissionRuns[0]
			p, err := mem.RuleProposals(ws.ID)
			if err != nil {
				t.Fatal(err)
			}
			if (rec.RuleReviewCount != nil) != tc.completed || rec.RuleReviewUnanswered != (tc.asked && !tc.completed) || !rec.Succeeded || len(fresh.Opportunities)+len(fresh.Tasks) != 0 {
				t.Fatal(rec)
			}
			if tc.completed && *rec.RuleReviewCount != len(p) {
				t.Fatal(rec, p)
			}
			if tc.name == "due cadence" && len(p) != 1 {
				t.Fatal(p)
			}
		})
	}
}

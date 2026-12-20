package projectstaffing

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestAdviceHireKeepsSharingOffEvenAcrossInterruptedCreate(t *testing.T) {
	_, service, roster := hiredFixture(t)
	calls := 0
	name := songTeam.Roles[0].Label
	run := func(create SharedCreate) error {
		return service.WithHome("home", func(tx *Tx) error {
			return tx.HireForAdvice(t.Context(), songTeam, name, true, create)
		})
	}
	if run(stoppingCreator(roster, &calls)) == nil {
		t.Fatal("interruption not reported")
	}
	for i := 0; i < 2; i++ {
		c, err := service.Consents().Read("home")
		if err != nil || c == nil || c.Active() || c.RevokedAt == nil {
			t.Fatalf("implicit sharing: %+v, %v", c, err)
		}
		if got, err := service.VerifiedHire("home", songTeam); got != name || err != nil {
			t.Fatalf("hire = %q, %v", got, err)
		}
		if err := run(creator(roster, &calls)); err != nil || calls != 1 {
			t.Fatalf("retry created %d, %v", calls, err)
		}
	}
	c, err := service.Consents().Grant("home", workspace.ProjectStaffingConsentGrant{
		Source: workspace.ProjectStaffingConsentHomeSwitch, PluginID: songTeam.PluginID, BlueprintID: songTeam.BlueprintID,
		TeamDigest: songTeam.Digest, RoleIDs: []string{songTeam.Roles[0].ID},
	})
	if err != nil || !c.Active() || c.Roles[0].AgentName != name || c.Roles[0].CreationID != roster[name].AssistantSetup.ID {
		t.Fatalf("switch lost hire: %+v %v", c, err)
	}
	if err := run(creator(roster, &calls)); err != nil || calls != 1 {
		t.Fatal("duplicated active hire")
	}
	c, _ = service.Consents().Read("home")
	if !c.Active() {
		t.Fatal("retry turned sharing off")
	}
}

func TestVerifiedHireRefusesReplacements(t *testing.T) {
	_, s, roster := hiredFixture(t)
	calls := 0
	if _, err := hire(t, s, true, creator(roster, &calls)); err != nil {
		t.Fatal(err)
	}
	name := songTeam.Roles[0].Label
	marker := *roster[name].AssistantSetup
	for _, mutate := range []func(*agent.Agent){
		func(a *agent.Agent) { a.AssistantSetup = nil },
		func(a *agent.Agent) { a.AssistantSetup.ID = "different" },
		func(a *agent.Agent) { a.AssistantSetup.RunID = "other-home" },
		func(a *agent.Agent) { a.AssistantSetup.ReviewDigest = "stale" },
		func(a *agent.Agent) { a.Status = types.AgentStatusDisabled },
	} {
		copy := marker
		roster[name] = &agent.Agent{AssistantSetup: &copy}
		mutate(roster[name])
		if _, err := s.VerifiedHire("home", songTeam); !errors.Is(err, ErrAssistantMissing) {
			t.Fatalf("accepted replacement: %v", err)
		}
	}
}

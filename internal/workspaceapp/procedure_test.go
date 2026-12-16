package workspaceapp

import (
	"strings"
	"testing"
	"time"
)

func statementState(t *testing.T) State {
	t.Helper()
	d, e := localDesign("Review credit card statements", nil)
	if e != nil || d.validate(nil) != nil || !d.Statements {
		t.Fatal(e, d)
	}
	return State{Active: &d}
}
func step(t *testing.T, s *State, i int, action, mode string) {
	t.Helper()
	if e := s.procedure(command{Action: action, Issuer: issuers[i], Mode: mode, Fields: columns}, time.Now()); e != nil {
		t.Fatal(action, e)
	}
}
func connect(t *testing.T, s *State, i int) {
	t.Helper()
	if i%2 == 0 {
		step(t, s, i, "observe", "")
		step(t, s, i, "steps", "")
	} else {
		step(t, s, i, "explore", "")
	}
	step(t, s, i, "test", "")
	step(t, s, i, "keep", "")
	if s.procedure(command{Action: "replay", Issuer: issuers[i]}, time.Now()) == nil {
		t.Fatal("saving granted replay")
	}
	step(t, s, i, "source", "ask")
}
func refresh(t *testing.T, s *State, i int) {
	t.Helper()
	step(t, s, i, "replay", "")
	step(t, s, i, "import", "")
}
func TestWorkspaceAppStatements(t *testing.T) {
	s := statementState(t)
	for i := range issuers {
		connect(t, &s, i)
		refresh(t, &s, i)
	}
	for i, want := range []int64{10000, 12000, 0, -1} {
		r := s.Records[i]
		got, ok := r.remaining()
		if ok != (want >= 0) || ok && got != want || r.Values["Reviewed"] != "false" {
			t.Fatal(i, got, ok)
		}
	}
	r := s.Records[0]
	if len(r.Evidence.Charges) != 3 || !strings.Contains(strings.Join(s.insights(r), " "), "Possible duplicate") {
		t.Fatal("pending reconciliation")
	}
	if e := s.correct(command{Action: "merchant", ID: r.ID, Mode: "remember", Values: map[string]string{"ref": "a1", "merchant": "Stream"}}); e != nil {
		t.Fatal(e)
	}
	for range 2 {
		refresh(t, &s, 0)
	}
	if len(s.Records) != 4 || s.merchant(s.Records[0], r.Evidence.Charges[0]) != "Stream" {
		t.Fatal("refresh lost identity")
	}
	step(t, &s, 0, "portal", "prior")
	refresh(t, &s, 0)
	for _, i := range []int{0, 4} {
		if e := s.correct(command{Action: "reviewed", ID: s.Records[i].ID}); e != nil {
			t.Fatal(e)
		}
	}
	if !strings.Contains(strings.Join(s.insights(s.Records[0]), " "), "Price increase") {
		t.Fatal("missing comparison")
	}
	if e := s.correct(command{Action: "due", ID: r.ID, Values: map[string]string{"Due date": "2030-06-24"}}); e != nil || s.Records[0].Values["Reviewed"] != "false" {
		t.Fatal(e)
	}
	step(t, &s, 0, "portal", "next")
	refresh(t, &s, 0)
	if len(s.Records) != 6 {
		t.Fatal("lost period")
	}
	s.Records[0].Evidence.Payments[0].Status = "reversed"
	if got, _ := s.Records[0].remaining(); got != 12000 {
		t.Fatal(got)
	}
}
func TestSupervisedReadCannotBeScheduledForgedOrResumedAfterLock(t *testing.T) {
	h, c := fixture(t)
	s := statementState(t)
	connect(t, &s, 0)
	if s.procedure(command{Action: "source", Issuer: issuers[0], Mode: "automatic"}, time.Now()) == nil {
		t.Fatal("unattended replay enabled")
	}
	if _, err := h.store(t.Context(), "local", c, &s, false); err != nil {
		t.Fatal(err)
	}
	c.Action = "open"
	view := call(t, h, c, 200)
	c.Scope, c.Revision, c.Issuer, c.Action = view.Scope, view.Revision, issuers[0], "replay"
	read := call(t, h, c, 200)
	c.Preview = read.Sources[c.Issuer.Account].Preview
	if c.Preview == nil || read.Review == "" {
		t.Fatal("no preview")
	}
	c.Action = "open"
	if call(t, h, c, 200).Sources[c.Issuer.Account].Preview != nil {
		t.Fatal("preview persisted")
	}
	c.Action, c.Review, c.Revision = "import", read.Review, read.Revision
	c.Preview.Proof.Payments[0].Cents++
	call(t, h, c, 422)
	c.Preview.Proof.Payments[0].Cents--
	if err := h.Vault.Lock(t.Context(), c.Vault); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, 423)
	if err := h.Vault.Unlock(t.Context(), c.Vault, "fixture-only-password"); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, 409)
	c.Scope = call(t, h, command{Action: "open", Workspace: c.Workspace, Vault: c.Vault}, 200).Scope
	call(t, h, c, 422)
	c.Action = "revoke"
	c.Revision = call(t, h, c, 200).Revision
	c.Action = "replay"
	call(t, h, c, 422)
}

func TestPortalDestinationAmbiguityAndNarrowRead(t *testing.T) {
	for _, mode := range []string{"redirect", "ambiguous"} {
		s := statementState(t)
		connect(t, &s, 0)
		p := s.Sources[issuers[0].Account]
		p.Select = columns[:5]
		step(t, &s, 0, "replay", "")
		if len(p.Preview.Proof.Payments)+len(p.Preview.Proof.Charges) != 0 {
			t.Fatal("unselected fields returned")
		}
		step(t, &s, 0, "portal", mode)
		step(t, &s, 0, "replay", "")
		if p.Stop == "" || p.Preview != nil || p.Mode != "off" {
			t.Fatal("unsafe read", mode)
		}
	}
}

func TestWorkspaceAppProcedureStops(t *testing.T) {
	s := statementState(t)
	if s.procedure(command{Issuer: Issuer{"remote.invalid", "Pine Green"}, Action: "explore"}, time.Now()) == nil {
		t.Fatal("unapproved origin")
	}
	connect(t, &s, 0)
	p := s.Sources[issuers[0].Account]
	area, e := readArea(p.document())
	if e != nil || len(area) != 7 {
		t.Fatal("expected statement area")
	}
	for _, v := range area {
		if strings.Contains(v, "transfer") || strings.Contains(v, "elsewhere") {
			t.Fatal("page instructions crossed the boundary")
		}
	}
	if _, e := readArea(strings.Replace(p.document(), "</main>", `<output aria-label="Account">duplicate</output></main>`, 1)); e == nil {
		t.Fatal("ambiguous field accepted")
	}
	if _, e := readArea(p.document() + `<input type="password">`); e == nil {
		t.Fatal("login page")
	}
	for _, mode := range []string{"expired", "changed"} {
		step(t, &s, 0, "portal", mode)
		step(t, &s, 0, "replay", "")
		if p.Stop == "" || p.Preview != nil || p.LastGood == nil {
			t.Fatal(p)
		}
	}
	if p.Mode != "off" {
		t.Fatal("layout change retained grant")
	}
}

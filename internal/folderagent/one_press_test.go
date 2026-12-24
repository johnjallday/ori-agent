package folderagent

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// The team report's one press on a Base: the plan can be read before the Yes,
// which is written only together with the set-up it was asked for.
func TestOnePressAnswersAndSetsUpInOneWrite(t *testing.T) {
	h := newHarness(t, demo(t))
	h.svc.deps.HomeFirst = true
	id := h.start(t, "").WorkspaceID
	key := RecordKey{WorkspaceID: id}
	before, err := h.svc.RecordAt("u1", key)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := h.svc.HomeSource("u1", key); !errors.Is(err, ErrWrongState) {
		t.Fatalf("the card's own set-up before the answer = %v", err)
	}
	if !h.svc.HomeFirstWithYes("u1", key) {
		t.Fatal("not a Base of its own")
	}
	if rec, _, _, err := h.svc.HomeSourceWithYes("u1", key); err != nil || rec.Revision != before.Revision {
		t.Fatalf("read as if Yes: %+v %v", rec, err)
	}
	if v := h.view(t, id); v.Premise.State != PremiseAsked {
		t.Fatal("reading the plan answered the question")
	}
	applied := 0
	run := func(revision int, yes bool, fail error) error {
		return h.svc.FinishHomeChoice("u1", key, revision, yes, func() (*WorkspaceRef, error) {
			applied++
			return &WorkspaceRef{ID: id, Name: "Base"}, fail
		})
	}
	if err := run(before.Revision, false, nil); !errors.Is(err, ErrPremiseOwed) || applied != 0 {
		t.Fatalf("set up without the answer = %v, applied %d", err, applied)
	}
	if err := run(before.Revision-1, true, nil); !errors.Is(err, personalassistant.ErrFolderPlanChanged) || applied != 0 {
		t.Fatalf("a changed report = %v, applied %d", err, applied)
	}
	if err := run(before.Revision, true, errors.New("no")); err == nil || h.view(t, id).Premise.State != PremiseAsked {
		t.Fatal("a set-up that failed answered the question")
	}
	if err := run(before.Revision, true, nil); err != nil {
		t.Fatal(err)
	}
	after, err := h.svc.RecordAt("u1", key)
	if err != nil || after.Premise == nil || after.Premise.Answer != PremiseConfirmed || after.State != StateSetUp {
		t.Fatalf("after: %+v %v", after, err)
	}
	// The Base has released the folder: what is left is a receipt, not a report
	// that can run anything.
	if _, err := h.svc.deps.Store.Update(id, func(r *Record) error {
		r.AssignedLink, r.Sections = "released", &folderlook.Sections{Goal: "Finish the album."}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.svc.RecordAt("u1", key); !errors.Is(err, ErrWrongState) {
		t.Fatalf("a released report is still authority: %v", err)
	}
	if v := h.view(t, id); v.State != StateSetUp || v.Premise == nil || v.Premise.State != PremiseConfirmed || len(v.Actions) != 0 || v.Plan != nil || v.Look != nil || v.GoalOffer != nil || v.SongsOffer != nil {
		t.Fatalf("receipt: %+v", v)
	}
}

func TestOnePressIsRefusedOnceTheOwnerSaidSomethingElse(t *testing.T) {
	h := newHarness(t, demo(t))
	h.svc.deps.HomeFirst = true
	id := h.start(t, "").WorkspaceID
	digest := h.view(t, id).Plan.Digest
	if _, err := h.svc.AnswerPremise(t.Context(), "u1", id, PremiseSomethingElse); err != nil {
		t.Fatal(err)
	}
	key := RecordKey{WorkspaceID: id}
	if _, _, _, err := h.svc.HomeSourceWithYes("u1", key); err == nil || h.svc.HomeFirstWithYes("u1", key) {
		t.Fatal("offered after something else")
	}
	if _, err := h.svc.SetUpAt(t.Context(), "u1", key, SetUpRequest{PlanDigest: digest, Yes: true}); err == nil || len(h.setups.runs) != 0 {
		t.Fatalf("ran after something else: %v", err)
	}
}

// A Base of another kind, a group and app tools go through Set it up.
func TestOnePressRunsSetItUpWithItsYes(t *testing.T) {
	h := newHarness(t, demo(t))
	id := h.start(t, "").WorkspaceID
	digest := h.view(t, id).Plan.Digest
	if _, err := h.svc.SetUp(t.Context(), "u1", id, SetUpRequest{PlanDigest: "another", Yes: true}); err == nil {
		t.Fatal("ran a plan nobody listed")
	}
	if h.view(t, id).Premise.State != PremiseAsked || len(h.setups.runs) != 0 {
		t.Fatal("a refused press answered the question or ran")
	}
	if _, err := h.svc.SetUp(t.Context(), "u1", id, SetUpRequest{PlanDigest: digest, Yes: true}); err != nil {
		t.Fatal(err)
	}
	h.svc.Wait()
	rec, err := h.svc.RecordAt("u1", RecordKey{WorkspaceID: id})
	if err != nil || rec.Premise == nil || rec.Premise.Answer != PremiseConfirmed || len(h.setups.runs) != 1 {
		t.Fatalf("after: %+v %v, %d runs", rec, err, len(h.setups.runs))
	}
}

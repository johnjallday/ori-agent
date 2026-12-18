package personalassistant

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// markNotInbox gives a fixture folder a marker of a kind Ori knows but has no
// blueprint for (an Obsidian vault), so it is reviewed as a generic workspace
// rather than as an inbox folder's hire.
func markNotInbox(t *testing.T, f *folderDigestFixture, folder string) {
	t.Helper()
	writeFolderFiles(t, filepath.Join(f.home, folder), ".obsidian/app.json")
}

// inboxServiceFixture is the Desktop chip (two loose files: an inbox folder)
// with conversation reviews wired, a one-card host that plans an inbox setup,
// and a first-look starter that must never be called.
func inboxServiceFixture(t *testing.T) (*folderDigestFixture, *FolderObservationService, foldercontext.Target, *fakeFolderSetup, *fakeFirstLook) {
	t.Helper()
	f, service, source := observationFixture(t)
	look := &fakeFirstLook{}
	f.service.deps.FirstLook = look
	f.service.deps.Creator = &fakeFolderCreator{}
	service.ConfigureConversationReviews(func(context.Context, FolderOffer) error { return nil }, func(foldercontext.Target) (func(), bool) { return func() {}, true })
	setup := &fakeFolderSetup{
		lines: []FolderPlanLine{
			{Kind: FolderPlanAgents, Name: "Hire Folder Manager"},
			{Kind: FolderPlanWorkspace, Name: "A Folder Manager workspace named Desktop"},
			{Kind: FolderPlanFolder, Name: "Linked where it is"},
			{Kind: FolderPlanTask, Name: "No first ticket"},
		},
		hire:         &FolderHire{Mode: FolderHireCreate, AgentName: "Folder Manager", RoleLabel: "specialist"},
		briefDefault: "Help me understand this folder.",
	}
	f.service.deps.Setup = setup
	return f, service, source, setup, look
}

func TestFolderInbox_TheAttachOffersAFolderManager(t *testing.T) {
	_, service, source, setup, _ := inboxServiceFixture(t)
	ctx := context.Background()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	if got := service.HireCandidate(ctx, source, observed.ID); got != (FolderHireCandidate{CandidateID: folderRootCandidateID}) {
		t.Fatalf("hire candidate = %+v", got)
	}
	options := service.ReviewOptions(ctx, source, observed.ID)
	if len(options) != 1 || options[0].WorkspaceType != "Folder workspace" || options[0].Presentation == nil || options[0].Presentation.State == "unavailable" {
		t.Fatalf("options = %+v", options)
	}
	planned := setup.planned[len(setup.planned)-1].Offer
	if !IsInboxOffer(planned) || planned.Subject.Shape != string(folderdigest.ShapeInbox) || !planned.Subject.IsRoot {
		t.Fatalf("the host planned %+v", planned.Subject)
	}
}

func TestFolderInbox_AFolderTheUserSaidNeverToAskAboutStaysUnrecognized(t *testing.T) {
	f, service, source, _, _ := inboxServiceFixture(t)
	ctx := context.Background()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.Mutate(ctx, "local", func(d *FolderDigestDocument) error {
		d.Tombstones = append(d.Tombstones, FolderTombstone{Key: FolderKey(filepath.Join(f.home, "Desktop")), Name: "Desktop", CreatedAt: f.now})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := service.Recognize(ctx, source, observed.ID); err != nil || got.Verdict != BuildFolderUnrecognized {
		t.Fatalf("tombstoned recognition = %+v %v", got, err)
	}
	if got := service.HireCandidate(ctx, source, observed.ID); got != (FolderHireCandidate{}) {
		t.Fatalf("tombstoned hire candidate = %+v", got)
	}
}

func TestFolderInbox_IsSetUpOnlyThroughItsReviewedPlan(t *testing.T) {
	f, service, source, _, _ := inboxServiceFixture(t)
	ctx := context.Background()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	view, err := service.Review(ctx, source, "conversation", observed.ID, folderRootCandidateID)
	if err != nil {
		t.Fatal(err)
	}
	if view.CreateAvailable || view.ReviewDigest != "" || view.Remember || view.Subject.Shape != string(folderdigest.ShapeInbox) {
		t.Fatalf("an inbox review offers a plain create: %+v", view)
	}
	if view.Recognition == nil || view.Recognition.Label != "inbox folder" {
		t.Fatalf("recognition = %+v", view.Recognition)
	}
	service.BindSaved(source, observed.ID, "conversation")
	if _, err := f.service.Decide(ctx, "local", view.ID, FolderDecisionInput{Decision: FolderDecisionYes, RequestID: "bare-yes"}); !errors.Is(err, ErrFolderReviewRequired) {
		t.Fatalf("a bare yes was not refused: %v", err)
	}
}

func TestFolderInbox_ABuildKeepsItsOwnManagerReview(t *testing.T) {
	_, service, source, _, _ := inboxServiceFixture(t)
	ctx := context.Background()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	// Recognition suggests no installation or blueprint.
	if got, err := service.Recognize(ctx, source, observed.ID); err != nil || got.BlueprintID != "" || got.Shape != "inbox" {
		t.Fatalf("recognition = %+v %v", got, err)
	}
	// ... but a build's review of the root is never the hire card's setup.
	held, _, err := service.resolve(ctx, source, observed.ID)
	if err != nil {
		t.Fatal(err)
	}
	offer, err := service.prepareReviewOffer(ctx, held, BuildReviewTarget(source, "build-1"), folderRootCandidateID)
	if err != nil {
		t.Fatal(err)
	}
	if IsInboxOffer(offer) {
		t.Fatal("a build's review became an inbox hire")
	}
}

func TestFolderInbox_OneClickCannotResumeAnInboxHire(t *testing.T) {
	f, service, source, setup, look := inboxServiceFixture(t)
	ctx := context.Background()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	view, err := service.Review(ctx, source, "conversation", observed.ID, folderRootCandidateID)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := f.store.Read(ctx, "local")
	if err != nil {
		t.Fatal(err)
	}
	stored := doc.Offer(view.ID)
	setup.intent = FolderSetupIntent{Placement: "standalone", Recipe: folderdigest.BuiltinInboxFolder, RecipeVersion: 1, Inbox: &FolderInboxIntent{
		WorkspaceName: "Desktop", SubjectKey: stored.Subject.Key, SubjectIdentity: stored.ConversationReview.CandidateIdentity,
		BlueprintID: "blank", HireOnly: true, BlueprintVersion: 5, BlueprintDigest: "blueprint-1", PlanRevision: "plan-1",
		Agent: FolderInboxAgent{RoleID: "manager", Name: "Folder Manager", Action: FolderSoftwareCreate, ConfigDigest: "config-1"},
	}}
	service.BindSaved(source, observed.ID, "conversation")
	target := source
	target.ConversationID, target.DraftID = "conversation", ""
	read, err := service.ReadReview(ctx, target, view.ID)
	if err != nil || read.Plan == nil {
		t.Fatalf("review plan = %+v %v", read, err)
	}
	if _, err := f.service.StartSetup(ctx, "local", view.ID, FolderSetupInput{RequestID: "hire-1", PlanDigest: read.Plan.Digest}); !errors.Is(err, ErrFolderReviewRequired) {
		t.Fatalf("one-click setup = %v", err)
	}
	before, err := f.store.Mutate(ctx, "local", func(d *FolderDigestDocument) error {
		item := d.Offer(view.ID)
		item.Status, item.Choice = FolderOfferAwaitingOutcome, FolderChoiceProject
		item.Setup = &FolderSetupRun{Status: FolderSetupStopped, StopReason: FolderStopFailed, Intent: setup.intent, PlanDigest: read.Plan.Digest}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.StartSetup(ctx, "local", view.ID, FolderSetupInput{RequestID: "resume", PlanDigest: read.Plan.Digest}); !errors.Is(err, ErrFolderReviewRequired) {
		t.Fatalf("resumed saved setup: %v", err)
	}
	if _, err := f.service.Resolve(ctx, "local", view.ID, FolderResolveInput{RequestID: "link", WorkspaceID: "other"}); !errors.Is(err, ErrFolderWorkspaceRefused) {
		t.Fatalf("attached from stale offer: %v", err)
	}
	after, err := f.store.Read(ctx, "local")
	if err != nil || before.Version != after.Version {
		t.Fatalf("retry changed digest: %v", err)
	}
	if look.callCount() != 0 || len(setup.ran) != 0 {
		t.Fatal("one-click request reached a retired setup effect")
	}
}

func TestFolderInbox_HistoricalBatchDoesNotBreakDigest(t *testing.T) {
	f, service, source, _, _ := inboxServiceFixture(t)
	ctx := t.Context()
	observed, err := service.Observe(ctx, source, "chip", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	view, err := service.Review(ctx, source, "conversation", observed.ID, folderRootCandidateID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.store.Mutate(ctx, "local", func(d *FolderDigestDocument) error {
		item := d.Offer(view.ID)
		item.Status = FolderOfferResolved
		item.Outcome = &FolderOutcome{Kind: FolderChoiceProject, WorkspaceID: "old", FirstLook: &FolderFirstLookRecord{Batch: []byte(`{"outcome":"ready","batch_id":"old","eligible":1,"needs_review":1,"ineligible":0}`)}}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	doc, err := f.store.Read(ctx, "local")
	if err != nil {
		t.Fatal(err)
	}
	item := doc.Offer(view.ID)
	if len(item.Outcome.FirstLook.Batch) == 0 || f.service.describeOffer(ctx, *item, false).Outcome.FirstLook != nil {
		t.Fatal("batch lost or offered as a new look")
	}
}

func TestFolderInbox_DefaultBriefIsTheBlueprintGoalWithAFallback(t *testing.T) {
	goal := "Help me understand this folder."
	if got := FolderDefaultBrief(folderdigest.ShapeInbox, goal); got != goal {
		t.Fatalf("brief = %q", got)
	}
	if got := FolderDefaultBrief(folderdigest.ShapeInbox, ""); got != "Help me keep track of this folder. Ask before accessing or changing any files." {
		t.Fatalf("fallback = %q", got)
	}
	for _, row := range folderdigest.AllCapabilities() {
		if row.Shape != "" && FolderDefaultBrief(row.Shape, "") == "" {
			t.Errorf("shape %q has no default brief", row.Shape)
		}
	}
}

func TestFolderInbox_IntentIsBoundedAndPathFree(t *testing.T) {
	valid := FolderInboxIntent{
		WorkspaceName: "Downloads", SubjectKey: FolderKey("/Users/me/Downloads"), SubjectIdentity: "dev:1/ino:2",
		BlueprintID: "blank", HireOnly: true, BlueprintVersion: 5, BlueprintDigest: "d", PlanRevision: "p",
		Agent: FolderInboxAgent{RoleID: "manager", Name: "Folder Manager", Action: FolderSoftwareCreate, ConfigDigest: "c"},
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid intent refused: %v", err)
	}
	for name, change := range map[string]func(i *FolderInboxIntent){
		"another blueprint":  func(i *FolderInboxIntent) { i.BlueprintID = "code-project" },
		"an unknown action":  func(i *FolderInboxIntent) { i.Agent.Action = "keep" },
		"a path as a name":   func(i *FolderInboxIntent) { i.WorkspaceName = "Users/me" },
		"a path as identity": func(i *FolderInboxIntent) { i.SubjectIdentity = "/Users/me" },
		"no agent":           func(i *FolderInboxIntent) { i.Agent.Name = "" },
	} {
		intent := valid
		change(&intent)
		if intent.Validate() == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestFolderSetupVisual_NotNeededModelAndBuiltinAreBounded(t *testing.T) {
	cloned := CloneFolderSetupVisual(&FolderSetupVisual{
		RequirementsChecked: true, Builtin: "Folder Manager",
		Model: &FolderSetupModel{State: FolderSetupModelNotNeeded, Provider: "openai", Name: "gpt-5", Settings: "system"},
	})
	if cloned == nil || cloned.Builtin != "Folder Manager" || *cloned.Model != (FolderSetupModel{State: FolderSetupModelNotNeeded}) {
		t.Fatalf("clone = %+v model %+v", cloned, cloned.Model)
	}
	// A built-in is never claimed beside a plugin to download, nor unchecked.
	for name, visual := range map[string]*FolderSetupVisual{
		"with a plugin": {RequirementsChecked: true, Builtin: "Folder Manager", Plugins: []FolderSetupPlugin{{Kind: FolderPlanIntegration, Name: "REAPER", Operation: FolderInstallInstall}}},
		"unchecked":     {Builtin: "Folder Manager", Placement: "standalone"},
		"a path":        {RequirementsChecked: true, Builtin: "/Applications/Folder Manager"},
	} {
		if got := CloneFolderSetupVisual(visual); got != nil && got.Builtin != "" {
			t.Errorf("%s: builtin kept: %+v", name, got)
		}
	}
	// Existing model states are unchanged.
	if got := CloneFolderSetupVisual(&FolderSetupVisual{Model: &FolderSetupModel{State: "bogus"}}); got.Model.State != "not_checked" {
		t.Fatalf("unknown state = %q", got.Model.State)
	}
}

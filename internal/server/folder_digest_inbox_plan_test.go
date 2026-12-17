package server

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestInboxPlan_LinesInTheCardsOrderWithNoModelAndNoDownload(t *testing.T) {
	f := newInboxFixture(t, "create")
	plan := f.plan(t)
	var lines []string
	for _, line := range plan.Lines {
		lines = append(lines, line.Kind+": "+line.Name)
		if strings.Contains(line.Name+line.Detail, f.path) {
			t.Fatalf("a plan line names a path: %+v", line)
		}
	}
	want := []string{
		"agents: Hire Downloads Manager",
		"workspace: A workspace named Downloads",
		"folder: Linked where it is",
		"task: No first ticket",
	}
	if strings.Join(lines, "\n") != strings.Join(want, "\n") {
		t.Fatalf("lines =\n%s", strings.Join(lines, "\n"))
	}
	if got := plan.Lines[2].Detail; !plan.Intent.Inbox.HireOnly || plan.Monitoring != nil || got != "The workspace links to this folder. Hiring does not grant Filing access." {
		t.Errorf("folder disclosure = %q", got)
	}
	intent := plan.Intent
	if intent.Recipe != folderdigest.BuiltinInboxFolder || intent.RecipeVersion != 1 || intent.Placement != "standalone" ||
		intent.Inbox == nil || intent.Model != nil || intent.Software != nil || intent.Integration != "" || intent.Provider != "" {
		t.Fatalf("intent = %+v", intent)
	}
	if intent.Inbox.WorkspaceName != "Downloads" || intent.Inbox.SubjectIdentity != f.identity || intent.Inbox.Agent.Action != "create" {
		t.Fatalf("inbox intent = %+v", intent.Inbox)
	}
	visual := plan.Visual
	if visual == nil || !visual.RequirementsChecked || len(visual.Plugins) != 0 || visual.Builtin != "" ||
		visual.Model == nil || visual.Model.State != personalassistant.FolderSetupModelNotNeeded || visual.Placement != "standalone" ||
		visual.Entity == nil || visual.Entity.Name != "Downloads" || visual.Entity.Operation != "create" {
		t.Fatalf("visual = %+v model=%+v", visual, visual.Model)
	}
	if plan.Hire == nil || plan.Hire.Mode != personalassistant.FolderHireCreate || plan.Hire.AgentName != "Downloads Manager" ||
		plan.Hire.RoleLabel != "workspace manager" || plan.Hire.Model != "gpt-5" {
		t.Fatalf("hire = %+v", plan.Hire)
	}
	if !strings.HasPrefix(plan.BriefDefault, "Help me keep track") {
		t.Fatalf("brief default = %q", plan.BriefDefault)
	}
	if again := f.plan(t); again.Digest != plan.Digest || len(plan.Digest) != 64 {
		t.Fatalf("digest not stable: %q vs %q", plan.Digest, again.Digest)
	}
	// A role with no model of its own is saved with none, and the card says
	// "No model yet" rather than naming a model nobody chose.
	f.team.plan.Roles[0].Model, f.team.plan.Roles[0].ModelConfigured = "", false
	if got := f.plan(t).Hire.Model; got != "" {
		t.Fatalf("default model = %q, want none", got)
	}
}

func TestInboxPlan_ASavedManagerIsAssignedNeverMadeTwice(t *testing.T) {
	f := newInboxFixture(t, "reuse")
	plan := f.plan(t)
	if plan.Lines[0].Name != "Assign Downloads Manager" || plan.Hire.Mode != personalassistant.FolderHireBind || plan.Hire.Model != "gpt-5-mini" {
		t.Fatalf("line %q, hire %+v", plan.Lines[0].Name, plan.Hire)
	}
	if plan.Intent.Inbox.Agent.Action != "reuse" {
		t.Fatalf("agent action = %q", plan.Intent.Inbox.Agent.Action)
	}
	// A failed plan is not a reason to fall back to a different agent.
	f.team.planErr = errors.New("roster unavailable")
	if _, err := f.host.Plan(t.Context(), personalassistant.FolderSetupRequest{UserID: "local", Offer: f.offer}); err == nil {
		t.Fatal("a failed manager review must not be planned")
	}
}

func TestInboxPlan_ATakenNameGetsTheNextFreeOne(t *testing.T) {
	f := newInboxFixture(t, "create")
	f.team.taken["Downloads"], f.team.taken["Downloads 2"] = true, true
	plan := f.plan(t)
	if plan.Intent.Inbox.WorkspaceName != "Downloads 3" || plan.Lines[1].Name != "A workspace named Downloads 3" {
		t.Fatalf("name = %q, line %q", plan.Intent.Inbox.WorkspaceName, plan.Lines[1].Name)
	}
}

// FR16: a folder another File Janitor already tidies, or a root File Janitor
// refuses, is said at plan time with nothing created. A File Janitor for a
// different folder does not block (the fake reports no owner for it).
func TestInboxPlan_AFolderAlreadyTidiedOrRefusedIsSaidBeforeAnyWrite(t *testing.T) {
	f := newInboxFixture(t, "create")
	request := personalassistant.FolderSetupRequest{UserID: "local", Offer: f.offer, Path: f.path}
	other := &workspace.Workspace{ID: "ws-old", OwnerUserID: "local", Name: "Old Downloads", FolderSlug: "old-downloads"}
	f.world.workspaces[other.ID] = other
	f.janitor.owner = &filejanitor.RootOwner{WorkspaceID: other.ID, WorkspaceName: other.Name}
	_, err := f.host.Plan(context.Background(), request)
	var refusal interface {
		SetupPreviewReason() string
		SetupRefusal() (string, string, string)
	}
	if !errors.As(err, &refusal) || refusal.SetupPreviewReason() != "folder_tidied" {
		t.Fatalf("tidied folder => %v", err)
	}
	if _, name, route := refusal.SetupRefusal(); name != "Old Downloads" || route != "/workspaces/old-downloads?panel=file-janitor" {
		t.Fatalf("owner = %q %q", name, route)
	}
	f.janitor.owner = nil
	f.janitor.reviewErr = &folderpath.RootError{Code: folderpath.CodeInvalidPath, Message: "Ori's own workspaces folder cannot be tidied."}
	_, err = f.host.Plan(context.Background(), request)
	if !errors.As(err, &refusal) || refusal.SetupPreviewReason() != "root_refused" {
		t.Fatalf("refused root => %v", err)
	}
	if message, _, _ := refusal.SetupRefusal(); message != "Ori's own workspaces folder cannot be tidied." {
		t.Fatalf("message = %q", message)
	}
	// Nothing was created by either answer, and a folder with no owner plans.
	f.janitor.reviewErr = nil
	if _, err := f.host.Plan(context.Background(), request); err != nil || len(f.world.writes) != 0 {
		t.Fatalf("a free folder => %v, writes %v", err, f.world.writes)
	}
}

func TestInboxPlan_ChangesWhenTheReviewedTeamChanges(t *testing.T) {
	f := newInboxFixture(t, "create")
	before := f.plan(t)
	f.team.plan.Roles[0].ConfigDigest = "config-2"
	if after := f.plan(t); after.Digest == before.Digest {
		t.Fatal("a different reviewed team must be a different review")
	}
}

func TestInboxPlan_OnlyAnInboxOfferIsPlannedAsOne(t *testing.T) {
	f := newInboxFixture(t, "create")
	for name, change := range map[string]func(o *personalassistant.FolderOffer){
		"not the root":          func(o *personalassistant.FolderOffer) { o.Subject.IsRoot = false },
		"another shape":         func(o *personalassistant.FolderOffer) { o.Subject.Shape = string(folderdigest.ShapeCorpus) },
		"suppressed capability": func(o *personalassistant.FolderOffer) { o.CapabilitySuppressed = true },
	} {
		offer := f.offer
		change(&offer)
		if _, ok := inboxRow(offer); ok {
			t.Errorf("%s: planned as an inbox", name)
		}
	}
}

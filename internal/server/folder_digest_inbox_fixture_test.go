package server

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type inboxFixture struct {
	host           *folderSetupHost
	path, identity string
	offer          personalassistant.FolderOffer
	owner          *workspace.Workspace
	reviewErr      error
	team           struct {
		plan    sessionhttp.ReviewedTemplateCreationPlan
		taken   map[string]bool
		planErr error
	}
}

func (f *inboxFixture) ReviewFolderManager(string) (sessionhttp.ReviewedTemplateCreationPlan, error) {
	return f.team.plan, f.team.planErr
}
func (f *inboxFixture) ReviewInboxRoot(string) (*workspace.Workspace, error) {
	return f.owner, f.reviewErr
}
func (f *inboxFixture) WorkspaceNameTaken(_ context.Context, name string) bool {
	return f.team.taken[name]
}
func (f *inboxFixture) SavedAgentModel(string) (string, string, bool) {
	return "openai", "gpt-5-mini", f.team.plan.Roles[0].Action == "reuse"
}

func newInboxFixture(t *testing.T, action string) *inboxFixture {
	t.Helper()
	path := filepath.Join(t.TempDir(), "Downloads")
	if err := os.Mkdir(path, 0750); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := projectlibrary.DirectoryIdentity(info)
	if err != nil {
		t.Fatal(err)
	}
	f := &inboxFixture{path: path, identity: identity}
	f.host = &folderSetupHost{builder: &ServerBuilder{}, managerPlanner: f}
	f.team.taken = map[string]bool{}
	f.team.plan = sessionhttp.ReviewedTemplateCreationPlan{BlueprintID: "blank", BlueprintVersion: 1, BlueprintDigest: "blueprint-1", PlanRevision: "plan-1", Roles: []sessionhttp.ReviewedTemplateRole{{RoleID: "manager", Name: "Downloads Manager", Action: action, Provider: "openai", Model: "gpt-5", ModelConfigured: true, ConfigDigest: "config-1"}}}
	f.offer = personalassistant.FolderOffer{ID: "offer-1", Status: personalassistant.FolderOfferPending, FolderName: "Downloads", Verdict: string(folderdigest.KindProject),
		Subject:            personalassistant.FolderCandidateRecord{Key: personalassistant.FolderKey(path), Name: "Downloads", Kind: personalassistant.FolderChoiceProject, IsRoot: true, Shape: string(folderdigest.ShapeInbox)},
		ConversationReview: &personalassistant.FolderConversationReview{Target: foldercontext.Target{UserID: "local", WorkspaceID: "hq", AgentName: "Assistant", ConversationID: "conversation-1"}, ObservationID: "observation-1", CandidateID: "candidate-0", CandidateIdentity: identity}}
	return f
}

func (f *inboxFixture) plan(t *testing.T) personalassistant.FolderSetupPlan {
	t.Helper()
	plan, err := f.host.Plan(t.Context(), personalassistant.FolderSetupRequest{UserID: "local", Offer: f.offer})
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

package homeprofile

import (
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (f *fixture) studio(rev int64, input StudioInput) (View, error) {
	input.IfRevision = &rev
	input.RequestID = f.requestID()
	return f.service.SaveStudio(testOwner, testHome, input)
}

func TestStudioStepsAreExplicitAndGrantNothing(t *testing.T) {
	f := newFixture(t)
	none := StudioInput{Goal: &workspace.StudioGoal{NoPreference: true}}
	if _, err := f.studio(0, none); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	for i, input := range []StudioInput{
		{DAWs: &workspace.StudioDAWs{NoPreference: true}},
		{Templates: &workspace.StudioTemplates{Mode: "scratch"}},
		{Resources: &workspace.StudioResources{Items: []string{"kits", "exports"}}},
		{Workflow: &workspace.StudioWorkflow{Approach: "Live takes", Location: "External drive", StudioDefaults: workspace.StudioDefaults{TimeSignature: "3 4", TempoBPM: 92}}},
		none,
	} {
		v, err := f.studio(int64(i), input)
		if err != nil {
			t.Fatal(i, err)
		}
		if v.Profile.Defaults != nil || v.Profile.Templates != nil || len(f.factsCalls) != 0 {
			t.Fatal("answer granted access or saved defaults")
		}
	}
	for _, bad := range []StudioInput{
		{Goal: &workspace.StudioGoal{}}, {Goal: &workspace.StudioGoal{Text: "finish", NoPreference: true}},
		{Goal: &workspace.StudioGoal{Text: strings.Repeat("曲", 180)}},
		{Workflow: &workspace.StudioWorkflow{Location: "/secret"}}, {Workflow: &workspace.StudioWorkflow{StudioDefaults: workspace.StudioDefaults{TimeSignature: "33 1"}}},
		{Resources: &workspace.StudioResources{Items: []string{"/read-me"}}}, {Resources: &workspace.StudioResources{}},
	} {
		if _, err := f.studio(5, bad); !errors.Is(err, ErrInvalid) {
			t.Fatal(bad, err)
		}
	}
}

func TestStudioMainDAWResumesBeforeOthersAndCannotGrantAccess(t *testing.T) {
	f, v := templatesFixture(t)
	for _, input := range []StudioInput{
		{DAWs: &workspace.StudioDAWs{Primary: "logic-pro", Apps: []string{"logic-pro"}}},
		{Templates: &workspace.StudioTemplates{Mode: "scratch"}},
		{Resources: &workspace.StudioResources{NoPreference: true}},
		{Workflow: &workspace.StudioWorkflow{NoPreference: true}},
		{Goal: &workspace.StudioGoal{NoPreference: true}},
		{Confirm: true},
		{DAWs: &workspace.StudioDAWs{Primary: "reaper", Apps: []string{"reaper"}, PendingOthers: true}},
	} {
		var err error
		v, err = f.studio(v.Revision, input)
		if err != nil {
			t.Fatal(err)
		}
	}
	savedRevision := v.Revision
	v, err := f.service.Read(testOwner, testHome)
	if err != nil || v.Revision != savedRevision || v.Profile.StudioDraft.DAWs.Complete() || v.Profile.StudioDraft.DAWs.Primary != "reaper" || v.StudioAnswers.DAWs.Primary != "logic-pro" {
		t.Fatal("lost or published a pending draft", err)
	}
	for _, input := range []StudioInput{{Confirm: true}, {Templates: &workspace.StudioTemplates{Mode: "uses_templates"}}} {
		if _, err := f.studio(v.Revision, input); !errors.Is(err, ErrInvalid) {
			t.Fatalf("accepted an incomplete DAW answer: %v", err)
		}
	}
	if _, err := f.service.AtStudioRevision(&v.Revision).TemplatesReview(testOwner, testHome, f.requestID()); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	v, err = f.studio(v.Revision, StudioInput{DAWs: &workspace.StudioDAWs{Primary: "reaper", Apps: []string{"reaper", "logic-pro"}}})
	if err != nil {
		t.Fatal(err)
	}
	v, err = f.studio(v.Revision, StudioInput{Confirm: true})
	if err != nil || v.Profile.MainApp.ID != "reaper" || len(v.StudioAnswers.DAWs.Apps) != 2 || len(f.factsCalls) != 1 || f.factsCalls[0] {
		t.Fatal("wrong main DAW or unexpected listing", err)
	}
}

func TestStudioFolderNeedsCompleteMatchingDAWsAndWritableHome(t *testing.T) {
	f := newFixture(t)
	f.templatesApp = reaperTemplates
	f.service.deps.StudioFolder = func(*workspace.Workspace) *StudioFolder {
		f.outside("the Studio attachment")
		return &StudioFolder{Category: "template-files", StudioID: "attached"}
	}
	var v View
	for _, daws := range []workspace.StudioDAWs{
		{Primary: "logic-pro", Apps: []string{"logic-pro"}},
		{Primary: "reaper", Apps: []string{"reaper"}, PendingOthers: true},
		{Primary: "logic-pro", Apps: []string{"logic-pro", "reaper"}},
	} {
		var err error
		v, err = f.studio(v.Revision, StudioInput{DAWs: &daws})
		if err != nil || (v.StudioFolder != nil) != (len(daws.Apps) == 2) {
			t.Fatalf("DAWs %+v: destination %+v, %v", daws, v.StudioFolder, err)
		}
	}
	f.writable = false
	v, err := f.service.Read(testOwner, testHome)
	if err != nil || v.StudioFolder != nil || v.Profile.Templates != nil || len(f.factsCalls) != 0 {
		t.Fatalf("read-only: destination %+v, calls %v, %v", v.StudioFolder, f.factsCalls, err)
	}
}

func TestStudioTemplateUsageDoesNotRequireOrGrantAccess(t *testing.T) {
	for _, mode := range []string{"uses_templates", "wants_to_try_templates", "scratch", "none"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t)
			var v View
			for _, input := range []StudioInput{
				{DAWs: &workspace.StudioDAWs{NoPreference: true}},
				{Templates: &workspace.StudioTemplates{Mode: mode}},
				{Resources: &workspace.StudioResources{NoPreference: true}},
				{Workflow: &workspace.StudioWorkflow{NoPreference: true}},
				{Goal: &workspace.StudioGoal{NoPreference: true}},
			} {
				if input.Workflow != nil {
					goal := StudioInput{Goal: &workspace.StudioGoal{NoPreference: true}}
					if _, err := f.studio(v.Revision, goal); !errors.Is(err, ErrInvalid) || v.StudioTemplateStart {
						t.Fatal("skipped workflow without a preferred template", err)
					}
				}
				var err error
				v, err = f.studio(v.Revision, input)
				if err != nil {
					t.Fatal(err)
				}
			}
			if v.Profile.StudioDraft.Templates.Mode != mode || workspace.BuildHomeProfileFacts(v.Profile).Studio != nil {
				t.Fatal("draft lost or visible to Manager")
			}
			v, err := f.studio(v.Revision, StudioInput{Confirm: true})
			if err != nil {
				t.Fatal(err)
			}
			if v.StudioAnswers.Templates.Mode != mode || workspace.BuildHomeProfileFacts(v.Profile).Studio.Start != mode || v.Profile.Templates != nil || len(f.factsCalls) != 0 {
				t.Fatal("preference lost or treated as access")
			}
			v.Profile.Studio.Templates.Picks = []workspace.StudioPick{{Key: "profile-unapproved", Use: "demo"}}
			if v.Profile.Validate() == nil {
				t.Fatal("accepted a pick without a preferred answer")
			}
		})
	}
}

func TestStudioPickBindsConsentAndSource(t *testing.T) {
	f, v := templatesFixture(t)
	v, err := f.studio(v.Revision, StudioInput{DAWs: &workspace.StudioDAWs{Apps: []string{"reaper"}, Primary: "reaper"}})
	if err != nil {
		t.Fatal(err)
	}
	rev := v.Revision
	svc := f.service.AtStudioRevision(&rev)
	review, err := svc.TemplatesReview(testOwner, testHome, f.requestID())
	if err != nil {
		t.Fatal(err)
	}
	if len(f.factsCalls) != 1 || f.factsCalls[0] {
		t.Fatal("review read templates")
	}
	old := rev - 1
	if _, err = f.service.AtStudioRevision(&old).TemplatesCommit(t.Context(), testOwner, testHome, f.requestID(), review.ReviewID); !errors.Is(err, ErrChanged) || len(f.factsCalls) != 1 {
		t.Fatal("stale wizard read", err)
	}
	v, err = svc.TemplatesCommit(t.Context(), testOwner, testHome, f.requestID(), review.ReviewID)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.StudioListing.Projects) != 2 || len(v.StudioListing.Tracks) != 1 {
		t.Fatal(v.StudioListing)
	}
	pick := StudioInput{Templates: &workspace.StudioTemplates{Mode: "preferred", Picks: []workspace.StudioPick{{Key: v.StudioListing.Projects[0].Key, Use: "vocals"}}}}
	v, err = f.studio(v.Revision, pick)
	if err != nil || !v.StudioTemplateStart {
		t.Fatal("approved pick did not answer workflow", err)
	}
	f.service.deps.CatalogTemplates = func(*workspace.Workspace) *workspace.StudioListing {
		f.outside("catalog")
		return &workspace.StudioListing{Source: "catalog", Partial: true}
	}
	if _, err = f.studio(v.Revision, pick); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if _, err = f.service.AtStudioRevision(&v.Revision).TemplatesReview(testOwner, testHome, f.requestID()); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	f.service.deps.CatalogTemplates = nil
	v, err = f.service.TemplatesForget(testOwner, testHome, f.requestID())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.studio(v.Revision, pick); !errors.Is(err, ErrChanged) || len(f.factsCalls) != 2 {
		t.Fatalf("old pick: %v, reads %v", err, f.factsCalls)
	}
	if v.StudioTemplateStart {
		t.Fatal("revoked pick still answers workflow")
	}
	// Same name, file, modification time and clock tick, but a new grant.
	v, err = f.commit(f.review().ReviewID)
	if err != nil || v.StudioListing.Matches(pick.Templates.Picks) {
		t.Fatal("revived a revoked pick", err)
	}
}

func TestStudioListingWithNoPrimaryAndReplacedFile(t *testing.T) {
	f, v := templatesFixture(t)
	v, err := f.studio(v.Revision, StudioInput{DAWs: &workspace.StudioDAWs{Apps: []string{"reaper"}, NoPreference: true}})
	if err != nil {
		t.Fatal(err)
	}
	read := func() {
		svc := f.service.AtStudioRevision(&v.Revision)
		r, err := svc.TemplatesReview(testOwner, testHome, f.requestID())
		if err != nil {
			t.Fatal(err)
		}
		v, err = svc.TemplatesCommit(t.Context(), testOwner, testHome, f.requestID(), r.ReviewID)
		if err != nil {
			t.Fatal(err)
		}
	}
	read()
	key := v.StudioListing.Projects[1].Key
	read()
	if v.StudioListing.Projects[1].Key != key {
		t.Fatal("unchanged pick invalidated")
	}
	f.factsRaw = `{"app":"REAPER","installed":true,"templates_available":true,"templates":[]}`
	read()
	if len(v.StudioListing.Projects) != 0 {
		t.Fatal("expected empty listing")
	}
	f.factsRaw = threeTemplates
	read()
	if v.StudioListing.Projects[1].Key == key {
		t.Fatal("replaced file regained the old key")
	}
}

func TestStudioDraftIsPrivateResumableAndRevisionChecked(t *testing.T) {
	f := newFixture(t)
	input := StudioInput{DAWs: &workspace.StudioDAWs{Apps: []string{"logic-pro"}, Primary: "logic-pro"}}
	v, err := f.studio(0, input)
	if err != nil {
		t.Fatal(err)
	}
	v.Profile.StudioDraft.DAWs.Apps[0] = "bad"
	v, err = New(f.service.deps).Read(testOwner, testHome)
	if err != nil || v.Profile.StudioDraft.DAWs.Apps[0] != "logic-pro" || v.Profile.MainApp != nil || len(v.Profile.Apps) != 0 || len(workspace.RenderHomeProfilePromptLines(v.Profile)) != 0 || len(f.factsCalls) != 0 {
		t.Fatalf("draft leaked or lost: %+v %v", v.Profile, err)
	}
	if _, err = f.studio(0, input); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	for _, bad := range []*workspace.StudioDAWs{nil, {}, {Primary: "logic-pro"}, {Apps: []string{"fake"}, Primary: "fake"}, {Apps: []string{"logic-pro", "logic-pro"}, Primary: "logic-pro"}} {
		if _, err = f.studio(1, StudioInput{DAWs: bad}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("accepted %+v: %v", bad, err)
		}
	}
	f.writable = false
	if _, err = f.studio(1, input); !errors.Is(err, ErrReadOnly) {
		t.Fatal(err)
	}
	f.writable = true
	f.installedAs = "some-other-plugin"
	if _, err = f.studio(1, input); !errors.Is(err, ErrNotDeclared) {
		t.Fatal(err)
	}
}

func TestStudioGuidedConfirmationNeedsTheEnabledBoundManager(t *testing.T) {
	f := newFixture(t)
	for i, input := range []StudioInput{
		{DAWs: &workspace.StudioDAWs{NoPreference: true}},
		{Templates: &workspace.StudioTemplates{Mode: "scratch"}},
		{Resources: &workspace.StudioResources{NoPreference: true}},
		{Workflow: &workspace.StudioWorkflow{NoPreference: true}},
		{Goal: &workspace.StudioGoal{Text: "Track vocals"}},
	} {
		if _, err := f.studio(int64(i), input); err != nil {
			t.Fatal(err)
		}
	}
	confirm := StudioInput{Confirm: true, GuidedBy: "Mel", GuideRevision: 1}
	checkChanged := func() {
		t.Helper()
		if _, err := f.studio(5, confirm); !errors.Is(err, ErrChanged) {
			t.Fatalf("expected stale manager, got %v", err)
		}
	}
	checkChanged()
	name := "Other"
	f.service.deps.StudioManager = func(*workspace.Workspace) string { f.outside("manager lookup"); return name }
	checkChanged()
	name = "Mel"
	checkChanged() // display name alone is insufficient
	bind := func(revision int64) {
		t.Helper()
		if err := f.store.Update(testHome, func(home *workspace.Workspace) error {
			state := home.GetAssistantProgramState()
			state.Declaration = &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{{ID: "portfolio_manager", Scope: workspace.AssistantRoleScopeHome, Primary: true, Required: true}}}
			state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: revision, Bindings: []workspace.AssistantRoleBinding{{RoleID: "portfolio_manager", AgentInstanceID: "guide", AgentName: "Mel"}}}
			home.AgentInstances = []workspace.AgentInstance{{ID: "guide", Name: "Mel", RoleID: "portfolio_manager"}}
			home.SetAssistantProgramState(state)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	bind(1)
	name = ""
	checkChanged() // disabled
	name = "Mel"
	bind(2)
	checkChanged() // a new binding with the same name predates this POST
	confirm.GuideRevision = 2
	f.beforeUpdate = func() { bind(3) }
	checkChanged()
	confirm.GuideRevision = 3
	view, err := f.studio(5, confirm)
	if err != nil || view.Profile.Studio.Goal.Text != "Track vocals" || view.Profile.StudioDraft != nil {
		t.Fatalf("lost draft or failed to confirm: %v", err)
	}
}

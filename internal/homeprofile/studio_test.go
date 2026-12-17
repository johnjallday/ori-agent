package homeprofile

import (
	"errors"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"testing"
)

func (f *fixture) studio(rev int64, input StudioInput) (View, error) {
	input.IfRevision = &rev
	input.RequestID = f.requestID()
	return f.service.SaveStudio(testOwner, testHome, input)
}

func TestStudioPickBindsConsentAndSource(t *testing.T) {
	f, v := templatesFixture(t)
	v, err := f.studio(v.Revision, StudioInput{DAWs: &workspace.StudioDAWs{Apps: []string{"reaper"}, Primary: "reaper"}})
	if err != nil {
		t.Fatal(err)
	}
	svc := f.service.AtStudioRevision(&v.Revision)
	review, err := svc.TemplatesReview(testOwner, testHome, f.requestID())
	if err != nil {
		t.Fatal(err)
	}
	if len(f.factsCalls) != 1 || f.factsCalls[0] {
		t.Fatal("review read templates")
	}
	v, err = f.commit(review.ReviewID)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.StudioListing.Projects) != 2 || len(v.StudioListing.Tracks) != 1 {
		t.Fatal(v.StudioListing)
	}
	pick := StudioInput{Templates: &workspace.StudioTemplates{Mode: "preferred", Picks: []workspace.StudioPick{{Key: v.StudioListing.Projects[0].Key, Use: "vocals"}}}}
	v, err = f.studio(v.Revision, pick)
	if err != nil {
		t.Fatal(err)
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

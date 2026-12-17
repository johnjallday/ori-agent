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

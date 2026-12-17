package resourcecatalog

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestProfilePickerKeepsVisiblePicksButNotReplacements(t *testing.T) {
	f := newCatalogFixture(t)
	f.approveAll(t)
	get := func(keep ...workspace.StudioPick) *workspace.StudioListing {
		v, err := f.service.ProfileTemplates("local", f.home.ID, f.studio.ID, keep...)
		if err != nil || v == nil {
			t.Fatal(err)
		}
		return v
	}
	picks := []workspace.StudioPick{{Key: get().Projects[0].Key, Use: "vocals"}}
	f.provider.set(func(p *fakeProvider) {
		for i := 0; i < 70; i++ {
			p.entries["project_templates"] = append(p.entries["project_templates"], InventoryEntry{Kind: "project_template", Name: "A" + itoa(i), NativeID: "A" + itoa(i) + ".RPP", Facts: []Fact{}})
		}
	})
	f.refresh(t, "more")
	if v := get(picks...); !v.Partial || len(v.Projects) != 64 || !v.Matches(picks) {
		t.Fatal("lost current pick", v)
	}
	var saved []InventoryEntry
	f.provider.set(func(p *fakeProvider) {
		saved = p.entries["project_templates"][:2]
		p.entries["project_templates"] = nil
	})
	f.refresh(t, "removed")
	if get(picks...).Matches(picks) {
		t.Fatal("kept absent pick")
	}
	f.provider.set(func(p *fakeProvider) { p.entries["project_templates"] = saved })
	f.refresh(t, "returned")
	if v := get(picks...); len(v.Projects) != 2 || v.Matches(picks) {
		t.Fatal("reused old identity", v)
	}
}

func TestProfilePickerRejectsStaleGrantAndDistinguishesSources(t *testing.T) {
	f := newCatalogFixture(t)
	f.approveAll(t)
	state, err := f.service.loadState("local", f.studio.ID)
	if err != nil {
		t.Fatal(err)
	}
	grant := *grantSource(state.grants, "project_templates")
	grant.SourceID = "other"
	grant.Location = "Other studio"
	state.grants.Sources = append(state.grants.Sources, grant)
	source := *sourceRecord(state.observations, state.grants.InstallationID, "project_templates")
	source.SourceID = grant.SourceID
	state.observations.Sources = append(state.observations.Sources, source)
	for i, entry := range state.observations.Entries {
		if entry.Category == "templates" {
			state.observations.Entries[i].SourceID = grant.SourceID
			break
		}
	}
	var listing workspace.StudioListing
	state.fillTemplatePicker(&listing, "templates", nil)
	if len(listing.Projects) != 2 || listing.Projects[0].Name == listing.Projects[1].Name || !strings.Contains(listing.Projects[0].Name+listing.Projects[1].Name, "Other studio") {
		t.Fatal(listing)
	}
	state.grants.LinkID = "other-link"
	if err := writeDocument(state.ref.paths.grants(), state.grants); err != nil {
		t.Fatal(err)
	}
	err = f.service.WithProfileLock("local", f.home.ID, []string{f.studio.ID}, func() error {
		v, err := f.service.ProfileTemplates("local", f.home.ID, f.studio.ID)
		if err != nil || v == nil || !v.Unavailable || len(v.Projects) > 0 {
			t.Fatal("grant used on different link", v, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestProfilePickerHonorsApprovalAndSameNameIdentity(t *testing.T) {
	f := newCatalogFixture(t)
	before, err := f.service.ProfileTemplates("local", f.home.ID, f.studio.ID)
	if err != nil || before != nil {
		t.Fatal(before, err)
	}
	f.approveAll(t)
	if _, err := f.service.ProfileTemplates("local", "other", f.studio.ID); err == nil {
		t.Fatal("cross-Base read")
	}
	got, err := f.service.ProfileTemplates("local", f.home.ID, f.studio.ID)
	if err != nil || got == nil || len(got.Projects) != 2 || got.Projects[0].Key == got.Projects[1].Key || got.Projects[0].Name == got.Projects[1].Name {
		t.Fatalf("listing: %+v %v", got, err)
	}
	review, err := f.service.ReviewWithdraw("local", f.studio.ID, "project_templates")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.CommitWithdraw("local", f.studio.ID, review.Token); err != nil {
		t.Fatal(err)
	}
	got, err = f.service.ProfileTemplates("local", f.home.ID, f.studio.ID)
	if err != nil || got == nil || len(got.Projects) != 0 {
		t.Fatalf("withdrawal: %+v %v", got, err)
	}
}

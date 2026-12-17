package resourcecatalog

import "testing"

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

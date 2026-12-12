package workspace

import "testing"

const (
	oldTypeDescription = "A Home for portfolio coordination."
	newTypeDescription = "A Base for portfolio coordination."
)

// descriptionUpgrade puts the Home on an older type description, copied into
// its own description as creation does, and returns a reviewed wording
// upgrade that changes only that description.
func descriptionUpgrade(t *testing.T, ownDescription string) (Store, *FileStore, HomeProviderUpgrade, string) {
	t.Helper()
	upgrade := homeProviderUpgradeFixture()
	store, _, folders, _, homeID, _ := linkedIndependentHome(t, upgrade)
	var before *AssistantProgramDeclaration
	if err := store.Update(homeID, func(current *Workspace) error {
		state := current.GetAssistantProgramState()
		state.Declaration.StationDescription = oldTypeDescription
		current.SetAssistantProgramState(state)
		current.Description = ownDescription
		before = CloneAssistantProgramDeclaration(state.Declaration)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	after := CloneAssistantProgramDeclaration(before)
	after.StationDescription = newTypeDescription
	upgrade.ReviewedDeclarations = &ReviewedHomeDeclarations{Before: before, After: after}
	return store, folders, upgrade, homeID
}

func TestRebindHomeRefreshesOnlyADescriptionTheReviewSaidWouldChange(t *testing.T) {
	for _, tc := range []struct {
		name, own string
		refresh   bool
		want      string
	}{
		{"unedited", oldTypeDescription, true, newTypeDescription},
		{"unedited with surrounding spaces", "  " + oldTypeDescription + "\n", true, newTypeDescription},
		{"edited", "Where my songs live.", true, "Where my songs live."},
		{"cleared", "", true, ""},
		{"review did not say so", oldTypeDescription, false, oldTypeDescription},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, folders, upgrade, homeID := descriptionUpgrade(t, tc.own)
			upgrade.RefreshDescription = tc.refresh
			rebind := func() bool {
				t.Helper()
				var changed bool
				if err := store.Update(homeID, func(current *Workspace) error {
					var err error
					changed, err = upgrade.RebindHome(current)
					return err
				}); err != nil {
					t.Fatal(err)
				}
				return changed
			}
			if !rebind() {
				t.Fatal("the Base did not move")
			}
			want := tc.want
			home := mustGet(t, store, homeID)
			folder, err := folders.Get(homeID)
			if err != nil {
				t.Fatal(err)
			}
			if home.Description != want || folder.Description != want {
				t.Fatalf("description = %q (folder %q), want %q", home.Description, folder.Description, want)
			}
			if state := home.GetAssistantProgramState(); state.Declaration.StationDescription != newTypeDescription || *state.HomeProvider != upgrade.To {
				t.Fatal("the Base's declaration or pin did not move with it")
			}
			// A rerun after a crash finds the Base moved and changes nothing,
			// even if the owner has since put the old words back.
			if err := store.Update(homeID, func(current *Workspace) error {
				current.Description = oldTypeDescription
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if rebind() || mustGet(t, store, homeID).Description != oldTypeDescription {
				t.Fatal("a rerun changed the description again")
			}
		})
	}
}

func TestRebindHomeLeavesTheDescriptionWhenTheTypeDescriptionStays(t *testing.T) {
	store, _, upgrade, homeID := descriptionUpgrade(t, oldTypeDescription)
	upgrade.ReviewedDeclarations.After.StationDescription = oldTypeDescription
	upgrade.ReviewedDeclarations.After.HireTitle = "Staff your Base"
	upgrade.RefreshDescription = true
	if err := store.Update(homeID, func(current *Workspace) error {
		_, err := upgrade.RebindHome(current)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := mustGet(t, store, homeID).Description; got != oldTypeDescription {
		t.Fatalf("description = %q", got)
	}
}

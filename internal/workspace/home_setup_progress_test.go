package workspace

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// The one-press set-up's record is written by the conversion itself, names the
// folder and never its path, and its later writes leave the state revision
// alone so no library review goes stale. Ending it is for good.
func TestHomeSetupRecordIsWrittenByTheConversionAndEndsForGood(t *testing.T) {
	st, target, _ := conversionFixture(t)
	owner, _ := splitProviderOwners()
	started := time.Now()
	home, err := NewAssistantProgramStore(st).ConvertIndependentHome(target, splitHomeDeclaration(), owner, nil, strings.Repeat("a", 64),
		NewHomeSetupProgress("Songs", started), func(*Workspace) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	state := home.GetAssistantProgramState()
	record := state.GetHomeSetup()
	if !record.Open() || record.Folder != "Songs" || record.RootID != "" || strings.Contains(record.Folder, "/") {
		t.Fatalf("record = %+v", record)
	}
	revision := state.StateRevision

	if err := RecordHomeSetupRoot(st, home.ID, "root-1"); err != nil {
		t.Fatal(err)
	}
	if err := RecordHomeSetupRoot(st, home.ID, "root-1"); err != nil {
		t.Fatalf("recording the same root twice is one write: %v", err)
	}
	saved, _ := st.Get(home.ID)
	if got := saved.GetAssistantProgramState(); got.GetHomeSetup().RootID != "root-1" || got.StateRevision != revision {
		t.Fatalf("root = %q, revision %d → %d", got.GetHomeSetup().RootID, revision, got.StateRevision)
	}

	if err := EndHomeSetup(st, home.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	saved, _ = st.Get(home.ID)
	if saved.GetAssistantProgramState().GetHomeSetup().Open() {
		t.Fatal("an ended set-up still shows")
	}
	if err := EndHomeSetup(st, home.ID, time.Now()); !errors.Is(err, ErrHomeSetupMissing) {
		t.Fatalf("ending twice = %v", err)
	}
	if err := RecordHomeSetupRoot(st, home.ID, "root-2"); !errors.Is(err, ErrHomeSetupMissing) {
		t.Fatalf("an ended set-up took a root: %v", err)
	}
}

func TestHomeSetupRecordKeepsOnlyAFolderName(t *testing.T) {
	for name, folder := range map[string]string{"empty": " ", "path": "/Users/me/Songs", "windows path": `C:\Songs`, "long": strings.Repeat("a", 241)} {
		if NewHomeSetupProgress(folder, time.Now()).Open() {
			t.Errorf("%s: %q kept as a set-up folder", name, folder)
		}
	}
	if !NewHomeSetupProgress("Ori Music Demo", time.Now()).Open() {
		t.Fatal("a plain folder name was refused")
	}
}

// A Base without a record (made any other way) takes no root and no end.
func TestHomeSetupWritesNeedAnOpenRecord(t *testing.T) {
	st, target, _ := conversionFixture(t)
	owner, _ := splitProviderOwners()
	home, err := NewAssistantProgramStore(st).ConvertIndependentHome(target, splitHomeDeclaration(), owner, nil, strings.Repeat("a", 64), nil, func(*Workspace) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if home.GetAssistantProgramState().GetHomeSetup() != nil {
		t.Fatal("a conversion without a record wrote one")
	}
	if err := RecordHomeSetupRoot(st, home.ID, "root-1"); !errors.Is(err, ErrHomeSetupMissing) {
		t.Fatalf("root on a Base with no set-up = %v", err)
	}
}

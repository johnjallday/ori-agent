package workspace

import (
	"errors"
	"github.com/johnjallday/ori-agent/internal/diridentity"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func conversionFixture(t *testing.T) (*FileStore, HomeConversionTarget, string) {
	t.Helper()
	st, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	saveWorkspaceUnder(t, st, "demo", "Demo", "")
	source := realDir(t, t.TempDir(), "Songs")
	own := mustFolderPath(t, st, "demo")
	info, err := os.Stat(source)
	if err != nil {
		t.Fatal(err)
	}
	if diridentity.Of(info) == "" {
		t.Skip("physical folder identity unavailable")
	}
	err = st.Update("demo", func(w *Workspace) error {
		w.OwnerUserID = "owner"
		w.AgentInstances = []AgentInstance{{ID: "i", Name: "Demo Manager", NodeID: "n", EntryPoint: true}}
		w.Tasks = []Task{{ID: "ticket", Status: TaskStatusCompleted}}
		w.MCPBindings = []MCPBinding{{ID: "files", ServerName: "filesystem", Enabled: true, Alias: WorkspaceFilesBindingAlias, Config: map[string]any{"roots": []string{own}}}}
		w.DirectoryReferences = []DirectoryReference{{WorkspaceID: w.ID, ID: "own", Name: "Demo", Path: own}}
		if _, err := w.linkFolderForWriting(DirectoryReference{WorkspaceID: w.ID, ID: "songs", Name: "Songs", Path: source}); err != nil {
			return err
		}
		w.SetSharedData(AnchorDirectoryReferenceIDKey, "songs")
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	w, err := st.Get("demo")
	if err != nil {
		t.Fatal(err)
	}
	return st, HomeConversionTarget{WorkspaceID: w.ID, Owner: w.OwnerUserID, Lead: "Demo Manager", LeadInstance: "i", Reference: "songs", Source: source, Witness: diridentity.Of(info), Version: w.Version, AccessDigest: HomeConversionAccessDigest(w)}, own
}
func TestHomeConversionRetiresReviewedGrantInPlace(t *testing.T) {
	st, target, own := conversionFixture(t)
	owner, _ := splitProviderOwners()
	programs := NewAssistantProgramStore(st)
	old, _ := st.Get("demo")
	if err := ReviewHomeDisconnect(old, target, own); err != nil {
		t.Fatal(err)
	}
	old, _ = st.Get("demo")
	if !old.AgentsCanChangeFolder(target.Source) || old.GetAssistantProgramState() != nil {
		t.Fatal("review mutated workspace")
	}
	calls := 0
	retire := func(before *Workspace) error {
		calls++
		if !before.HasLinkedFolderWrite(target.Reference) {
			return errors.New("retired wrong connection")
		}
		return nil
	}
	apply := func() (*Workspace, error) {
		return programs.ConvertIndependentHome(target, splitHomeDeclaration(), owner, nil, strings.Repeat("a", 64), nil, retire)
	}
	home, err := apply()
	if err != nil {
		t.Fatal(err)
	}
	if home.ID != target.WorkspaceID || home.EntryAgentName() != target.Lead || len(home.Tasks) != 1 || home.Tasks[0].ID != "ticket" || len(home.AgentInstances) != 1 || home.GetAssistantProgramState().HomeProvider.PluginID != owner.PluginID {
		t.Fatal("identity or history lost")
	}
	if home.IsAnchored() || home.AgentsCanChangeFolder(target.Source) || len(home.DirectoryReferences) != 1 || home.DirectoryReferences[0].Path != filepath.Join(own, FilesDir) {
		t.Fatal("old access survived")
	}
	if _, err = apply(); !errors.Is(err, ErrHomeConversionChanged) || calls != 1 {
		t.Fatalf("duplicate: %d, %v", calls, err)
	}
}
func TestHomeConversionRefusesUnreviewedState(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*Workspace)
	}{{"running", func(w *Workspace) { w.Tasks[0].Status = TaskStatusInProgress }}, {"waiting", func(w *Workspace) { w.Tasks[0].Status = TaskStatusWaitingForChoice }}, {"extra folder", func(w *Workspace) {
		w.DirectoryReferences = append(w.DirectoryReferences, DirectoryReference{WorkspaceID: w.ID, ID: "keep", Path: "/unrelated"})
	}}, {"private binding settings", func(w *Workspace) { w.WorkspaceLocalConfigID = "private" }}, {"custom roots", func(w *Workspace) { w.MCPBindings[0].Config["roots"] = []string{"/unrelated"} }}, {"unknown grant", func(w *Workspace) {
		w.MCPBindings[0].Config[linkedFoldersConfigKey] = map[string]any{"songs": map[string]string{"path": w.DirectoryReferences[1].Path}, "other": map[string]string{"path": ""}}
	}}, {"changed manager", func(w *Workspace) { w.AgentInstances[0].ID = "new" }}, {"stale version", func(w *Workspace) { w.Version++ }}} {
		t.Run(tc.name, func(t *testing.T) {
			st, target, own := conversionFixture(t)
			w, err := st.Get("demo")
			if err != nil {
				t.Fatal(err)
			}
			tc.edit(w)
			if tc.name != "changed manager" {
				target.AccessDigest = HomeConversionAccessDigest(w)
			}
			if ReviewHomeDisconnect(w, target, own) == nil {
				t.Fatal("accepted unreviewed state")
			}
		})
	}
}
func TestHomeAppearingAfterReviewIsNotTransferred(t *testing.T) {
	st, target, own := conversionFixture(t)
	ws, _ := st.Get(target.WorkspaceID)
	if err := ReviewHomeDisconnect(ws, target, own); err != nil {
		t.Fatal(err)
	}
	programs := NewAssistantProgramStore(st)
	pin, _ := splitProviderOwners()
	key := AssistantProgramKey{OwnerUserID: target.Owner, PluginID: pin.PluginID, ProgramID: pin.ProgramID}
	home, created, err := programs.EnsureNamedIndependentStation(key, splitHomeDeclaration(), "Original Home", pin)
	if err != nil || !created {
		t.Fatal(err)
	}
	_, err = programs.ConvertIndependentHome(target, splitHomeDeclaration(), pin, nil, strings.Repeat("a", 64), nil, func(*Workspace) error { t.Fatal("retired another Home's folder"); return nil })
	if !errors.Is(err, ErrHomeConversionChanged) {
		t.Fatal(err)
	}
	ws, _ = st.Get(target.WorkspaceID)
	intact, _ := st.Get(home.ID)
	if !ws.IsAnchored() || ws.GetAssistantProgramState() != nil || intact.GetAssistantProgramState().ConversionReceipt != "" {
		t.Fatal("changed a workspace after a conflicting Home appeared")
	}
}

func TestHomeConversionStopsBeforeIdentityOnRuntimeFailure(t *testing.T) {
	st, target, _ := conversionFixture(t)
	owner, _ := splitProviderOwners()
	stop := errors.New("not stopped")
	_, err := NewAssistantProgramStore(st).ConvertIndependentHome(target, splitHomeDeclaration(), owner, nil, strings.Repeat("a", 64), nil, func(*Workspace) error { return stop })
	if !errors.Is(err, stop) {
		t.Fatal(err)
	}
	w, _ := st.Get("demo")
	if !w.IsAnchored() || !w.HasLinkedFolderWrite("songs") || w.GetAssistantProgramState() != nil {
		t.Fatal("published unfinished disconnect")
	}
}

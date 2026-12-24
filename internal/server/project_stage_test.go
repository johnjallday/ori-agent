package server

import (
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// linkSong makes a song of the server's Base, as a project of the REAPER
// plugin's song blueprint is linked.
func (s *catalogPopupServer) linkSong(id string) {
	s.t.Helper()
	const templateID = "plugin:reaper-plugin:reaper-song"
	state := s.home.GetAssistantProgramState()
	key := state.Key.Normalize()
	song := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: id})
	song.ID, song.OwnerUserID = id, "local"
	song.SetTemplateProvenance(&workspace.TemplateProvenance{
		TemplateID: templateID, AssistantProgram: state.Declaration,
		AssistantProjectRoles: []workspace.AssistantProgramRoleSpec{{ID: "reaper-assistant", Label: "REAPER Assistant",
			Scope: workspace.AssistantRoleScopeProject, Required: true, Primary: true, SystemPrompt: "Help with the song."}},
		GroupRequirement: &workspace.GroupRequirementSnapshot{
			SchemaVersion: workspace.GroupRequirementSnapshotSchemaVersion, Policy: "required", SelectedComposition: workspace.GroupRequirementCompositionGrouped,
			TemplateID: templateID, DefinitionDigest: strings.Repeat("e", 64), ReviewDigest: strings.Repeat("f", 64),
			OperationDigest: strings.Repeat("1", 64), AppliedAt: time.Now().UTC(), ProgramKey: &key,
			HomeWorkspaceID: s.home.ID, ProjectLinkID: workspace.AssistantProjectLinkID(s.home.ID, id),
			HomeProvider: state.HomeProvider, ProjectProvider: &workspace.AssistantProjectProviderOwner{
				PluginID: "reaper-plugin", PluginVersion: "0.11.0", BlueprintID: "reaper-song", BlueprintVersion: 1,
				ProjectTeamID: "reaper-song-team", ProjectTeamSchema: 1, ProjectTeamVersion: 1, ProjectTeamDigest: strings.Repeat("c", 64),
				PluginGeneration: 5, ComponentFingerprint: strings.Repeat("d", 64),
			},
		},
	})
	if err := s.store.Save(song); err != nil {
		s.t.Fatal(err)
	}
	if _, _, err := s.programs.EnsureProjectStation(id); err != nil {
		s.t.Fatalf("link the song: %v", err)
	}
}

func TestProjectStageFor_IsTheOwnersWordInTheSongsOwnBase(t *testing.T) {
	s := newCatalogPopupServer(t)
	for _, id := range []string{"song-a", "song-b", "song-c"} {
		s.linkSong(id)
	}
	plain := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Plain"})
	plain.OwnerUserID = "local"
	if err := s.store.Save(plain); err != nil {
		t.Fatal(err)
	}
	expect := func(when, id, want string) {
		t.Helper()
		if stage := s.builder.projectStageFor(id); stage != want {
			t.Errorf("%s: %s = %q, want %q", when, id, stage, want)
		}
	}
	expect("the library is off", "song-a", "")

	library := projectlibrary.NewStore(s.store)
	scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: s.home.ID, ProviderID: "music-project-management", ProgramID: "music-producer-assistant"}
	review, err := library.ReviewInitialize(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := library.CommitInitialize(scope, review.Token, "init"); err != nil {
		t.Fatal(err)
	}
	// setStage is the owner's own reviewed edit of the song's record.
	setStage := func(id, stage string) {
		t.Helper()
		doc, err := library.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range doc.Entries {
			if entry.Link == nil || entry.Link.WorkspaceID != id {
				continue
			}
			purpose := "never told to a plugin"
			patch := projectlibrary.FieldsPatch{Stage: &stage, Purpose: &purpose}
			review, err := library.ReviewFields(scope, entry.ID, entry.Fields.Revision, patch, "local")
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := library.CommitFields(scope, entry.ID, review.Token, id+stage, entry.Fields.Revision, patch, "local"); err != nil {
				t.Fatal(err)
			}
			return
		}
		t.Fatalf("no record links to %s", id)
	}
	setStage("song-a", "mixing")
	setStage("song-b", "writing")
	expect("set", "song-a", "mixing")
	expect("set", "song-b", "writing")
	expect("not set", "song-c", "")
	setStage("song-a", "mastering")
	expect("changed", "song-a", "mastering")
	for _, id := range []string{s.studio.ID, s.home.ID, plain.ID, "nowhere", ""} {
		expect("no song of a Base", id, "")
	}

	// In the Trash, and back.
	setStatus := func(id string, status workspace.WorkspaceStatus) {
		t.Helper()
		song, err := s.store.Get(id)
		if err != nil {
			t.Fatal(err)
		}
		song.Status = status
		if err := s.store.Save(song); err != nil {
			t.Fatal(err)
		}
	}
	setStatus("song-b", workspace.StatusTrashed)
	expect("in the Trash", "song-b", "")
	setStatus("song-b", workspace.StatusActive)
	expect("restored", "song-b", "writing")

	// A song taken out of its Base keeps its record there, which tells nothing.
	home, err := s.store.Get(s.home.ID)
	if err != nil {
		t.Fatal(err)
	}
	disconnect, err := s.programs.ReviewDisconnect(home.ID, "song-b", home.GetAssistantProgramState().StateRevision)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.programs.CommitDisconnect(home.ID, disconnect.Token, "once"); err != nil {
		t.Fatal(err)
	}
	expect("out of its Base", "song-b", "")
	expect("its neighbor", "song-a", "mastering")

	// A library that cannot be read leaves the stage out.
	if home, err = s.store.Get(s.home.ID); err != nil {
		t.Fatal(err)
	}
	state := home.GetAssistantProgramState()
	state.ProjectLibrary = []byte(`{"schema_version":99}`)
	home.SetAssistantProgramState(state)
	if err := s.store.Save(home); err != nil {
		t.Fatal(err)
	}
	expect("the library is broken", "song-a", "")
}

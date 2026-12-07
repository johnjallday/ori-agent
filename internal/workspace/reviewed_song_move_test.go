package workspace

import "testing"

func TestReviewedSongMoveRefusesChangedWorkOrDestination(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(song, group *Workspace)
	}{
		{"matching", nil}, {"running ticket", func(s, g *Workspace) { s.Tasks = []Task{{Status: TaskStatusInProgress}} }},
		{"waiting ticket", func(s, g *Workspace) { s.Tasks = []Task{{Status: TaskStatusWaitingForChoice}} }},
		{"placed meanwhile", func(s, g *Workspace) { s.ParentID = g.ID }}, {"edited meanwhile", func(s, g *Workspace) { s.Version++ }},
		{"changed link", func(s, g *Workspace) { s.AssistantProjectLink.StateRevision++ }},
		{"foreign group", func(s, g *Workspace) { g.OwnerUserID = "other" }}, {"group left Home", func(s, g *Workspace) { g.ParentID = "" }},
		{"renamed group", func(s, g *Workspace) { g.Name = "Replacement" }}, {"trashed group", func(s, g *Workspace) { g.Status = StatusTrashed }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := &Workspace{ID: "home", Kind: "group", OwnerUserID: "owner", AssistantProgramState: &AssistantProgramState{}}
			group := &Workspace{ID: "group", Kind: "group", OwnerUserID: "owner", ParentID: home.ID, Name: "Albums"}
			song := &Workspace{ID: "song", OwnerUserID: "owner", ParentID: home.ID, Version: 3, AssistantProjectLink: &AssistantProjectLink{ID: AssistantProjectLinkID(home.ID, "song"), StateRevision: 4, StationWorkspaceID: home.ID}}
			review := ReviewedSongMove{Home: home.ID, Owner: "owner", Group: group.ID, GroupName: group.Name, Song: song.ID, Link: song.AssistantProjectLink.ID, LinkRevision: 4, Version: 3}
			if tc.change != nil {
				tc.change(song, group)
			}
			if got := review.permits(LookupInWorkspaceMap(map[string]*Workspace{home.ID: home, group.ID: group, song.ID: song}), song, group.ID); got != (tc.change == nil) {
				t.Fatalf("permits = %v", got)
			}
		})
	}
}

package workspacesurfacehttp

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// fillHomes is the workspace store behind the fixture page: its workspace is
// a Base.
type fillHomes struct{ home *workspace.Workspace }

func (s fillHomes) Get(id string) (*workspace.Workspace, error) {
	if s.home != nil && id == s.home.ID {
		return s.home, nil
	}
	return nil, errors.New("not found")
}

// fillReader is a Base whose filling stands as it is told.
type fillReader struct {
	fill  workspacedashboard.HomeFill
	reads int
}

func (r *fillReader) Projects(context.Context, *workspace.Workspace, workspacedashboard.HomePage) (workspacedashboard.HomeProjectsPage, error) {
	return workspacedashboard.HomeProjectsPage{Initialized: true}, nil
}

func (r *fillReader) SheetRows(context.Context, *workspace.Workspace, workspacedashboard.HomePage) (workspacedashboard.HomeSheetPage, error) {
	return workspacedashboard.HomeSheetPage{Initialized: true}, nil
}

func (r *fillReader) Labels(context.Context, *workspace.Workspace, workspacedashboard.HomePage) (workspacedashboard.HomeLabelsPage, error) {
	return workspacedashboard.HomeLabelsPage{Initialized: true}, nil
}

func (r *fillReader) HasProject(context.Context, *workspace.Workspace, string) (bool, error) {
	return false, nil
}

func (r *fillReader) Fill(context.Context, *workspace.Workspace) (workspacedashboard.HomeFill, error) {
	r.reads++
	return r.fill, nil
}

// fillScreens are the screens the next fillPageFixture declares.
var fillScreens []string

// fillPageFixture registers a fixture page that declared the given groups (and
// fillScreens), served by Ori's own dashboard runtime over a Base.
func fillPageFixture(t *testing.T, groups ...string) (*prototypeHTTPFixture, *fillReader) {
	t.Helper()
	fixture := newPrototypeHTTPFixture(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	home := &workspace.Workspace{ID: fixture.workspaceID, Name: "Music Production", Kind: "group"}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"},
	})
	reader := &fillReader{}
	runtime := workspacedashboard.NewRuntime(fillHomes{home: home}, nil, nil)
	runtime.SetHomeReader(reader)
	ids, operations := workspacedashboard.OperationsForGroups(groups)
	screenIDs, screenOperations := workspacedashboard.OperationsForScreens(fillScreens)
	ids = append(ids, screenIDs...)
	for id, operation := range screenOperations {
		operations[id] = operation
	}
	err := fixture.registry.RegisterTrusted(workspacesurface.Registration{
		Owner: workspacesurface.Owner{Kind: workspacesurface.OwnerPlugin, ID: "dashboard-demo", Version: "0.1.0", Generation: 4, ProtocolMin: 1, ProtocolMax: 1},
		Capabilities: []workspacesurface.Capability{{
			ID: "dashboard", Version: 1, Display: workspacesurface.Display{Name: "Songs"},
			Surfaces: []workspacesurface.Surface{{
				ID: "main", Label: "Songs", Icon: workspacesurface.Icon{Kind: "host", Value: "grid"},
				Placement: workspacesurface.PlacementWorkspaceView, Modal: workspacesurface.Modal{Width: 1200, Height: 800},
				Polling: workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60}, OperationIDs: ids,
			}},
		}},
		Bindings: []workspacesurface.Binding{{
			CapabilityID: "dashboard", SurfaceID: "main", AssetRoot: root, AssetVersion: "plugin-v1",
			EntryAsset: "index.html", Operations: operations, Runtime: runtime,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler.attachments = attachmentSet{values: map[string]bool{fixture.workspaceID + "\x00" + pluginDashboardKey: true}}
	return fixture, reader
}

// A page that declared the filling reads it through the broker, in counts and
// fixed codes, for its own Base and nothing else; one that did not declare it
// is refused before anything is read.
func TestPluginDashboardReadsHowTheFillingStands(t *testing.T) {
	fixture, reader := fillPageFixture(t, workspacedashboard.GroupHomeProjects, workspacedashboard.GroupHomeSheet, workspacedashboard.GroupHomeFill)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	for _, test := range []struct {
		fill workspacedashboard.HomeFill
		want string
	}{
		{workspacedashboard.HomeFill{State: workspacedashboard.FillStateOffer, Rows: 7}, `{"state":"offer","rows":7}`},
		{workspacedashboard.HomeFill{State: workspacedashboard.FillStateRunning, Rows: 7}, `{"state":"running","rows":7}`},
		{workspacedashboard.HomeFill{State: workspacedashboard.FillStateNone, Last: &workspacedashboard.HomeFillLast{Rows: 7, Filled: 7}},
			`{"state":"none","last":{"rows":7,"filled":7,"empty":0,"unread":0}}`},
	} {
		reader.fill = test.fill
		code, _, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeFillStatus, `{}`)
		if code != http.StatusOK || !strings.Contains(body, `"output":`+test.want) {
			t.Fatalf("%+v = %d %s", test.fill, code, body)
		}
	}
	// The page cannot name a Base, a project or a page size.
	for _, input := range []string{`{"workspace_id":"workspace-foreign"}`, `{"id":"song-1"}`, `{"limit":1}`} {
		if code, refusal, _ := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeFillStatus, input); code != http.StatusBadRequest || refusal.Code != "input_invalid" {
			t.Fatalf("%s = %d %+v", input, code, refusal)
		}
	}
	if reader.reads != 3 {
		t.Fatalf("the filling was read %d times", reader.reads)
	}

	undeclared, other := fillPageFixture(t, workspacedashboard.GroupHomeProjects, workspacedashboard.GroupHomeSheet)
	session, _ = openFrame(t, undeclared, pluginDashboardKey)
	code, refusal, body := invokeDashboard(undeclared, session.Session, workspacedashboard.OpHomeFillStatus, `{}`)
	if code != http.StatusForbidden || refusal.Code != CodeDataGroupNotDeclared || strings.Contains(body, "output") || other.reads != 0 {
		t.Fatalf("undeclared = %d %s (%d reads)", code, body, other.reads)
	}
	// Nor can it ask for Ori's question about filling in.
	code, refusal, body = invokeDashboard(undeclared, session.Session, workspacedashboard.OpHomeFillShow, `{}`)
	if code != http.StatusForbidden || refusal.Code != CodeScreenNotDeclared || strings.Contains(body, "output") || other.reads != 0 {
		t.Fatalf("undeclared screen = %d %s", code, body)
	}
}

// A page that declared Ori's question asks for it with nothing and is told
// nothing but that Ori may show it; with nothing to ask, the fixed refusal.
func TestPluginDashboardAsksForTheFillQuestion(t *testing.T) {
	fillScreens = []string{workspacedashboard.ScreenHomeFill}
	t.Cleanup(func() { fillScreens = nil })
	fixture, reader := fillPageFixture(t, workspacedashboard.GroupHomeFill)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	reader.fill = workspacedashboard.HomeFill{State: workspacedashboard.FillStateOffer, Rows: 7}
	if code, _, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeFillShow, `{}`); code != http.StatusOK || !strings.Contains(body, `"output":{}`) {
		t.Fatalf("ask = %d %s", code, body)
	}
	if code, refusal, _ := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeFillShow, `{"allow":true}`); code != http.StatusBadRequest || refusal.Code != "input_invalid" {
		t.Fatalf("an answer in the ask = %d %+v", code, refusal)
	}
	reader.fill = workspacedashboard.HomeFill{State: workspacedashboard.FillStateNone}
	code, refusal, body := invokeDashboard(fixture, session.Session, workspacedashboard.OpHomeFillShow, `{}`)
	if code != http.StatusConflict || refusal.Code != workspacedashboard.CodeNothingToFill || strings.Contains(body, "output") {
		t.Fatalf("nothing to fill = %d %s", code, body)
	}
}

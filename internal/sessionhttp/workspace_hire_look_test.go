package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// hireLookEnv is a Blank workspace the name form made with nobody in it and
// two folders linked, a folder agent reading it the way the server does, and
// a page check that passes only for requests marked as Ori's own.
type hireLookEnv struct {
	h       *Handler
	service *folderagent.Service
	folders map[string]string
}

func newHireLookEnv(t *testing.T) *hireLookEnv {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	env := &hireLookEnv{h: h, folders: map[string]string{}}
	ws := &agentworkspace.Workspace{ID: "album", Name: "Album", OwnerUserID: "local", Status: agentworkspace.StatusActive}
	ws.SetTemplateProvenance(&agentworkspace.TemplateProvenance{TemplateID: blankWorkspaceTemplateID})
	ws.SetSharedData(manualWorkspaceKey, true)
	for _, name := range []string{"Ori Music Demo", "Stems"} {
		path := filepath.Join(t.TempDir(), name)
		if err := os.MkdirAll(path, 0o750); err != nil {
			t.Fatal(err)
		}
		env.folders[name] = path
		ws.DirectoryReferences = append(ws.DirectoryReferences, agentworkspace.DirectoryReference{
			ID: strings.ToLower(strings.ReplaceAll(name, " ", "-")), WorkspaceID: ws.ID, Name: name, Path: path})
	}
	if err := h.workspaceTaskStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	read := func(id string) *agentworkspace.Workspace {
		current, err := h.workspaceTaskStore.Get(id)
		if err != nil || current == nil {
			return nil
		}
		return current
	}
	dir := t.TempDir()
	records := folderagent.NewStore(func(id string) (string, error) { return filepath.Join(dir, id), nil })
	env.service = folderagent.NewService(folderagent.Deps{
		Store:   records,
		Tickets: createdLookTickets{},
		LinkedLead: func(owner, id string) (string, string, bool) {
			current := read(id)
			if current == nil || owner != "local" {
				return "", "", false
			}
			lead := current.EntryAgentName()
			return lead, current.Name, lead != ""
		},
		LinkedLinks: func(owner, id string) []string {
			current := read(id)
			if current == nil || owner != "local" {
				return nil
			}
			var out []string
			for _, ref := range current.DirectoryReferences {
				out = append(out, ref.ID)
			}
			return out
		},
		LinkedFolder: func(owner, id, link string) (string, string, bool) {
			current := read(id)
			if current == nil || owner != "local" {
				return "", "", false
			}
			ref, err := current.GetDirectoryReference(link)
			if err != nil {
				return "", "", false
			}
			info, err := os.Lstat(ref.Path)
			if err != nil {
				return ref.Path, "", true
			}
			// Once the record exists the look's own recheck sees another
			// folder, so it ends before any walk: this test is about what
			// starts, not what the look finds.
			if _, err := records.ReadAt(folderagent.RecordKey{WorkspaceID: id, Link: link}); err == nil {
				return ref.Path, "replaced", true
			}
			return ref.Path, directoryid.Witness(info), true
		},
	})
	h.SetFolderManagerService(env.service)
	h.SetHireLookCheck(func(r *http.Request) bool { return r.Header.Get("X-Test-Page") == "ori" })
	t.Cleanup(env.service.Wait)
	return env
}

func (e *hireLookEnv) hire(t *testing.T, body string, fromPage bool) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, "/api/workspaces/album/roles/manager", strings.NewReader(body))
	req.SetPathValue("workspaceID", "album")
	req.SetPathValue("roleID", "manager")
	req.Header.Set("Content-Type", "application/json")
	if fromPage {
		req.Header.Set("X-Test-Page", "ori")
	}
	w := httptest.NewRecorder()
	e.h.PutWorkspaceRole(w, req)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func (e *hireLookEnv) records() []string {
	var out []string
	for _, link := range []string{"ori-music-demo", "stems"} {
		if rec, err := e.service.RecordAt("local", folderagent.RecordKey{WorkspaceID: "album", Link: link}); err == nil {
			out = append(out, link+":"+rec.StartedBy+":"+rec.AgentName)
		}
	}
	return out
}

func (e *hireLookEnv) payload(t *testing.T) map[string]any {
	t.Helper()
	ws, err := e.h.workspaceTaskStore.Get("album")
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]any{}
	e.h.addLinkedLookOffer(out, ws)
	return out
}

func offerNames(value any) []string {
	folders, _ := value.([]folderagent.UnlookedFolder)
	var out []string
	for _, f := range folders {
		out = append(out, f.Name)
	}
	return out
}

// PRD 1, 2, 6, 11: before the hire the workspace says which folders a hire
// would look at; a hire from Ori's page that asks starts the look at each.
func TestPutWorkspaceRole_AHireFromOrisPageStartsTheLookAtEachLinkedFolder(t *testing.T) {
	env := newHireLookEnv(t)
	before := env.payload(t)
	if got := offerNames(before["hire_look"]); strings.Join(got, ",") != "Ori Music Demo,Stems" || before["look_around"] != nil {
		t.Fatalf("before the hire = %+v", before)
	}
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","look":true}`, true)
	if code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	if out["looks_started"] != float64(2) {
		t.Fatalf("response = %v", out)
	}
	if got := env.records(); strings.Join(got, ",") != "ori-music-demo:hire:Album Manager,stems:hire:Album Manager" {
		t.Fatalf("records = %v", got)
	}
	// After the hire nobody is offered a look: both folders have one.
	if after := env.payload(t); after["hire_look"] != nil || after["look_around"] != nil {
		t.Fatalf("after the hire = %+v", after)
	}
}

func TestPutWorkspaceRole_ReviewedSoloRequiresASeparateLook(t *testing.T) {
	env := newHireLookEnv(t)
	ws, err := env.h.workspaceTaskStore.Get("album")
	if err != nil {
		t.Fatal(err)
	}
	ws.SetSharedData(creationOperationIDKey, "e93229f1-7730-43b2-9009-d9e992d9ef20")
	if err := env.h.workspaceTaskStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	if env.payload(t)["hire_look"] != nil {
		t.Fatal("offered a combined hire and look")
	}
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","look":true}`, true)
	if code != http.StatusOK || len(env.records()) != 0 || len(offerNames(env.payload(t)["look_around"])) != 2 {
		t.Fatalf("expected only the hire and a separate offer: %d %v", code, out)
	}
}

// PRD 10: a request from outside Ori's page that asks for the look fills the
// role and starts nothing; the Map then offers Look around (PRD 19).
func TestPutWorkspaceRole_ALookAskedFromOutsideOrisPageFillsTheRoleOnly(t *testing.T) {
	env := newHireLookEnv(t)
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","look":true}`, false)
	if code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	ws, _ := env.h.workspaceTaskStore.Get("album")
	if ws.EntryAgentName() != "Album Manager" {
		t.Fatalf("lead = %q", ws.EntryAgentName())
	}
	if got := env.records(); len(got) != 0 {
		t.Fatalf("a look started: %v", got)
	}
	if got := offerNames(env.payload(t)["look_around"]); strings.Join(got, ",") != "Ori Music Demo,Stems" {
		t.Fatalf("look_around = %v", got)
	}
}

// PRD 9, 30: a hire that does not ask starts nothing (a page with no folder
// to look at sends no look field at all).
func TestPutWorkspaceRole_AHireThatDoesNotAskStartsNoLook(t *testing.T) {
	env := newHireLookEnv(t)
	if code, out := env.hire(t, `{"mode":"create","name":"Album Manager"}`, true); code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	if got := env.records(); len(got) != 0 {
		t.Fatalf("a look started: %v", got)
	}
}

// PRD 6: only a hire that gives the workspace a lead it did not have starts
// the look. One of the person's agents already there as the lead: the fill of
// the Manager role starts nothing.
func TestPutWorkspaceRole_AWorkspaceThatAlreadyHadALeadGetsNoLookFromAHire(t *testing.T) {
	env := newHireLookEnv(t)
	if err := env.h.agentStore.CreateAgent("Helper", nil); err != nil {
		t.Fatal(err)
	}
	if err := env.h.workspaceTaskStore.Update("album", func(ws *agentworkspace.Workspace) error {
		ws.AgentInstances = append(ws.AgentInstances, agentworkspace.AgentInstancesFromNames("Helper")[0])
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if after := env.payload(t); after["hire_look"] != nil {
		t.Fatalf("a led workspace promises a hire's look: %+v", after)
	}
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","look":true}`, true)
	if code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	if got := env.records(); len(got) != 0 {
		t.Fatalf("a look started: %v", got)
	}
}

// PRD 7: one of the person's agents put in the role starts the look too; the
// hire pressed again is refused and starts nothing more.
func TestPutWorkspaceRole_AssigningAnAgentStartsTheLookAndASecondPressDoesNot(t *testing.T) {
	env := newHireLookEnv(t)
	if err := env.h.agentStore.CreateAgent("Mine", nil); err != nil {
		t.Fatal(err)
	}
	code, out := env.hire(t, `{"mode":"assign","name":"Mine","look":true}`, true)
	if code != http.StatusOK {
		t.Fatalf("assign = %d %v", code, out)
	}
	if got := env.records(); strings.Join(got, ",") != "ori-music-demo:hire:Mine,stems:hire:Mine" {
		t.Fatalf("records = %v", got)
	}
	if code, _ := env.hire(t, `{"mode":"assign","name":"Mine","look":true}`, true); code != http.StatusConflict {
		t.Fatalf("second press = %d", code)
	}
	if got := env.records(); len(got) != 2 {
		t.Fatalf("records = %v", got)
	}
}

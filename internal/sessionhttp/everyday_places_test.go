package sessionhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// placeHiring offers every saved agent, as the folder hire card does.
type placeHiring struct{ h *Handler }

func (placeHiring) Models(context.Context) []folderagent.HireModel {
	return []folderagent.HireModel{{Provider: "codex", Model: "model-one", Default: true}}
}
func (p placeHiring) Agents(context.Context, string) (out []folderagent.HireAgent) {
	for _, name := range p.h.agentStore.ListAgents() {
		out = append(out, folderagent.HireAgent{Name: name})
	}
	return out
}
func (placeHiring) AgentExists(string) bool { return false }
func (placeHiring) Character(context.Context, string, folderlook.RootPolicy) string {
	return "otter-courier"
}

// placeTickets counts the first-look tickets.
type placeTickets struct {
	createdLookTickets
	mu     sync.Mutex
	opened []string
}

func (p *placeTickets) Open(id, title, agent string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.opened = append(p.opened, title+" · "+agent)
	return "t", nil
}

type placeAnchors struct {
	folderagent.Workspaces
	h *Handler
}

func (p placeAnchors) AnchorRoot(id string) (string, error) {
	ws, err := p.h.anchorStore().Get(id)
	if err != nil {
		return "", err
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil {
		return "", err
	}
	return ref.Path, nil
}
func (p placeAnchors) AnchorOwners([]string, string) map[string]folderagent.WorkspaceRef {
	return nil // no project in these folders has a workspace of its own
}
func (p placeAnchors) Route(id string) string { return "/workspaces/" + id }
func (p placeAnchors) Exists(id string) bool  { _, err := p.h.anchorStore().Get(id); return err == nil }

// placePins accepts every pin and writes none: these tests are about what
// starts. The real pin is in internal/server.
type placePins struct{}

func (placePins) Pin(string, string, bool) error             { return nil }
func (placePins) Release(string, string) error               { return nil }
func (placePins) PinEveryday(folderagent.EverydayLook) error { return nil }

type placeEnv struct {
	h       *Handler
	home    string
	hq      string
	roots   map[string]string
	tickets *placeTickets
	service *folderagent.Service
	deps    folderagent.Deps
}

func placesFixture(t *testing.T, paths ...string) *placeEnv {
	t.Helper()
	h, home := scanFixture(t, paths...)
	env := &placeEnv{h: h, home: home, hq: "hq", tickets: &placeTickets{}, roots: map[string]string{}}
	for key, name := range map[string]string{"documents": "Documents", "downloads": "Downloads", "desktop": "Desktop"} {
		env.roots[key] = filepath.Join(home, name)
	}
	env.deps = folderagent.Deps{
		Store:           folderagent.NewStore(h.workspaceStore.GetFolderPath),
		HomeRoot:        func() (string, error) { return home, nil },
		KnownFolderRoot: func(key string) (string, error) { return filepath.EvalSymlinks(env.roots[key]) },
		ActiveHQ: func(_ context.Context, owner string) string {
			if owner == userprofile.LocalUserID {
				return env.hq
			}
			return ""
		},
		Hiring: placeHiring{h: h}, Tickets: env.tickets, Workspaces: placeAnchors{h: h}, Pins: placePins{},
		LinkedLead: func(owner, id string) (string, string, bool) {
			ws, err := h.anchorStore().Get(id)
			if err != nil || ws.OwnerUserID != owner {
				return "", "", false
			}
			return ws.EntryAgentName(), ws.Name, ws.EntryAgentName() != ""
		},
	}
	env.service = folderagent.NewService(env.deps)
	h.SetFolderManagerService(env.service)
	h.SetEverydayLookCheck(func(_ *http.Request, owner string) bool { return owner == userprofile.LocalUserID })
	t.Cleanup(env.service.Wait)
	return env
}

type placeAnswer struct {
	Folders []everydayFolder
	Agents  []everydayAgent
}

func (e *placeEnv) ask(t *testing.T, req everydayRequest) placeAnswer {
	t.Helper()
	if req.HQ == "" {
		req.HQ = e.hq
	}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	w := everydayPost(e.h, string(body))
	var answer placeAnswer
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("%s: %d %s", req.Action, w.Code, w.Body)
	}
	return answer
}

func (e *placeEnv) review(t *testing.T) placeAnswer {
	t.Helper()
	return e.ask(t, everydayRequest{Action: "review"})
}

func (e *placeEnv) hire(t *testing.T, hires map[string]everydayHire) placeAnswer {
	t.Helper()
	return e.ask(t, everydayRequest{Action: "hire", Hires: hires})
}

// add adds places by name from a fresh scan and forgets the scan, as a restart
// does, so every later answer comes from the workspaces.
func (e *placeEnv) add(t *testing.T, names ...string) placeAnswer {
	t.Helper()
	got := everydayLookAcross(t, e.h)
	var rows []everydayFolder
	for _, name := range names {
		rows = append(rows, got.row(t, name))
	}
	addFound(t, e.h, got.Scan.Token, rows...)
	e.h.everydayScans = everydayScans{}
	return e.review(t)
}

func (a placeAnswer) row(t *testing.T, name string) everydayFolder {
	t.Helper()
	return rowNamed(t, a.Folders, name)
}

func (a placeAnswer) has(name string) bool {
	return slices.ContainsFunc(a.Folders, func(row everydayFolder) bool { return row.Name == name || row.Key == name })
}

func newManager(row everydayFolder) everydayHire {
	return everydayHire{WorkspaceID: row.WorkspaceID, Review: row.HireReview, Name: row.ManagerName, Character: row.Character, Brief: row.Brief}
}

func (e *placeEnv) agent(t *testing.T, name string, config store.CreateAgentConfig) *agent.Agent {
	t.Helper()
	if err := e.h.agentStore.CreateAgent(name, &config); err != nil {
		t.Fatal(err)
	}
	profile, ok := e.h.agentStore.GetAgent(name)
	if !ok {
		t.Fatalf("no agent %s", name)
	}
	return profile
}

func TestEverydayPlaceIsHiredForWithNoScanHeld(t *testing.T) {
	e := placesFixture(t, "Music/a.rpp", "Code/go.mod")
	answer := e.add(t, "Music", "Code", "documents")
	music := answer.row(t, "Music")
	if music.HireReview == "" || music.ManagerName != "Music Manager" || music.Brief != folderagent.WorkspaceManagerBrief("") || music.Character == "" || music.LookReview != "" || music.Existing != "" {
		t.Fatalf("the open role: %+v", music)
	}
	if documents := answer.row(t, "documents"); documents.ManagerName != "" || documents.Brief != "" || documents.HireReview == "" {
		t.Fatalf("Documents changed: %+v", documents)
	}
	hires := map[string]everydayHire{"documents": hireRequest(answer.row(t, "documents"), "Arthur"), music.Key: newManager(music)}
	choice := hires[music.Key]
	choice.Name, choice.Brief = "Maestro", "  Keep my songs\n in order.  "
	hires[music.Key] = choice
	before := len(e.h.agentStore.ListAgents())
	for attempt := range 2 {
		got := e.hire(t, hires)
		row := got.row(t, "Music")
		if row.Manager != "Maestro" || row.Hired != (attempt == 0) || row.HireReview != "" || row.LookReview == "" || row.Problem != "" || got.row(t, "documents").Manager != "Arthur" {
			t.Fatalf("attempt %d: %+v", attempt, got.Folders)
		}
		if got.row(t, "Code").HireReview == "" || len(e.h.agentStore.ListAgents()) != before+2 {
			t.Fatalf("attempt %d hired for an unticked role or twice: %v", attempt, e.h.agentStore.ListAgents())
		}
	}
	profile, _ := e.h.agentStore.GetAgent("Maestro")
	if !profile.WorkspaceManager.ManagesWorkspace(music.WorkspaceID) || !strings.Contains(profile.Settings.SystemPrompt, "Your purpose: Keep my songs in order. No file access is implied.") {
		t.Fatalf("the manager's profile: %+v %q", profile.WorkspaceManager, profile.Settings.SystemPrompt)
	}
	ws, err := e.h.anchorStore().Get(music.WorkspaceID)
	if err != nil || len(ws.AgentInstances) != 1 || ws.AgentInstances[0].RoleSource != workspace.RoleSourceCreated || ws.MCPBindings[0].Enabled || e.h.NeedsManagerSetup(ws) {
		t.Fatalf("the seat: %v %+v", err, ws)
	}
	if len(e.tickets.opened) != 0 {
		t.Fatalf("a hire opened tickets: %v", e.tickets.opened)
	}
	// Listed by a new scan as the same row.
	if row := everydayLookAcross(t, e.h).row(t, "Music"); row.Key != music.Key || row.Manager != "Maestro" || row.LookReview == "" {
		t.Fatalf("the scan's row: %+v", row)
	}
}

func TestEverydayPlaceTakesAnAgentThePersonHas(t *testing.T) {
	e := placesFixture(t, "Taxes/go.mod", "Code/go.mod")
	e.agent(t, "Penny", store.CreateAgentConfig{SystemPrompt: "Mine", Model: "own-model"})
	e.agent(t, "Taxes Manager", store.CreateAgentConfig{})
	e.agent(t, "Somebody's Own", store.CreateAgentConfig{WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: "elsewhere"}})
	answer := e.add(t, "Taxes", "Code")
	var offered []string
	for _, a := range answer.Agents {
		offered = append(offered, a.Name)
	}
	slices.Sort(offered)
	if !slices.Equal(offered, []string{"Penny", "Taxes Manager"}) {
		t.Fatalf("offered %v", offered)
	}
	taxes, code := answer.row(t, "Taxes"), answer.row(t, "Code")
	if taxes.Existing != "Taxes Manager" || taxes.ManagerName != "Taxes Manager 2" || code.Existing != "" {
		t.Fatalf("a saved agent of the folder's name: %+v", taxes)
	}
	before, _ := json.Marshal(mustAgent(t, e.h, "Penny"))
	existing := func(row everydayFolder, name string) everydayHire {
		return everydayHire{WorkspaceID: row.WorkspaceID, Review: row.HireReview, Existing: name}
	}
	// Another workspace's own manager, and one that is not there.
	for _, name := range []string{"Somebody's Own", "Nobody"} {
		if row := e.hire(t, map[string]everydayHire{code.Key: existing(code, name)}).row(t, "Code"); row.HireProblem != hireAgentGone || row.Manager != "" || row.HireReview == "" {
			t.Fatalf("%s: %+v", name, row)
		}
	}
	got := e.hire(t, map[string]everydayHire{taxes.Key: existing(taxes, "Penny"), code.Key: existing(code, "Penny")})
	for _, name := range []string{"Taxes", "Code"} {
		row := got.row(t, name)
		if row.Manager != "Penny" || !row.Hired || row.Problem != "" || row.LookReview == "" {
			t.Fatalf("%s: %+v", name, row)
		}
		ws, err := e.h.anchorStore().Get(row.WorkspaceID)
		if err != nil || ws.AgentInstances[0].RoleSource != workspace.RoleSourceAssigned {
			t.Fatalf("%s seat: %v", name, err)
		}
	}
	if after, _ := json.Marshal(mustAgent(t, e.h, "Penny")); string(after) != string(before) {
		t.Fatalf("the agent changed:\n%s\n%s", before, after)
	}
	// The same agent seated in a workspace Quick setup did not make proves nothing.
	if err := e.h.workspaceStore.Update(taxes.WorkspaceID, func(ws *workspace.Workspace) error {
		ws.SharedData[everydayRootKey] = "another identity"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if e.review(t).has("Taxes") {
		t.Fatal("a workspace that fails the rule is still a place")
	}
	if _, ok := e.h.foundLook(userprofile.LocalUserID, "hq", taxes.WorkspaceID); ok {
		t.Fatal("and still has a look")
	}
}

func mustAgent(t *testing.T, h *Handler, name string) *agent.Agent {
	t.Helper()
	profile, ok := h.agentStore.GetAgent(name)
	if !ok {
		t.Fatalf("no agent %s", name)
	}
	return profile
}

func TestEverydayPlaceNamesAreAcceptedByTheHire(t *testing.T) {
	long := strings.Repeat("long name ", 20) + "end"
	e := placesFixture(t, "Songs/a.rpp", "Documents/Songs/b.rpp", long+"/go.mod", "a:b\\c/go.mod", "음악/go.mod")
	e.agent(t, "songs manager", store.CreateAgentConfig{WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: "elsewhere"}})
	got := everydayLookAcross(t, e.h)
	addFound(t, e.h, got.Scan.Token, got.Folders[3:]...)
	answer := e.review(t)
	hires, faces := map[string]everydayHire{}, 0
	for _, row := range answer.Folders[3:] {
		if n := utf8.RuneCountInString(row.ManagerName); n == 0 || n > folderagent.AgentNameMaxRunes || !strings.Contains(row.ManagerName, " Manager") {
			t.Errorf("%q opens on %q", row.Name, row.ManagerName)
		}
		hires[row.Key] = newManager(row)
		faces++
	}
	if faces != 5 {
		t.Fatalf("%d roles", faces)
	}
	for _, row := range e.hire(t, hires).Folders[3:] {
		if !row.Hired || row.HireProblem != "" {
			t.Errorf("%s: %+v", row.Name, row)
		}
	}
}

func TestEverydayPlaceBadChoicesAreThatRolesAlone(t *testing.T) {
	e := placesFixture(t, "Music/a.rpp", "Code/go.mod", "Moved/go.mod")
	answer := e.add(t, "Music", "Code", "Moved", "documents")
	music, code, moved := answer.row(t, "Music"), answer.row(t, "Code"), answer.row(t, "Moved")
	path := filepath.Join(e.home, "Moved")
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	if e.review(t).has("Moved") {
		t.Fatal("a replaced folder's role is still offered")
	}
	for what, change := range map[string]func(*everydayHire){
		"no brief":   func(c *everydayHire) { c.Brief = "  " },
		"long brief": func(c *everydayHire) { c.Brief = strings.Repeat("a", 301) },
		"bad name":   func(c *everydayHire) { c.Name = "a/b" },
		"bad face":   func(c *everydayHire) { c.Character = "nobody" },
	} {
		choice := newManager(code)
		change(&choice)
		if row := e.hire(t, map[string]everydayHire{code.Key: choice}).row(t, "Code"); row.HireProblem == "" || row.Manager != "" || row.HireReview != code.HireReview {
			t.Fatalf("%s: %+v", what, row)
		}
	}
	// Another workspace's review, one bad name, one folder replaced, one key
	// nobody made; the rest of the press stands.
	bad := newManager(code)
	bad.Name = "a/b"
	invented := "found-" + strings.Repeat("0", 24)
	got := e.hire(t, map[string]everydayHire{
		"documents": hireRequest(answer.row(t, "documents"), "Arthur"), music.Key: newManager(music),
		code.Key: bad, moved.Key: newManager(moved), invented: newManager(music),
	})
	if got.row(t, "Music").Manager != "Music Manager" || got.row(t, "documents").Manager != "Arthur" || got.row(t, "Code").HireProblem == "" || got.row(t, invented).HireProblem == "" {
		t.Fatalf("partial: %+v", got.Folders)
	}
	if row := got.row(t, moved.Key); !strings.Contains(row.HireProblem, "Look again") || row.Manager != "" {
		t.Fatalf("moved: %+v", row)
	}
	crossed := newManager(code)
	crossed.Review = music.HireReview
	if row := e.hire(t, map[string]everydayHire{code.Key: crossed}).row(t, "Code"); row.HireProblem == "" || row.Manager != "" {
		t.Fatalf("another workspace's review: %+v", row)
	}
	// One of the three still blocks the whole press before a write.
	desktop := e.add(t, "desktop").row(t, "desktop")
	if got := e.hire(t, map[string]everydayHire{"desktop": hireRequest(desktop, "a/b"), code.Key: newManager(code)}); got.row(t, "Code").Manager != "" || got.row(t, "desktop").HireProblem == "" {
		t.Fatalf("the three's rule changed: %+v", got.Folders)
	}
	body := func(choice string) string {
		return `{"hq":"hq","action":"hire","hires":{` + choice + `}}`
	}
	fields := `"workspace_id":"` + code.WorkspaceID + `","review":"` + code.HireReview + `"`
	for _, refused := range []string{
		body(`"` + filepath.Join(e.home, "Code") + `":{` + fields + `,"name":"A"}`),
		body(`"` + code.Key + `":{` + fields + `,"name":"A","path":"/"}`),
		body(`"` + code.Key + `":{` + fields + `,"name":"A","existing":"B"}`),
		body(`"documents":{` + fields + `,"existing":"B"}`),
		body(`"documents":{` + fields + `,"name":"A","brief":"B"}`),
		`{"hq":"hq","action":"review"` + strings.Repeat(" ", everydayBodyMax) + `}`,
	} {
		if everydayPost(e.h, refused).Code != http.StatusBadRequest {
			t.Errorf("accepted %.120s", refused)
		}
	}
}

func TestEverydayPlaceInterruptedHireIsFinishedOnRetry(t *testing.T) {
	e := placesFixture(t, "Music/a.rpp")
	music := e.add(t, "Music").row(t, "Music")
	before := len(e.h.agentStore.ListAgents())
	creator := e.h.agentStore.(store.StaffingProfileCreator)
	if _, err := creator.CreateStaffingProfile(t.Context(), "Maestro", &store.CreateAgentConfig{Description: "Keep my songs.", WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: music.WorkspaceID, EverydayReview: music.HireReview}}); err != nil {
		t.Fatal(err)
	}
	if again := e.review(t).row(t, "Music"); again.ManagerName != "Maestro" || again.Brief != "Keep my songs." {
		t.Fatalf("the card opens on %+v", again)
	}
	if row := e.hire(t, map[string]everydayHire{music.Key: newManager(music)}).row(t, "Music"); row.Manager != "Maestro" || len(e.h.agentStore.ListAgents()) != before+1 {
		t.Fatalf("retry: %+v", row)
	}
	// And one that fails at the seat leaves nothing behind.
	e = placesFixture(t, "Music/a.rpp")
	music = e.add(t, "Music").row(t, "Music")
	e.h.workspaceTaskStore = &failedHireStore{SyncStore: e.h.workspaceTaskStore.(*workspace.SyncStore), failID: music.WorkspaceID}
	hires := map[string]everydayHire{music.Key: newManager(music)}
	if row := e.hire(t, hires).row(t, "Music"); row.HireProblem == "" || row.Manager != "" || row.HireReview == "" {
		t.Fatalf("failed seat: %+v", row)
	}
	assertAgentAbsent(t, e.h, "Music Manager")
	if row := e.hire(t, hires).row(t, "Music"); !row.Hired {
		t.Fatalf("after the failure: %+v", row)
	}
}

// One of the three whose folder has since moved is not a found place: its
// workspace was made from its own key.
func TestEverydayMovedKnownFolderIsNeverAFoundPlace(t *testing.T) {
	e := placesFixture(t, "Elsewhere/", "Music/a.rpp")
	answer := e.add(t, "documents", "Music")
	documents := answer.row(t, "documents")
	e.hire(t, map[string]everydayHire{"documents": hireRequest(documents, "Arthur")})
	e.roots["documents"] = filepath.Join(e.home, "Elsewhere")
	if policy := e.service.KnownRootPolicy(documents.Path); policy != folderlook.RootOrdinary {
		t.Fatalf("policy %v", policy)
	}
	if got := e.review(t); len(got.Folders) != 4 {
		t.Fatalf("listed as a place: %+v", got.Folders)
	}
	if _, ok := e.h.foundLook(userprofile.LocalUserID, "hq", documents.WorkspaceID); ok {
		t.Fatal("offered the ordinary look")
	}
	if code := e.look(t, documents.WorkspaceID, "Arthur", "everyday:"+strings.Repeat("a", 64)); code != http.StatusConflict || len(e.tickets.opened) != 0 {
		t.Fatalf("a look started: %d %v", code, e.tickets.opened)
	}
	// And the start refuses it whatever the caller says.
	look, ok := e.h.everydayLook(userprofile.LocalUserID, documents.WorkspaceID)
	if !ok || e.service.StartEverydayLook(t.Context(), look) == nil || len(e.tickets.opened) != 0 {
		t.Fatal("the refusal for a lost known folder is gone")
	}
	// Another HQ made the place: connected, with no role and no look.
	e.hq = "other"
	got := e.ask(t, everydayRequest{Action: "review"})
	if len(got.Folders) != 3 {
		t.Fatalf("another HQ's places: %+v", got.Folders)
	}
	if row := e.h.foundFolder(everydayPlace{path: filepath.Join(e.home, "Music"), identity: answer.row(t, "Music").identity}, folderpath.RootGuards{}, userprofile.LocalUserID, "other", ""); row.HireReview != "" {
		t.Fatalf("another HQ's role: %+v", row)
	}
}

func (e *placeEnv) look(t *testing.T, id, agentName, link string) int {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"agent": agentName, "link": link})
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(body)))
	r.Header.Set("Content-Type", "application/json")
	e.h.handleFolderManagerLook(w, r, id)
	return w.Code
}

func (e *placeEnv) draft(id string) (int, string) {
	w := httptest.NewRecorder()
	e.h.handleFolderManagerDraft(w, httptest.NewRequest(http.MethodGet, "/", nil), id)
	var draft map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &draft)
	return w.Code, draft["look_link"]
}

func TestEverydayPlaceLookStartsOnceOnItsOwnPress(t *testing.T) {
	e := placesFixture(t, "Music/a.rpp", "Taxes/go.mod", "Moved/go.mod")
	e.agent(t, "Penny", store.CreateAgentConfig{})
	answer := e.add(t, "Music", "Taxes", "Moved")
	music, taxes, moved := answer.row(t, "Music"), answer.row(t, "Taxes"), answer.row(t, "Moved")
	if code, link := e.draft(music.WorkspaceID); link != "" {
		t.Fatalf("a look before a manager: %d %s", code, link)
	}
	got := e.hire(t, map[string]everydayHire{music.Key: newManager(music), moved.Key: newManager(moved),
		taxes.Key: {WorkspaceID: taxes.WorkspaceID, Review: taxes.HireReview, Existing: "Penny"}})
	for _, name := range []string{"Music", "Taxes"} {
		row := got.row(t, name)
		code, link := e.draft(row.WorkspaceID)
		if row.LookReview == "" || code != 200 || link != row.LookReview {
			t.Fatalf("%s: the page offers %d %q, the card %q", name, code, link, row.LookReview)
		}
	}
	if len(e.tickets.opened) != 0 {
		t.Fatalf("tickets before a press: %v", e.tickets.opened)
	}
	music, taxes, moved = got.row(t, "Music"), got.row(t, "Taxes"), got.row(t, "Moved")
	// Another workspace's review, another agent, and a replaced folder.
	path := filepath.Join(e.home, "Moved")
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	for what, try := range map[string][3]string{
		"another review": {music.WorkspaceID, music.Manager, taxes.LookReview},
		"another agent":  {music.WorkspaceID, "Penny", music.LookReview},
		"replaced":       {moved.WorkspaceID, moved.Manager, moved.LookReview},
	} {
		if code := e.look(t, try[0], try[1], try[2]); code != http.StatusConflict || len(e.tickets.opened) != 0 {
			t.Fatalf("%s: %d %v", what, code, e.tickets.opened)
		}
	}
	if code := e.look(t, music.WorkspaceID, music.Manager, music.LookReview); code != 200 {
		t.Fatalf("Allow: %d", code)
	}
	if code := e.look(t, music.WorkspaceID, music.Manager, music.LookReview); code != http.StatusConflict {
		t.Fatalf("Allow twice: %d", code)
	}
	e.service.Wait()
	if !slices.Equal(e.tickets.opened, []string{"Look around Music · Music Manager"}) {
		t.Fatalf("tickets: %v", e.tickets.opened)
	}
	rec, err := e.service.Record(userprofile.LocalUserID, music.WorkspaceID)
	if err != nil || !rec.AsksPremise || rec.DocumentsLook != nil || rec.DesktopLook != nil {
		t.Fatalf("not the ordinary look: %v %+v", err, rec)
	}
	after := e.review(t)
	if row := after.row(t, "Music"); row.LookReview != "" || row.LookState == "" {
		t.Fatalf("a look that began: %+v", row)
	}
	if after.row(t, "Taxes").LookReview != taxes.LookReview {
		t.Fatal("the other place lost its offer")
	}
	// A connection the person switched on since is not offered.
	if err := e.h.anchorStore().Update(taxes.WorkspaceID, func(ws *workspace.Workspace) error { ws.MCPBindings[0].Enabled = true; return nil }); err != nil {
		t.Fatal(err)
	}
	if row := e.review(t).row(t, "Taxes"); row.LookReview != "" || row.LookState != "" {
		t.Fatalf("offered a look it refuses: %+v", row)
	}
}

func TestEverydayPlaceOpenRoleKeepsQuickSetupOnHome(t *testing.T) {
	e := placesFixture(t, "Music/a.rpp")
	answer := e.add(t, "Music", "documents")
	projection := func(id string) *session.Workspace {
		ws, err := e.h.workspaceStore.Get(id)
		if err != nil {
			t.Fatal(err)
		}
		out := session.ConvertAgentWorkspace(ws)
		out.QuickSetupOpenRole = true // an older read proves nothing
		e.h.hydrateWorkspaceMetadataInto(out)
		return out
	}
	music := answer.row(t, "Music")
	if p := projection(music.WorkspaceID); !p.QuickSetupOpenRole || p.EverydayFolder != "" || p.QuickSetupReadyFolder != "" {
		t.Fatalf("an open role: %+v", p)
	}
	if projection(answer.row(t, "documents").WorkspaceID).QuickSetupOpenRole {
		t.Fatal("the three keep their own rule")
	}
	e.hire(t, map[string]everydayHire{music.Key: newManager(music)})
	if projection(music.WorkspaceID).QuickSetupOpenRole {
		t.Fatal("a staffed place")
	}
}

// Every role the card can list goes in one press, with the longest brief.
func TestEverydayEveryListedRoleFitsOnePress(t *testing.T) {
	var paths []string
	for i := range everydayFound {
		paths = append(paths, fmt.Sprintf("Code %02d/go.mod", i))
	}
	e := placesFixture(t, paths...)
	got := everydayLookAcross(t, e.h)
	addFound(t, e.h, got.Scan.Token, got.Folders...)
	hires := map[string]everydayHire{}
	for _, row := range e.review(t).Folders {
		choice := newManager(row)
		if !row.found && row.Name == "" {
			choice = hireRequest(row, row.Key)
		} else {
			choice.Brief = strings.Repeat("界", 300)
		}
		choice.Provider, choice.Model = "codex", "model-one"
		hires[row.Key] = choice
	}
	if len(hires) != everydayFound+3 {
		t.Fatalf("%d roles", len(hires))
	}
	for _, row := range e.hire(t, hires).Folders {
		if !row.Hired {
			t.Fatalf("%s: %q", row.Name, row.HireProblem)
		}
	}
}

func TestEverydayManagerNames(t *testing.T) {
	for folder, want := range map[string]string{
		"Music": "Music Manager", `a/b\c:d`: "a b c d Manager", " \u202e ": "Folder Manager", "x\ny": "x y Manager", "\xff": "Folder Manager",
	} {
		if got := managerName(folder, ""); got != want {
			t.Errorf("%q: %q", folder, got)
		}
	}
	if got := managerName(strings.Repeat("界", 80), " 12"); utf8.RuneCountInString(got) != 60 || !strings.HasSuffix(got, "界 Manager 12") {
		t.Errorf("long: %q", got)
	}
}

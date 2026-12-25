package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// looksEnv holds every look until the test lets it go.
type looksEnv struct {
	*placeEnv
	folderagent.Setups
	places  *session.EverydayLookStore
	entered chan struct{}
	step    chan struct{}
	mu      sync.Mutex
	models  map[string]LookModel // by workspace; the zero one is no model
	points  map[string]LookPoint
	pinned  map[string]folderagent.EverydayLook
	asked   []string // workspaces whose look asked its model
	holds   map[string]string
	broken  map[string]bool // workspaces whose provider fails
	replies map[string]string
}

func (e *looksEnv) Readiness(context.Context, string) folderlook.Readiness {
	e.entered <- struct{}{}
	<-e.step
	return folderlook.Readiness{}
}
func (e *looksEnv) TokenBudget() int { return 0 }
func (e *looksEnv) Model(_ context.Context, id, _ string) (folderlook.Chat, folderlook.ModelRef, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if held, ok := e.holds[id]; ok && e.models[id].Pin != held {
		return nil, folderlook.ModelRef{}, errors.New("not the held model")
	}
	return func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		e.mu.Lock()
		defer e.mu.Unlock()
		e.asked = append(e.asked, id)
		if e.broken[id] {
			return nil, errors.New("provider down")
		}
		reply := e.replies[id]
		if reply == "" {
			reply = "What it is: songs."
		}
		return &llm.ChatResponse{Content: reply, FinishReason: llm.FinishReasonStop}, nil
	}, folderlook.ModelRef{Provider: "Fixture", Model: e.models[id].Model}, nil
}
func (e *looksEnv) Pin(string, string, bool) error { return nil }
func (e *looksEnv) Release(string, string) error   { return nil }
func (e *looksEnv) PinEveryday(look folderagent.EverydayLook) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.pinned[look.WorkspaceID] = look
	return nil
}

func (e *looksEnv) set(fn func()) { e.mu.Lock(); defer e.mu.Unlock(); fn() }

// restart is a new process over the same disk and database.
func (e *looksEnv) restart() {
	e.service = folderagent.NewService(e.deps)
	e.h.SetFolderManagerService(e.service)
	e.h.looks = everydayLooks{deps: e.h.looks.deps}
}

// looksFixture adds the named places, hires a manager for each and answers
// their workspaces by name.
func looksFixture(t *testing.T, names ...string) (*looksEnv, map[string]string) {
	t.Helper()
	var paths []string
	for _, name := range names {
		if strings.ToLower(name) != name {
			paths = append(paths, name+"/a.rpp")
		}
	}
	e := &looksEnv{placeEnv: placesFixture(t, paths...), entered: make(chan struct{}, 16), step: make(chan struct{}, 16),
		models: map[string]LookModel{}, pinned: map[string]folderagent.EverydayLook{}, holds: map[string]string{}, broken: map[string]bool{}}
	db, err := database.Open(t.Context(), &database.Config{Path: filepath.Join(t.TempDir(), "looks.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	e.places = session.NewEverydayLookStore(db)
	for _, hq := range []string{"hq", "other"} {
		if _, err := db.ExecContext(t.Context(), `INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at)
			VALUES(?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, hq, hq, userprofile.LocalUserID); err != nil {
			t.Fatal(err)
		}
	}
	reports := session.NewHybridStoreWithDB(db, 10).(session.TeamReportStore)
	e.deps.Setups, e.deps.Turns, e.deps.Pins = e, e, e
	e.deps.EverydayListing = func(_, id string) (folderagent.EverydayLook, bool) {
		e.mu.Lock()
		defer e.mu.Unlock()
		look, ok := e.pinned[id]
		return look, ok
	}
	e.h.SetEverydayLooks(EverydayLooks{
		Places: e.places, Reports: reports,
		Assistant: func(context.Context, string, string) string { return "Ada" },
		Model: func(id, _ string, _ bool) (LookModel, bool) {
			e.mu.Lock()
			defer e.mu.Unlock()
			return e.models[id], e.models[id].Pin != ""
		},
		Hold: func(id, pin string) func() {
			e.set(func() { e.holds[id] = pin })
			return func() { e.set(func() { delete(e.holds, id) }) }
		},
		Positions: func(context.Context, string) map[string]LookPoint { return e.points },
	})
	e.restart()
	t.Cleanup(func() { close(e.step); e.service.Wait() }) // a failed test holds no look
	answer := e.add(t, names...)
	hires := map[string]everydayHire{}
	for _, name := range names {
		row := answer.row(t, name)
		if row.Name == "" {
			hires[row.Key] = hireRequest(row, strings.ToUpper(name[:1])+name[1:]+" Lead")
		} else {
			hires[row.Key] = newManager(row)
		}
	}
	ids := map[string]string{}
	hired := e.hire(t, hires)
	for _, name := range names {
		row := hired.row(t, name)
		if !row.Hired {
			t.Fatalf("%s was not hired: %+v", name, row)
		}
		ids[name] = row.WorkspaceID
		e.models[row.WorkspaceID] = LookModel{Model: "model-one (Fixture)", Pin: "one"}
	}
	return e, ids
}

func (e *looksEnv) send(t *testing.T, req everydayRequest) (answer everydayLooksAnswer) {
	t.Helper()
	req.HQ = "hq"
	body, _ := json.Marshal(req)
	w := everydayPost(e.h, string(body))
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("%s: %d %s", req.Action, w.Code, w.Body)
	}
	return answer
}

func (e *looksEnv) looks(t *testing.T) everydayLooksAnswer {
	return e.send(t, everydayRequest{Action: "looks"})
}

// allow answers the question as offered, without the named places.
func (e *looksEnv) allow(t *testing.T, offer []everydayLookRow, without ...string) everydayLooksAnswer {
	return e.send(t, everydayRequest{Action: "look", Looks: choicesOf(offer, without...)})
}

func choicesOf(offer []everydayLookRow, without ...string) map[string]everydayLookChoice {
	choices := map[string]everydayLookChoice{}
	for _, row := range offer {
		if row.State == lookReady {
			choices[row.WorkspaceID] = everydayLookChoice{Review: row.Review, Model: row.ModelReview, Allow: !slices.Contains(without, row.Name)}
		}
	}
	return choices
}

func states(rows []everydayLookRow) string {
	var out []string
	for _, row := range rows {
		out = append(out, row.Name+"="+row.State)
	}
	return strings.Join(out, " ")
}

func (e *looksEnv) saved(t *testing.T, id string) *workspace.Workspace {
	t.Helper()
	ws, err := e.h.anchorStore().Get(id)
	if err != nil {
		t.Fatal(err)
	}
	return ws
}

func (e *looksEnv) opened() int {
	e.tickets.mu.Lock()
	defer e.tickets.mu.Unlock()
	return len(e.tickets.opened)
}

func (e *looksEnv) next(t *testing.T) {
	t.Helper()
	e.step <- struct{}{}
	e.arrive(t)
}

func (e *looksEnv) arrive(t *testing.T) {
	t.Helper()
	select {
	case <-e.entered:
	case <-time.After(10 * time.Second):
		t.Fatal("no look began")
	}
}

func TestEverydayLooksRunOneByOneInMapOrder(t *testing.T) {
	e, ids := looksFixture(t, "documents", "downloads", "desktop", "Code", "Music", "Notes")
	// Two rows on the Map, a little uneven; Notes was never placed.
	e.points = map[string]LookPoint{ids["Music"]: {X: 0, Y: 40}, ids["desktop"]: {X: 200, Y: 0}, ids["Code"]: {X: 400, Y: 60},
		ids["downloads"]: {X: 0, Y: 220}, ids["documents"]: {X: 200, Y: 200}}
	// Documents has a name to review and nothing to review it with.
	if err := os.Mkdir(filepath.Join(e.home, "Documents", "Taxes"), 0o750); err != nil {
		t.Fatal(err)
	}
	first := e.looks(t)
	if got := states(first.Offer); got != "Music=ready Desktop=ready Code=ready Downloads=ready Documents=ready Notes=ready" {
		t.Fatalf("question: %s", got)
	}
	for _, row := range first.Offer {
		if row.NoAI != (row.Name == "Desktop") || (row.Model == "") != row.NoAI || !row.Ticked || row.Review == "" || row.Manager == "" {
			t.Fatalf("question names it wrong: %+v", row)
		}
	}
	// Reading the question, or never answering it, starts and saves nothing.
	if places, err := e.places.Places(t.Context(), userprofile.LocalUserID, "hq"); err != nil || len(places) != 0 || e.opened() != 0 {
		t.Fatalf("before the press: %v %v %d", places, err, e.opened())
	}
	answer := e.allow(t, first.Offer, "Code")
	e.arrive(t)
	if !answer.Line.Running || answer.Ask || len(answer.Offer) != 0 {
		t.Fatalf("press: %+v", answer)
	}
	// The second of two presses, or one after a lost answer, is the same line.
	if again := e.allow(t, first.Offer); !again.Line.Running || again.Ask {
		t.Fatalf("second press: %+v", again)
	}
	if got := states(e.looks(t).Line.Places); got != "Music=looking Desktop=waiting Code=left_out Downloads=waiting Documents=waiting Notes=waiting" {
		t.Fatalf("first turn: %s", got)
	}
	if e.opened() != 1 || e.h.looksHQ(e.saved(t, ids["Notes"])) != "hq" || e.h.looksHQ(e.saved(t, ids["Code"])) != "" {
		t.Fatalf("%d tickets before the second turn", e.opened())
	}
	e.next(t) // Desktop
	stopped := e.send(t, everydayRequest{Action: "look_stop"})
	if got := states(stopped.Line.Places); !stopped.Line.Stopping || got != "Music=done Desktop=looking Code=left_out Downloads=not_looked Documents=not_looked Notes=not_looked" {
		t.Fatalf("stopping: %s", got)
	}
	e.step <- struct{}{}
	e.service.Wait()
	rest := e.looks(t)
	if rest.Line.Running || rest.Line.Pending != 3 || e.opened() != 2 {
		t.Fatalf("after the stop: %+v", rest.Line)
	}
	for _, row := range rest.Offer {
		if row.State == lookReady && row.Ticked != (row.Name != "Code") {
			t.Fatalf("a place left out comes back ticked: %+v", row)
		}
	}
	// A restart resumes nothing and still knows what may be looked at.
	e.restart()
	if after := e.looks(t); after.Line.Running || after.Line.Pending != 3 || e.opened() != 2 {
		t.Fatalf("after a restart: %+v", after.Line)
	}
	if got := e.send(t, everydayRequest{Action: "look_rest"}); !got.Line.Running {
		t.Fatalf("the rest: %+v", got.Line)
	}
	e.arrive(t)
	e.next(t)
	e.next(t)
	e.step <- struct{}{}
	e.service.Wait()
	last := e.looks(t).Line
	if got := states(last.Places); last.Running || last.Pending != 0 || got != "Music=done Desktop=done Code=left_out Downloads=done Documents=failed Notes=done" {
		t.Fatalf("at the end: %s", got)
	}
	if e.send(t, everydayRequest{Action: "look_rest"}).Line.Running || e.h.looked(userprofile.LocalUserID, ids["Code"]) {
		t.Fatal("the place left out was looked at")
	}
	want := []string{"Music Manager", "Desktop Lead", "Downloads Lead", "Documents Lead", "Notes Manager"}
	for i, title := range e.tickets.opened {
		if !strings.HasSuffix(title, want[i]) {
			t.Fatalf("order: %v", e.tickets.opened)
		}
	}
	if want := []string{ids["Music"], ids["downloads"], ids["Notes"]}; !slices.Equal(e.asked, want) {
		t.Fatalf("models asked for %v, want %v", e.asked, want)
	}
}

func TestEverydayLooksPassOverWhatChangedAndGoOnAfterAFailure(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music", "Notes", "Photos", "Work")
	delete(e.models, ids["Notes"])
	question := e.looks(t).Offer
	if got := states(question); got != "Code=ready Music=ready Notes=no_model Photos=ready Work=ready" {
		t.Fatalf("question: %s", got)
	}
	e.broken[ids["Code"]] = true
	e.allow(t, question)
	e.arrive(t)
	// While the first looks: one loses its model, one gets another, one's
	// manager goes.
	e.set(func() {
		delete(e.models, ids["Music"])
		e.models[ids["Photos"]] = LookModel{Model: "model-two (Fixture)", Pin: "two"}
	})
	work := e.saved(t, ids["Work"])
	work.AgentInstances[0].Name = "Somebody Else"
	if err := e.h.anchorStore().Save(work); err != nil {
		t.Fatal(err)
	}
	if err := e.h.workspaceStore.Save(work); err != nil {
		t.Fatal(err)
	}
	e.step <- struct{}{}
	e.service.Wait()
	line := e.looks(t).Line
	if got := states(line.Places); got != "Code=failed Music=no_model Photos=model_changed Work=changed" || line.Pending != 0 {
		t.Fatalf("line: %s", got)
	}
	if !strings.Contains(line.Places[0].Text, "Fixture returned an error") {
		t.Fatalf("the failed place does not say why: %q", line.Places[0].Text)
	}
	if e.opened() != 1 {
		t.Fatalf("a passed-over place has a ticket: %v", e.tickets.opened)
	}
	// Home keeps the way back to a place that was passed over, not one looked at.
	if e.h.looksHQ(e.saved(t, ids["Music"])) != "hq" || e.h.looksHQ(e.saved(t, ids["Code"])) != "" {
		t.Fatal("Home hides a place that was passed over, or shows one looked at")
	}
	// Only a new question covers the model it has now.
	if e.send(t, everydayRequest{Action: "look_rest"}).Line.Running {
		t.Fatal("the rest ran on an answer that no longer holds")
	}
	if got := states(e.looks(t).Offer); got != "Code=failed Music=no_model Notes=no_model Photos=ready" {
		t.Fatalf("next question: %s", got)
	}
}

func TestEverydayLooksRefuseAnythingTheQuestionDidNotSay(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music")
	offer := e.looks(t).Offer
	forged := func(change func(map[string]everydayLookChoice)) everydayLooksAnswer {
		choices := choicesOf(offer)
		change(choices)
		return e.send(t, everydayRequest{Action: "look", Looks: choices})
	}
	none := strings.Repeat("0", 64)
	for what, change := range map[string]func(map[string]everydayLookChoice){
		"another review": func(c map[string]everydayLookChoice) {
			c[ids["Music"]] = everydayLookChoice{Review: "everyday:" + none, Model: c[ids["Music"]].Model, Allow: true}
		},
		"another place's": func(c map[string]everydayLookChoice) { c[ids["Music"]] = c[ids["Code"]] },
		"no model named": func(c map[string]everydayLookChoice) {
			c[ids["Music"]] = everydayLookChoice{Review: c[ids["Music"]].Review, Allow: true}
		},
		"an invented one": func(c map[string]everydayLookChoice) { c["elsewhere"] = c[ids["Code"]] },
	} {
		if got := forged(change); !got.Ask || got.Line.Running || len(got.Offer) != 2 || e.opened() != 0 {
			t.Fatalf("%s: %+v", what, got)
		}
	}
	e.set(func() { e.models[ids["Music"]] = LookModel{Model: "model-two (Fixture)", Pin: "two"} })
	if got := e.allow(t, offer); !got.Ask || got.Offer[1].Model != "model-two (Fixture)" || e.opened() != 0 {
		t.Fatalf("a model changed since the question: %+v", got)
	}
	if places, _ := e.places.Places(t.Context(), userprofile.LocalUserID, "hq"); len(places) != 0 {
		t.Fatalf("a refused answer was saved: %+v", places)
	}
	review := `"` + ids["Code"] + `":{"review":"` + offer[0].Review + `","model":"` + offer[0].ModelReview + `"`
	for _, body := range []string{
		`{"hq":"hq","action":"look"}`,
		`{"hq":"hq","action":"look","looks":{}}`,
		`{"hq":"hq","action":"look","looks":{` + review + `}}}`, // nothing ticked
		`{"hq":"hq","action":"look","looks":{` + review + `,"allow":true,"path":"/"}}}`,
		`{"hq":"hq","action":"look","looks":{"` + ids["Code"] + `":{"review":"/etc","allow":true}}}`,
		`{"hq":"hq","action":"look_rest","looks":{` + review + `,"allow":true}}}`,
		`{"hq":"hq","action":"looks","scan":"x"}`,
	} {
		if w := everydayPost(e.h, body); w.Code != http.StatusBadRequest {
			t.Errorf("accepted %.80s: %d", body, w.Code)
		}
	}
	for _, action := range []string{"looks", "look_rest", "look_stop"} {
		if w := everydayPost(e.h, `{"hq":"other","action":"`+action+`"}`); w.Code != http.StatusForbidden {
			t.Errorf("another HQ's %s: %d", action, w.Code)
		}
	}
	e.h.SetEverydayLookCheck(func(*http.Request, string) bool { return false })
	if w := everydayPost(e.h, `{"hq":"hq","action":"looks"}`); w.Code != http.StatusForbidden || e.opened() != 0 {
		t.Fatalf("from another page: %d", w.Code)
	}
}

// A place's own press still works while a line runs: its look waits, and the
// line does not start it twice.
func TestEverydayLooksLeaveEachPlacesOwnPressAlone(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music", "Notes")
	offer := e.looks(t).Offer
	e.allow(t, offer, "Notes")
	e.arrive(t)
	for _, row := range offer[1:] {
		if code := e.look(t, row.WorkspaceID, row.Manager, row.Review); code != http.StatusOK {
			t.Fatalf("%s's own press: %d", row.Name, code)
		}
	}
	if got := states(e.looks(t).Line.Places); got != "Code=looking Music=waiting Notes=waiting" {
		t.Fatalf("held: %s", got)
	}
	// Your team's own row says it too.
	for name, waits := range map[string]bool{"Code": false, "Music": true, "Notes": true} {
		if state, waiting := e.h.lookState(userprofile.LocalUserID, ids[name]); state != "looking" || waiting != waits {
			t.Fatalf("%s: %s, waiting %v", name, state, waiting)
		}
	}
	e.step <- struct{}{}
	e.arrive(t)
	e.arrive(t) // the line is over, so both run together, as they always did
	e.step <- struct{}{}
	e.step <- struct{}{}
	e.service.Wait()
	if got := states(e.looks(t).Line.Places); got != "Code=done Music=done Notes=done" || e.opened() != 3 || e.h.looksHQ(e.saved(t, ids["Music"])) != "" {
		t.Fatalf("after: %s, %d tickets", got, e.opened())
	}
}

// Documents' own page reads its draft, and a held look is not a running one.
func TestEverydayLooksDocumentsOwnPageSaysItWaits(t *testing.T) {
	e, ids := looksFixture(t, "documents", "Music")
	id := ids["documents"]
	draft := func() (state string, waiting bool) {
		t.Helper()
		w := httptest.NewRecorder()
		if !e.h.everydayDocumentsDraft(w, e.saved(t, id)) {
			t.Fatal("no draft")
		}
		var got struct {
			State   string `json:"look_state"`
			Waiting bool   `json:"look_waiting"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		return got.State, got.Waiting
	}
	offer := e.looks(t).Offer
	e.allow(t, offer, "Documents")
	e.arrive(t)
	for _, row := range offer {
		if row.Documents != (row.WorkspaceID == id) {
			t.Fatalf("whose limits: %+v", row)
		}
		if row.WorkspaceID == id {
			if code := e.look(t, id, row.Manager, row.Review); code != http.StatusOK {
				t.Fatalf("own press: %d", code)
			}
		}
	}
	if state, waiting := draft(); state != "looking" || !waiting {
		t.Fatalf("held: %s, waiting %v", state, waiting)
	}
	e.next(t) // its turn
	if state, waiting := draft(); state != "looking" || waiting {
		t.Fatalf("its turn: %s, waiting %v", state, waiting)
	}
	e.step <- struct{}{}
	e.service.Wait()
	if state, waiting := draft(); state != "reported" || waiting {
		t.Fatalf("after the line: %s, waiting %v", state, waiting)
	}
}

func TestEverydayLooksTellPlacesOfOneNameApart(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music")
	rows := []everydayLookRow{{WorkspaceID: ids["Code"], Name: "Music"}, {WorkspaceID: ids["Music"], Name: "Music"}, {WorkspaceID: ids["Music"], Name: "Other"}}
	e.h.tellApart(rows)
	if rows[0].Folder != filepath.Join(e.home, "Code") || rows[1].Folder != filepath.Join(e.home, "Music") || rows[2].Folder != "" {
		t.Fatalf("folders: %+v", rows)
	}
}

func TestEverydayLooksEndWhenTheServerStops(t *testing.T) {
	e, _ := looksFixture(t, "Code", "Music")
	e.allow(t, e.looks(t).Offer)
	e.arrive(t)
	e.h.StopFolderScans()
	e.step <- struct{}{}
	e.service.Wait()
	if e.opened() != 1 {
		t.Fatalf("a look began while the server stopped: %v", e.tickets.opened)
	}
}

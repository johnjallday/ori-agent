package beeperhttp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/contactchange"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/vault"
	beeperstandin "github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-mac-contacts/standin"
)

// changeRoutes serves the routes of the changes over a stand-in Beeper, a
// stand-in address book and a real vault store.
type changeRoutes struct {
	*peopleRoutes
	book   *standin.AddressBook
	vaults *vault.Store
	logged *bytes.Buffer
	// what the routes of a change said, apart from every other answer
	changesSaid strings.Builder
}

func newChangeRoutes(t *testing.T) *changeRoutes {
	t.Helper()
	logged := &bytes.Buffer{}
	before := log.Writer()
	log.SetOutput(logged)
	t.Cleanup(func() { log.SetOutput(before) })
	stand, target, stop := standinTarget(t)
	h, vaults := newHandler(t, target)
	c := &changeRoutes{peopleRoutes: &peopleRoutes{t: t, stand: stand, h: h, stop: stop}, book: standin.New(), vaults: vaults, logged: logged}
	c.restart()
	c.connect()
	c.do("POST", "/api/contacts/people/read", "")
	c.do("POST", "/api/contacts/people/suggest", "")
	return c
}

// restart is what a restart of Ori leaves: the vault, and nothing in memory.
func (c *changeRoutes) restart() {
	h := c.h
	h.SetContactChanges(contactchange.NewService(h.service, maccontacts.NewStandInHost(c.book.Run, 300*time.Millisecond)))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/contacts/status", h.Status)
	mux.HandleFunc("GET /api/contacts/people", h.People)
	mux.HandleFunc("POST /api/contacts/people/read", h.ReadPeople)
	mux.HandleFunc("POST /api/contacts/people/suggest", h.SuggestClose)
	mux.HandleFunc("PUT /api/contacts/people/{key}", h.KeepClose)
	mux.HandleFunc("GET /api/contacts/changes", h.Changes)
	mux.HandleFunc("POST /api/contacts/changes/look", h.LookForChanges)
	mux.HandleFunc("POST /api/contacts/changes/allow", h.AllowContacts)
	mux.HandleFunc("GET /api/contacts/changes/review", h.ReviewChanges)
	mux.HandleFunc("POST /api/contacts/changes/{key}/not-now", h.ChangeNotNow)
	mux.HandleFunc("POST /api/contacts/changes/{key}/add", h.AddChange)
	mux.HandleFunc("POST /api/contacts/changes/{key}/undo", h.UndoChange)
	c.mux = mux
}

func newRecorder(mux http.Handler, method, path string) *httptest.ResponseRecorder {
	return newRecorderWith(mux, method, path, "")
}

func newRecorderWith(mux http.Handler, method, path, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(method, "http://localhost:8765"+path, strings.NewReader(body)))
	return rec
}

// change asks one of the routes that may name somebody.
func (c *changeRoutes) change(method, path string) (int, contactchange.Done) {
	c.t.Helper()
	rec := newRecorder(c.mux, method, path)
	c.changesSaid.WriteString(rec.Body.String())
	var done contactchange.Done
	if err := json.Unmarshal(rec.Body.Bytes(), &done); err != nil {
		c.t.Fatal(err)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		c.t.Fatal("an answer about a change may be stored")
	}
	return rec.Code, done
}

func (c *changeRoutes) review() contactchange.Done {
	c.t.Helper()
	_, review := c.change("GET", "/api/contacts/changes/review")
	return review
}

func (c *changeRoutes) press(key, what string) contactchange.Done {
	c.t.Helper()
	code, done := c.change("POST", "/api/contacts/changes/"+url.PathEscape(key)+"/"+what)
	if code != http.StatusOK {
		c.t.Fatalf("%s: %d", what, code)
	}
	return done
}

// line is the line as state and count. It goes through do, whose answers may
// name nobody.
func (c *changeRoutes) line(method, path string) string {
	c.t.Helper()
	code, body := c.do(method, path, "")
	if code != http.StatusOK {
		c.t.Fatalf("%d %v", code, body)
	}
	return fmt.Sprintf("%v %v", body["state"], body["count"])
}

func (c *changeRoutes) look() string {
	c.t.Helper()
	return c.line("POST", "/api/contacts/changes/look")
}

func (c *changeRoutes) mustLook(want string) {
	c.t.Helper()
	if got := c.look(); got != want {
		c.t.Fatalf("the line is %q, want %q", got, want)
	}
}

func find(cards []contactchange.Card, name string) contactchange.Card {
	for _, card := range cards {
		if card.Name == name {
			return card
		}
	}
	return contactchange.Card{}
}

func namesOf(cards []contactchange.Card) string {
	var out []string
	for _, card := range cards {
		out = append(out, card.Name)
	}
	slices.Sort(out)
	return strings.Join(out, ", ")
}

func (c *changeRoutes) pick(name string, keep bool) {
	c.t.Helper()
	_, list := c.do("GET", "/api/contacts/people", "")
	key := keyIn(list, "close", name)
	if key == "" {
		key = keyIn(list, "others", name)
	}
	c.do("PUT", "/api/contacts/people/"+key, fmt.Sprintf(`{"close":%v}`, keep))
}

func (c *changeRoutes) set(change func(*standin.State)) {
	c.t.Helper()
	if err := c.book.Set(change); err != nil {
		c.t.Fatal(err)
	}
}

func TestChanges_TheWholeWay(t *testing.T) {
	c := newChangeRoutes(t)
	c.set(func(s *standin.State) { s.Access = maccontacts.AccessNotAsked })
	before := c.book.State().Book

	c.mustLook("ask 0")
	if state := c.book.State(); state.Asked != 0 {
		t.Fatal("a look asked macOS")
	}
	if got := c.line("POST", "/api/contacts/changes/allow"); got != "ready 0" || c.book.State().Asked != 1 {
		t.Fatalf("%q after %d questions", got, c.book.State().Asked)
	}
	c.mustLook("ready 3")
	if got := c.line("GET", "/api/contacts/changes"); got != "ready 3" {
		t.Fatalf("the line is %q", got)
	}
	review := c.review()
	if got := namesOf(review.Changes); got != "Dana Kim, Omar Reyes, Priya Nair" || len(review.Added) != 0 {
		t.Fatalf("offered: %q", got)
	}
	// In the order of Keep close, the quietest first.
	if first, last := review.Changes[0].Name, review.Changes[2].Name; first != "Omar Reyes" || last != "Dana Kim" {
		t.Fatalf("%s is first, %s last", first, last)
	}
	dana := find(review.Changes, "Dana Kim")
	want := contactchange.Card{Key: dana.Key, Kind: maccontacts.KindNumber, Name: "Dana Kim", Number: "+15550199142", App: "WhatsApp", Account: "On My Mac"}
	if dana != want {
		t.Fatalf("the card is %#v", dana)
	}
	omar := find(review.Changes, "Omar Reyes")
	if omar.Kind != maccontacts.KindContact || omar.Account != "iCloud" {
		t.Fatalf("the card is %s for %s", omar.Kind, omar.Account)
	}

	// Add and Undo, for a number and for a new contact.
	for _, card := range []contactchange.Card{dana, omar} {
		done := c.press(card.Key, "add")
		if done.Outcome != contactchange.OutcomeAdded || done.Count != 2 || find(done.Added, card.Name).Key != card.Key {
			t.Fatalf("add: %s, %d left, %d added", done.Outcome, done.Count, len(done.Added))
		}
		if reflect.DeepEqual(c.book.State().Book, before) {
			t.Fatal("nothing was added")
		}
		if done = c.press(card.Key, "undo"); done.Outcome != contactchange.OutcomeRemoved || done.Count != 3 || len(done.Added) != 0 {
			t.Fatalf("undo: %s, %d left", done.Outcome, done.Count)
		}
		if !reflect.DeepEqual(c.book.State().Book, before) {
			t.Fatal("the address book is not as it was")
		}
		if again := c.press(card.Key, "undo"); again.Outcome != contactchange.OutcomeRemoved {
			t.Fatalf("undo again: %s", again.Outcome)
		}
		// It is offered again, under a key of its own: the old one adds nothing.
		if next := find(done.Changes, card.Name); next.Key == "" || next.Key == card.Key {
			t.Fatal("it is not offered again under a new key")
		}
		if code, _ := c.change("POST", "/api/contacts/changes/"+card.Key+"/add"); code != http.StatusNotFound {
			t.Fatalf("the old key: %d", code)
		}
	}
	writes := []string{"add-number +15550199142 card-dana", "remove-number +15550199142 card-dana", "add-contact +15550199145 card-made-1", "remove-contact card-made-1"}
	if got := c.book.State().Writes; !slices.Equal(got, writes) {
		t.Fatalf("writes: %q", got)
	}

	// Not now stays away after a look and a restart.
	priya := find(c.review().Changes, "Priya Nair")
	if done := c.press(priya.Key, "not-now"); done.Outcome != contactchange.OutcomePutAway || done.Count != 2 {
		t.Fatalf("not now: %s, %d left", done.Outcome, done.Count)
	}
	c.mustLook("ready 2")
	c.restart()
	c.mustLook("ready 2")
	if got := namesOf(c.review().Changes); got != "Dana Kim, Omar Reyes" {
		t.Fatalf("offered: %q", got)
	}

	// Switched off in System Settings.
	c.set(func(s *standin.State) { s.Access = maccontacts.AccessDenied })
	time.Sleep(10 * time.Millisecond)
	c.restart()
	c.mustLook("denied 0")

	// Disconnect forgets it all, and touches no contact.
	call(t, c.h.Disconnect, http.MethodDelete)
	c.set(func(s *standin.State) { s.Access = maccontacts.AccessAllowed })
	c.mustLook("none 0")
	kept, err := c.vaults.ReadContactChanges(t.Context(), "local")
	if err != nil || len(kept.NotNow)+len(kept.Made) != 0 {
		t.Fatalf("%v, something is still kept", err)
	}
	c.namesNobody()
}

// namesNobody checks every answer of the list's routes and of the line, and the
// log, for anything of the address book, and for any number.
func (c *changeRoutes) namesNobody() {
	c.t.Helper()
	for where, said := range map[string]string{"an answer": c.said.String(), "the log": c.logged.String()} {
		for _, never := range []string{beeperstandin.NumberMark, "019-91", "555 01", standin.BookMark, "On My Mac", "card-"} {
			if strings.Contains(said, never) {
				c.t.Errorf("%q is in %s", never, where)
			}
		}
	}
	for _, name := range []string{"Dana Kim", "Omar Reyes", "Priya Nair"} {
		if strings.Contains(c.logged.String(), name) {
			c.t.Errorf("%q is in the log", name)
		}
	}
	if said := c.changesSaid.String(); strings.Contains(said, standin.BookMark) || strings.Contains(said, "card-") || strings.Contains(said, "standin.test") {
		c.t.Error("an answer about a change says too much")
	}
}

func TestChanges_WhereOriStands(t *testing.T) {
	noHelper := "none 0" // only a Mac has a Contacts app to say this of
	if runtime.GOOS == "darwin" {
		noHelper = "no_helper 0"
	}
	for name, c := range map[string]struct {
		change func(*changeRoutes)
		want   string
	}{
		"refused":                  {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Access = maccontacts.AccessDenied }) }, "denied 0"},
		"restricted":               {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Access = maccontacts.AccessRestricted }) }, "restricted 0"},
		"crashed":                  {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultCrash }) }, "failed 0"},
		"slow":                     {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultSlow }) }, "failed 0"},
		"not understood":           {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultGarbage }) }, "failed 0"},
		"the book is not readable": {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultRead }) }, "failed 0"},
		"no contact list":          {func(c *changeRoutes) { c.stand.Set(func(b *beeperstandin.Beeper) { b.NoContacts = true }) }, "numbers 0"},
		"Beeper is closed":         {func(c *changeRoutes) { c.stop() }, "numbers 0"},
		"nobody has a number": {func(c *changeRoutes) {
			c.stand.Set(func(b *beeperstandin.Beeper) { b.Numbers = map[string]string{} })
		}, "ready 0"},
		"no helper": {func(c *changeRoutes) {
			c.h.SetContactChanges(contactchange.NewService(c.h.service, maccontacts.NewHost(false)))
		}, noHelper},
	} {
		t.Run(name, func(t *testing.T) {
			routes := newChangeRoutes(t)
			c.change(routes)
			routes.mustLook(c.want)
			if got := routes.line("GET", "/api/contacts/changes"); got != c.want {
				t.Fatalf("then the line is %q", got)
			}
			if review := routes.review(); len(review.Changes) != 0 {
				t.Fatal("a change is offered")
			}
			routes.namesNobody()
		})
	}
}

func TestChanges_WaitingForTheAnswer(t *testing.T) {
	c := newChangeRoutes(t)
	// The dialog stays up until this test has looked. An answer after a fixed
	// time would time the machine: a busy one looks after it.
	c.set(func(s *standin.State) {
		s.Access, s.Answer, s.AnswerAfter = maccontacts.AccessNotAsked, maccontacts.AccessDenied, time.Hour
	})
	answered := make(chan string)
	go func() {
		rec := newRecorder(c.mux, "POST", "/api/contacts/changes/allow")
		answered <- rec.Body.String()
	}()
	deadline := time.Now().Add(5 * time.Second)
	for c.book.State().Asked == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	c.mustLook("asking 0")
	c.set(func(s *standin.State) { s.AnswerAfter = 0 })
	if got := <-answered; !strings.Contains(got, `"denied"`) {
		t.Fatalf("answered %s", got)
	}
}

// What stops being true while Review is open.
func TestChanges_WhileReviewIsOpen(t *testing.T) {
	c := newChangeRoutes(t)
	c.mustLook("ready 3")
	review := c.review()
	omar := find(review.Changes, "Omar Reyes").Key
	c.pick("Omar Reyes", false)
	if got := namesOf(c.review().Changes); got != "Dana Kim, Priya Nair" {
		t.Fatalf("offered: %q", got)
	}
	for _, press := range []string{"add", "not-now"} {
		if code, _ := c.change("POST", "/api/contacts/changes/"+omar+"/"+press); code != http.StatusNotFound {
			t.Fatalf("%s for somebody not in Keep close: %d", press, code)
		}
	}
	// An account that is not read any more.
	_, status := c.do("GET", "/api/contacts/status", "")
	for _, account := range status["accounts"].([]any) {
		if account := account.(map[string]any); account["name"] == "Signal" {
			callAt(t, c.h.Choose, http.MethodPut, "http://localhost:8765/", fmt.Sprintf(`{"accounts":[%q]}`, account["key"]))
		}
	}
	if got := namesOf(c.review().Changes); got != "" {
		t.Fatalf("offered: %q", got)
	}
	if len(c.book.State().Writes) != 0 {
		t.Fatal("something was written")
	}
}

func TestChanges_OnePersonOnTwoAppsIsOneChange(t *testing.T) {
	c := newChangeRoutes(t)
	_, list := c.do("GET", "/api/contacts/people", "")
	c.do("PUT", "/api/contacts/people/"+keyIn(list, "others", "Priya Nair"), `{"close":true}`)
	c.mustLook("ready 3")
}

// The address book is another one by the time of the press.
func TestAdd_WhatIsTrueNow(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	c.book.Edit("card-dana", func(card *maccontacts.Card) {
		card.Numbers = append(card.Numbers, maccontacts.Number{Label: "work", Value: "(555) 019-9142"})
	})
	done := c.press(dana, "add")
	if done.Outcome != contactchange.OutcomeChanged || done.Count != 2 || find(done.Changes, "Dana Kim").Key != "" || len(done.Added) != 0 {
		t.Fatalf("%s, %d left", done.Outcome, done.Count)
	}
	// Deleted meanwhile: what is offered now is a new contact.
	priya := find(done.Changes, "Priya Nair").Key
	c.set(func(s *standin.State) {
		s.Book.Cards = slices.DeleteFunc(s.Book.Cards, func(card maccontacts.Card) bool { return card.Person == "card-priya" })
	})
	done = c.press(priya, "add")
	if done.Outcome != contactchange.OutcomeChanged || find(done.Changes, "Priya Nair").Kind != maccontacts.KindContact {
		t.Fatalf("%s", done.Outcome)
	}
	if len(c.book.State().Writes) != 0 {
		t.Fatalf("writes: %q", c.book.State().Writes)
	}
}

func TestAdd_AtMostOnce(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	// Two tabs and a double press.
	var tabs sync.WaitGroup
	for range 6 {
		tabs.Go(func() {
			if rec := newRecorder(c.mux, "POST", "/api/contacts/changes/"+dana+"/add"); !strings.Contains(rec.Body.String(), `"outcome":"added"`) {
				t.Error(rec.Code)
			}
		})
	}
	tabs.Wait()
	c.look()
	c.press(dana, "add")
	c.restart()
	c.press(dana, "add")
	c.look()
	if done := c.press(dana, "add"); done.Outcome != contactchange.OutcomeAdded || done.Count != 2 {
		t.Fatalf("%s, %d left", done.Outcome, done.Count)
	}
	if got := c.book.State().Writes; len(got) != 1 {
		t.Fatalf("writes: %q", got)
	}
	// Undo works after a restart, with nothing but the key.
	if done := c.press(dana, "undo"); done.Outcome != contactchange.OutcomeRemoved || len(c.book.State().Writes) != 2 {
		t.Fatalf("undo: %s", done.Outcome)
	}
}

func TestAdd_WhenItDoesNotWork(t *testing.T) {
	for name, c := range map[string]struct {
		change func(*standin.State)
		want   contactchange.Outcome
		line   contactchange.State
		writes int
		again  string // the line at the next look
	}{
		"switched off":            {func(s *standin.State) { s.Access = maccontacts.AccessDenied }, contactchange.OutcomeNoAccess, contactchange.StateDenied, 0, "denied 0"},
		"a read-only account":     {func(s *standin.State) { s.ReadOnly = []string{standin.OnMac} }, contactchange.OutcomeRefused, contactchange.StateReady, 0, "ready 3"},
		"it says so and did not":  {func(s *standin.State) { s.Fault = standin.FaultSilent }, contactchange.OutcomeUnclear, contactchange.StateReady, 0, "ready 3"},
		"written, then no answer": {func(s *standin.State) { s.Fault = standin.FaultLost }, contactchange.OutcomeFound, contactchange.StateReady, 1, "ready 2"},
		"written, then not read":  {func(s *standin.State) { s.Fault = standin.FaultBlind }, contactchange.OutcomeUnclear, contactchange.StateFailed, 1, "failed 0"},
		"it crashed before":       {func(s *standin.State) { s.Fault = standin.FaultCrash }, contactchange.OutcomeUnclear, contactchange.StateFailed, 0, "failed 0"},
		"it never answered":       {func(s *standin.State) { s.Fault = standin.FaultSlow }, contactchange.OutcomeUnclear, contactchange.StateFailed, 0, "failed 0"},
	} {
		t.Run(name, func(t *testing.T) {
			routes := newChangeRoutes(t)
			routes.look()
			dana := find(routes.review().Changes, "Dana Kim").Key
			routes.set(c.change)
			done := routes.press(dana, "add")
			if done.Outcome != c.want || done.State != c.line || len(routes.book.State().Writes) != c.writes {
				t.Fatalf("%s, the line is %s, %d writes", done.Outcome, done.State, len(routes.book.State().Writes))
			}
			// Only a repeated press on what is unclear says so again. None writes.
			if done.Outcome == contactchange.OutcomeUnclear {
				if again := routes.press(dana, "add"); again.Outcome != contactchange.OutcomeUnclear {
					t.Fatalf("again: %s", again.Outcome)
				}
			}
			if len(routes.book.State().Writes) != c.writes {
				t.Fatal("it wrote again")
			}
			time.Sleep(10 * time.Millisecond)
			routes.restart()
			routes.mustLook(c.again)
			routes.namesNobody()
		})
	}
}

// Ori stopped between the write and its record of it.
func TestAdd_StoppedInTheMiddle(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	c.press(dana, "add")
	err := c.vaults.UpdateContactChanges(t.Context(), "local", func(kept *vault.ContactChanges) bool {
		kept.Made[0].State, kept.Made[0].Wrote = vault.ContactChangeWriting, nil
		return true
	})
	if err != nil {
		t.Fatal(err)
	}
	c.restart()
	if done := c.press(dana, "add"); done.Outcome != contactchange.OutcomeUnclear {
		t.Fatalf("before a look: %s", done.Outcome)
	}
	c.mustLook("ready 2")
	// It is there, and is not added again. A read does not tell who wrote it, so
	// Ori offers no Undo and removes nothing.
	if done := c.press(dana, "add"); done.Outcome != contactchange.OutcomeFound || len(done.Added) != 0 {
		t.Fatalf("after a look: %s, %d to undo", done.Outcome, len(done.Added))
	}
	if done := c.press(dana, "undo"); done.Outcome != contactchange.OutcomeChanged || len(c.book.State().Writes) != 1 {
		t.Fatalf("undo: %s, writes %q", done.Outcome, c.book.State().Writes)
	}
}

// The person added the number by hand, and the helper's answer about Ori's own
// Add was lost. Undo must leave the number that is theirs.
func TestUndo_NeverRemovesTheirs(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	c.book.Edit("card-dana", func(card *maccontacts.Card) {
		card.Numbers = append(card.Numbers, maccontacts.Number{Label: maccontacts.LabelMobile, Value: "+15550199142"})
	})
	theirs := c.book.State().Book
	c.set(func(s *standin.State) { s.Fault = standin.FaultLost })
	if done := c.press(dana, "add"); done.Outcome != contactchange.OutcomeFound {
		t.Fatalf("add: %s", done.Outcome)
	}
	c.press(dana, "undo")
	if state := c.book.State(); len(state.Writes) != 0 || !reflect.DeepEqual(state.Book, theirs) {
		t.Fatalf("writes: %q", state.Writes)
	}
}

// An Undo before the first look after a restart claims no count.
func TestUndo_BeforeALook(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	c.press(dana, "add")
	c.restart()
	if done := c.press(dana, "undo"); done.Outcome != contactchange.OutcomeRemoved || done.State == contactchange.StateReady {
		t.Fatalf("%s, the line is %s", done.Outcome, done.State)
	}
	c.mustLook("ready 3")
}

func TestUndo_WhenItDoesNot(t *testing.T) {
	const made = "card-made-1"
	for name, c := range map[string]struct {
		change func(*changeRoutes)
		want   contactchange.Outcome
		undone bool
	}{
		"a note was written": {func(c *changeRoutes) { c.book.Edit(made, func(*maccontacts.Card) {}) }, contactchange.OutcomeChanged, false},
		"the number was changed": {func(c *changeRoutes) {
			c.book.Edit(made, func(card *maccontacts.Card) { card.Numbers[0].Value = "+15550199199" })
		}, contactchange.OutcomeChanged, false},
		"switched off": {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Access = maccontacts.AccessDenied }) }, contactchange.OutcomeNoAccess, false},
		"not taken":    {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultRefuse }) }, contactchange.OutcomeRefused, false},
		"crashed":      {func(c *changeRoutes) { c.set(func(s *standin.State) { s.Fault = standin.FaultCrash }) }, contactchange.OutcomeUnclear, false},
		"done, no answer": {func(c *changeRoutes) {
			c.set(func(s *standin.State) { s.Fault = standin.FaultLost })
		}, contactchange.OutcomeRemoved, true},
	} {
		t.Run(name, func(t *testing.T) {
			routes := newChangeRoutes(t)
			routes.look()
			omar := find(routes.review().Changes, "Omar Reyes").Key
			routes.press(omar, "add")
			c.change(routes)
			done := routes.press(omar, "undo")
			there := slices.ContainsFunc(routes.book.State().Book.Cards, func(card maccontacts.Card) bool { return card.ID == made })
			if done.Outcome != c.want || there == c.undone {
				t.Fatalf("%s, the contact is there: %v", done.Outcome, there)
			}
			if again := routes.press(omar, "undo"); c.want == contactchange.OutcomeChanged && again.Outcome != c.want {
				t.Fatalf("again: %s", again.Outcome)
			}
			routes.namesNobody()
		})
	}
}

// The page cannot say what is written: a body is not even read.
func TestAdd_TakesAKeyAndNothingElse(t *testing.T) {
	c := newChangeRoutes(t)
	c.look()
	dana := find(c.review().Changes, "Dana Kim").Key
	rec := newRecorderWith(c.mux, "POST", "/api/contacts/changes/"+dana+"/add", `{"number":"+15550199111","name":"Theo","card":"card-jun"}`)
	if rec.Code != http.StatusOK || !slices.Equal(c.book.State().Writes, []string{"add-number +15550199142 card-dana"}) {
		t.Fatalf("%d, writes %q", rec.Code, c.book.State().Writes)
	}
	for _, key := range []string{"nobody", "card-jun", "%2B15550199143"} {
		for _, press := range []string{"add", "undo", "not-now"} {
			if code, _ := c.change("POST", "/api/contacts/changes/"+key+"/"+press); code != http.StatusNotFound {
				t.Errorf("%s of %s: %d", press, key, code)
			}
		}
	}
}

func TestBirthdays(t *testing.T) {
	c := newChangeRoutes(t)
	names := []string{"Dana Kim", "Priya Nair", "Jun Park"}
	every := func(maccontacts.Birthday) bool { return true }
	born, err := c.h.changes.BirthdaysOf(t.Context(), names, every)
	if err != nil || len(born) != 2 || born["Priya Nair"] != (maccontacts.Birthday{Month: 11, Day: 2}) {
		t.Fatalf("%v, %d birthdays", err, len(born))
	}
	c.set(func(s *standin.State) { s.Access = maccontacts.AccessNotAsked })
	if _, err := c.h.changes.BirthdaysOf(t.Context(), names, every); !errors.Is(err, contactchange.ErrNoAccess) || c.book.State().Asked != 0 {
		t.Fatalf("%v after %d questions", err, c.book.State().Asked)
	}
}

func TestContactsPrivacySettings_NeverFromATest(t *testing.T) {
	c := newChangeRoutes(t)
	c.h.openURL = func(string) error { t.Error("something was opened"); return nil }
	if code, body := call(t, c.h.ContactsPrivacySettings, http.MethodPost); code != http.StatusOK || body["opened"] != false {
		t.Fatalf("%d %v", code, body)
	}
}

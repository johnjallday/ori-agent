package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// suggestionsFixture is Downloads with three invoices and receipts, an agent
// that sends about them, and a second agent to assign.
type suggestionsFixture struct {
	*downloadEmailFixture
	agents map[string]string // name → its own folder
}

func newSuggestions(t *testing.T) *suggestionsFixture {
	t.Helper()
	f := &suggestionsFixture{downloadEmailFixture: newDownloadEmail(t), agents: map[string]string{}}
	for _, name := range []string{"Northstar-Invoice-1042.pdf", "Northstar-Invoice-1043.pdf", "Northstar-Invoice-1044.txt", "Hotel-Receipt-May.pdf", "2026-05-01.pdf"} {
		if err := os.WriteFile(filepath.Join(f.root, name), []byte("PRIVATE invoice text"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f.relist(t)
	f.hire(t, "Avery")
	f.hire(t, "Casey")
	f.h.SetDownloadLead(func(_, name string) *DownloadLead {
		if folder, ok := f.agents[name]; ok {
			return &DownloadLead{Lead: name, Folder: folder}
		}
		return nil
	})
	return f
}

// hire gives an agent its own folder, as the agent store does.
func (f *suggestionsFixture) hire(t *testing.T, name string) {
	t.Helper()
	folder := filepath.Join(t.TempDir(), name)
	if err := os.Mkdir(folder, 0o750); err != nil {
		t.Fatal(err)
	}
	f.agents[name] = folder
}

func (f *suggestionsFixture) assign(t *testing.T, name string) {
	t.Helper()
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		if err := ws.AddAgent(name); err != nil && !errors.Is(err, ErrAgentAlreadyInWorkspace) {
			return err
		}
		return ws.SetEntryAgentName(name)
	}); err != nil {
		t.Fatal(err)
	}
}

// send reviews and sends one email about a file and returns the Sent answer.
func (f *suggestionsFixture) send(t *testing.T, file, to string) downloadEmailResult {
	t.Helper()
	_, confirmed := f.review(t, downloadEmailBody{Item: f.items[file], To: to, Subject: "Approval requested", Message: "PRIVATE Could you approve it?"})
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadEmailSend, "", confirmed)
	var result downloadEmailResult
	decodeAnswer(t, out, &result)
	if result.State != "sent" {
		t.Fatalf("send = %+v", result)
	}
	return result
}

func (f *suggestionsFixture) suggest(t *testing.T, body suggestionsBody) (int, map[string]any) {
	t.Helper()
	code, got := f.call(t, f.h.DownloadSuggestions, body)
	return code, got
}

func (f *suggestionsFixture) remember(t *testing.T, offer *suggestionOffer) (int, map[string]any) {
	t.Helper()
	return f.suggest(t, suggestionsBody{Action: "remember", Offer: offer})
}

// rows reads the saved suggestions an action answers with.
func rows(t *testing.T, got map[string]any) []suggestionRow {
	t.Helper()
	raw, _ := json.Marshal(got["saved"])
	var out []suggestionRow
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("saved = %v", got)
	}
	return out
}

func (f *suggestionsFixture) list(t *testing.T) (bool, []suggestionRow) {
	t.Helper()
	code, got := f.suggest(t, suggestionsBody{Action: "list"})
	if code != http.StatusOK {
		t.Fatalf("list = %d %v", code, got)
	}
	on, _ := got["on"].(bool)
	return on, rows(t, got)
}

func (f *suggestionsFixture) match(t *testing.T, name string) []suggestionRow {
	t.Helper()
	code, got := f.suggest(t, suggestionsBody{Action: "match", Name: name})
	if code != http.StatusOK {
		t.Fatalf("match = %d %v", code, got)
	}
	return rows(t, got)
}

func refusedFor(t *testing.T, code int, got map[string]any, what string) {
	t.Helper()
	if code != http.StatusConflict || got["code"] != "suggestion_refused" || whatChanged(got) != what {
		t.Fatalf("got %d %v, want refused for %s", code, got, what)
	}
}

func fmtJSON(v any) string {
	data, _ := json.Marshal(v)
	return string(data)
}

func (f *suggestionsFixture) moves(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(f.h.linkedMoves.PersistencePath())
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(data)
}

func TestDownloadSuggestionIsOfferedWithTheSentAnswerOnly(t *testing.T) {
	f := newSuggestions(t)
	sent := f.send(t, "Northstar-Invoice-1042.pdf", " Sarah@Example.com ")
	s := sent.Suggestion
	if s == nil || s.Offer == nil || s.Saved != nil {
		t.Fatalf("no offer: %+v", sent)
	}
	if s.Lead != "Avery" || s.To != "Sarah@Example.com" || s.For != "PDF files whose names start with “northstar invoice”" ||
		s.Offer.To != "Sarah@Example.com" || s.Offer.Type != ".pdf" || !slices.Equal(s.Offer.Words, []string{"northstar", "invoice"}) {
		t.Fatalf("offer = %+v %+v", s, s.Offer)
	}
	// Offering keeps nothing.
	if strings.Contains(f.moves(t), "download_suggestions") {
		t.Fatal("an offer was saved")
	}
	// A page that learns of the send later gets no offer, and neither does a
	// second press of the same Send.
	code, outcome := f.call(t, f.h.DownloadEmailOutcome, map[string]string{"id": s.Offer.ID})
	if code != http.StatusOK || outcome["suggestion"] != nil {
		t.Fatalf("outcome = %d %v", code, outcome)
	}

	// A name with no leading words, the type alone, would match too much; one
	// whose words run to its end would keep the whole name.
	for _, name := range []string{"2026-05-01.pdf", "Hotel-Receipt-May.pdf"} {
		if got := f.send(t, name, "sarah@example.com"); got.Suggestion != nil {
			t.Fatalf("offered for %s: %+v", name, got.Suggestion)
		}
	}
	// A second press of the same Send, from this page or another, is told
	// what became of it and offered nothing.
	_, confirmed := f.review(t, downloadEmailBody{Item: f.items["Northstar-Invoice-1042.pdf"], To: "sarah@example.com", Subject: "Approval", Message: "Hi"})
	if code, first := f.call(t, f.h.DownloadEmailSend, confirmed); code != http.StatusOK || first["suggestion"] == nil {
		t.Fatalf("first press = %d %v", code, first)
	}
	if code, again := f.call(t, f.h.DownloadEmailSend, confirmed); code != http.StatusConflict || again["code"] != "email_used" ||
		again["details"].(map[string]any)["suggestion"] != nil || strings.Contains(fmtJSON(again), "token") {
		t.Fatalf("second press = %d %v", code, again)
	}
	// An agent whose own folder cannot be told: nothing it could keep apart.
	f.agents["Avery"] = filepath.Join(t.TempDir(), "gone")
	if got := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com"); got.Suggestion != nil {
		t.Fatalf("offered for an agent that cannot be told apart: %+v", got.Suggestion)
	}
}

func TestDownloadSuggestionNotSentGetsNoOffer(t *testing.T) {
	f := newSuggestions(t)
	f.mail.result = EmailOutcome{State: "not_sent", Reason: "permission"}
	_, confirmed := f.review(t, downloadEmailBody{Item: f.items["Northstar-Invoice-1042.pdf"], To: "sarah@example.com", Subject: "Approval", Message: "Hi"})
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadEmailSend, "", confirmed)
	var result downloadEmailResult
	decodeAnswer(t, out, &result)
	if result.State != "not_sent" || result.Suggestion != nil {
		t.Fatalf("not sent = %+v", result)
	}
	f.mail.result = EmailOutcome{State: "unknown"}
	_, confirmed = f.review(t, downloadEmailBody{Item: f.items["Northstar-Invoice-1042.pdf"], To: "sarah@example.com", Subject: "Approval", Message: "Hi"})
	out, _ = proposalCall(t, f.linkedOpenFixture, f.h.DownloadEmailSend, "", confirmed)
	result = downloadEmailResult{}
	decodeAnswer(t, out, &result)
	if result.State != "unknown" || result.Suggestion != nil {
		t.Fatalf("not known = %+v", result)
	}
}

func TestRememberKeepsExactlyWhatTheReceiptNamed(t *testing.T) {
	f := newSuggestions(t)
	offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer

	// The page can only accept the offer as it was made.
	for name, change := range map[string]func(*suggestionOffer){
		"another address": func(o *suggestionOffer) { o.To = "everyone@example.com" },
		"other words":     func(o *suggestionOffer) { o.Words = []string{"northstar"} },
		"another type":    func(o *suggestionOffer) { o.Type = ".txt" },
		"another send":    func(o *suggestionOffer) { o.ID = "00000000-0000-0000-0000-000000000000" },
		"a later issue":   func(o *suggestionOffer) { o.Issued++ },
		"a longer life":   func(o *suggestionOffer) { o.Token = "9" + o.Token },
		"a move's proof":  func(o *suggestionOffer) { o.Token = f.items["Northstar-Invoice-1042.pdf"].Selection },
	} {
		t.Run(name, func(t *testing.T) {
			changed := *offer
			changed.Words = slices.Clone(offer.Words)
			change(&changed)
			code, got := f.remember(t, &changed)
			refusedFor(t, code, got, "changed")
		})
	}
	if code, got := f.remember(t, nil); code != http.StatusBadRequest {
		t.Fatalf("no offer = %d %v", code, got)
	}
	if strings.Contains(f.moves(t), "download_suggestions") {
		t.Fatal("a changed offer saved something")
	}

	// Remember, twice: one suggestion.
	code, got := f.remember(t, offer)
	saved, _ := got["saved"].(map[string]any)
	if code != http.StatusOK || saved["to"] != "sarah@example.com" || saved["for"] != "PDF files whose names start with “northstar invoice”" {
		t.Fatalf("remember = %d %v", code, got)
	}
	if code, again := f.remember(t, offer); code != http.StatusOK || again["saved"].(map[string]any)["id"] != saved["id"] {
		t.Fatalf("second remember = %d %v", code, again)
	}
	on, kept := f.list(t)
	if !on || len(kept) != 1 || kept[0].To != "sarah@example.com" {
		t.Fatalf("list = %v %+v", on, kept)
	}
	// Only the step, the agent, the address and which files: never the file's
	// name, the subject, the message or the file's text.
	record := f.moves(t)
	for _, never := range []string{"Approval", "PRIVATE", "Northstar-Invoice", "invoice text"} {
		if strings.Contains(record, never) {
			t.Fatalf("the record keeps %q: %s", never, record)
		}
	}
	var doc linkedMovesDocument
	if err := json.Unmarshal([]byte(record), &doc); err != nil || len(doc.Suggestions) != 1 {
		t.Fatalf("record = %s", record)
	}
	for _, link := range doc.Suggestions {
		s := link.Saved[0]
		if len(link.Saved) != 1 || s.Step != stepEmail || s.Agent != "Avery" || !strings.HasPrefix(s.Who, "saved:") ||
			s.To != "sarah@example.com" || s.Type != ".pdf" || !slices.Equal(s.Words, []string{"northstar", "invoice"}) {
			t.Fatalf("kept %+v", link)
		}
	}

	// A similar file shows it, an unrelated one and another type do not.
	if got := f.match(t, "Northstar-Invoice-1043.pdf"); len(got) != 1 || got[0].To != "sarah@example.com" {
		t.Fatalf("similar = %+v", got)
	}
	for _, other := range []string{"Hotel-Receipt-May.pdf", "Northstar-Invoice-1044.txt", "Northstar.pdf", "2026-05-01.pdf"} {
		if got := f.match(t, other); len(got) != 0 {
			t.Fatalf("%s matched %+v", other, got)
		}
	}
	if code, got := f.suggest(t, suggestionsBody{Action: "match", Name: "../Northstar-Invoice-1043.pdf"}); code != http.StatusBadRequest {
		t.Fatalf("a path = %d %v", code, got)
	}

	// Used, it gives the saved address and nothing else.
	code, used := f.suggest(t, suggestionsBody{Action: "use", ID: kept[0].ID, Name: "Northstar-Invoice-1043.pdf"})
	if code != http.StatusOK || used["to"] != "sarah@example.com" || len(used) != 1 {
		t.Fatalf("use = %d %v", code, used)
	}
	code, got = f.suggest(t, suggestionsBody{Action: "use", ID: kept[0].ID, Name: "Hotel-Receipt-May.pdf"})
	refusedFor(t, code, got, "changed")

	// Sending that step again: the receipt says it is saved and asks nothing.
	again := f.send(t, "Northstar-Invoice-1043.pdf", "SARAH@example.com").Suggestion
	if again == nil || again.Offer != nil || again.Saved == nil || again.Saved.ID != kept[0].ID {
		t.Fatalf("already saved = %+v", again)
	}
	// Another address is another step.
	if other := f.send(t, "Northstar-Invoice-1043.pdf", "ap@example.com").Suggestion; other == nil || other.Offer == nil {
		t.Fatalf("another address = %+v", other)
	}
}

func TestRememberRefusesWhatChangedSinceTheSend(t *testing.T) {
	t.Run("the agent was reassigned", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		f.assign(t, "Casey")
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "agent")
		if !strings.Contains(got["message"].(string), "Casey helps with Downloads now, not Avery. Nothing was saved.") {
			t.Fatalf("message = %v", got["message"])
		}
	})
	t.Run("another agent took the name", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		// Removed, and a new agent made in its very folder.
		folder := f.agents["Avery"]
		if err := os.RemoveAll(folder); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(folder, 0o750); err != nil {
			t.Fatal(err)
		}
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "changed")
	})
	t.Run("Ori started again", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		offer.Issued = processStarted.Unix() - 60
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "restart")
	})
	t.Run("Downloads was linked again", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		offer.Link++
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "link")
	})
	t.Run("Ori has no record of the send", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		f.mail.mu.Lock()
		delete(f.mail.outcomes, offer.ID)
		f.mail.mu.Unlock()
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "unsent")
	})
	t.Run("suggestions were switched off", func(t *testing.T) {
		f := newSuggestions(t)
		offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
		off := false
		if code, got := f.suggest(t, suggestionsBody{Action: "switch", On: &off}); code != http.StatusOK {
			t.Fatalf("switch = %d %v", code, got)
		}
		code, got := f.remember(t, offer)
		refusedFor(t, code, got, "off")
		if _, kept := f.list(t); len(kept) != 0 {
			t.Fatalf("saved while off: %+v", kept)
		}
	})
}

func TestDownloadSuggestionsStayWithTheirAssignment(t *testing.T) {
	f := newSuggestions(t)
	offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
	if code, got := f.remember(t, offer); code != http.StatusOK {
		t.Fatalf("remember = %d %v", code, got)
	}
	_, kept := f.list(t)

	// Another agent sees none of them, and can't use one by its id.
	f.assign(t, "Casey")
	if _, others := f.list(t); len(others) != 0 {
		t.Fatalf("Casey sees %+v", others)
	}
	if got := f.match(t, "Northstar-Invoice-1043.pdf"); len(got) != 0 {
		t.Fatalf("Casey's card shows %+v", got)
	}
	code, got := f.suggest(t, suggestionsBody{Action: "use", ID: kept[0].ID, Name: "Northstar-Invoice-1043.pdf"})
	refusedFor(t, code, got, "agent")
	if sent := f.send(t, "Northstar-Invoice-1043.pdf", "sarah@example.com").Suggestion; sent == nil || sent.Offer == nil || sent.Lead != "Casey" {
		t.Fatalf("Casey's receipt = %+v", sent)
	}

	// The first agent again: its suggestion is back.
	f.assign(t, "Avery")
	if got := f.match(t, "Northstar-Invoice-1043.pdf"); len(got) != 1 || got[0].ID != kept[0].ID {
		t.Fatalf("back with Avery = %+v", got)
	}

	// Renamed, it is not that agent any more as far as suggestions go.
	renamed := f.agents["Avery"] + " B"
	if err := os.Rename(f.agents["Avery"], renamed); err != nil {
		t.Fatal(err)
	}
	f.agents["Avery B"] = renamed
	delete(f.agents, "Avery")
	f.assign(t, "Avery B")
	if _, after := f.list(t); len(after) != 0 {
		t.Fatalf("a renamed agent kept %+v", after)
	}

	// Removed, and another agent hired under its name: still none.
	if err := os.RemoveAll(renamed); err != nil {
		t.Fatal(err)
	}
	f.hire(t, "Avery")
	f.assign(t, "Avery")
	if _, after := f.list(t); len(after) != 0 {
		t.Fatalf("a new agent of the same name sees %+v", after)
	}
}

func TestDownloadSuggestionsSwitchAndForget(t *testing.T) {
	f := newSuggestions(t)
	offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
	f.remember(t, offer)
	_, kept := f.list(t)

	off, on := false, true
	if code, got := f.suggest(t, suggestionsBody{Action: "switch", On: &off}); code != http.StatusOK || got["on"] != false || len(rows(t, got)) != 1 {
		t.Fatalf("off = %d %v", code, got)
	}
	// Off: no row, no offer, no use. What was saved stays listed.
	if got := f.match(t, "Northstar-Invoice-1043.pdf"); len(got) != 0 {
		t.Fatalf("a row while off: %+v", got)
	}
	if sent := f.send(t, "Northstar-Invoice-1043.pdf", "ap@example.com"); sent.Suggestion != nil {
		t.Fatalf("an offer while off: %+v", sent.Suggestion)
	}
	code, got := f.suggest(t, suggestionsBody{Action: "use", ID: kept[0].ID, Name: "Northstar-Invoice-1043.pdf"})
	refusedFor(t, code, got, "off")
	if stays, after := f.list(t); stays || len(after) != 1 {
		t.Fatalf("list while off = %v %+v", stays, after)
	}
	// A restart reads the same switch and the same suggestion.
	again, err := NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.PersistencePath())).suggestions(f.ref(t))
	if err != nil || !again.Off || len(again.Saved) != 1 {
		t.Fatalf("after a restart = %+v %v", again, err)
	}
	if code, got := f.suggest(t, suggestionsBody{Action: "switch", On: &on}); code != http.StatusOK || got["on"] != true {
		t.Fatalf("on = %d %v", code, got)
	}
	if got := f.match(t, "Northstar-Invoice-1043.pdf"); len(got) != 1 {
		t.Fatalf("on again = %+v", got)
	}

	// Forget is permanent; forgetting it again says what is kept.
	if code, got := f.suggest(t, suggestionsBody{Action: "forget", ID: kept[0].ID}); code != http.StatusOK || len(rows(t, got)) != 0 {
		t.Fatalf("forget = %d %v", code, got)
	}
	if code, got := f.suggest(t, suggestionsBody{Action: "forget", ID: kept[0].ID}); code != http.StatusOK || len(rows(t, got)) != 0 {
		t.Fatalf("forget again = %d %v", code, got)
	}
	code, got = f.suggest(t, suggestionsBody{Action: "use", ID: kept[0].ID, Name: "Northstar-Invoice-1043.pdf"})
	refusedFor(t, code, got, "gone")
	if record := f.moves(t); strings.Contains(record, "sarah@example.com") {
		t.Fatalf("forgotten but kept: %s", record)
	}
	// Forget changed no file.
	if _, err := os.Stat(filepath.Join(f.root, "Northstar-Invoice-1042.pdf")); err != nil {
		t.Fatal(err)
	}
}

func TestDownloadSuggestionsGoWithTheLink(t *testing.T) {
	f := newSuggestions(t)
	f.remember(t, f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer)
	ref := f.ref(t)
	if err := f.h.linkedMoves.Forget(ref.WorkspaceID, ref.ID); err != nil {
		t.Fatal(err)
	}
	if record := f.moves(t); strings.Contains(record, "sarah@example.com") {
		t.Fatalf("unlinked but kept: %s", record)
	}
}

func TestRememberPressedAtOnceKeepsOneSuggestion(t *testing.T) {
	f := newSuggestions(t)
	offer := f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer
	ids := make(chan any, 8)
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			code, got := f.remember(t, offer)
			if code != http.StatusOK {
				t.Errorf("remember = %d %v", code, got)
				return
			}
			ids <- got["saved"].(map[string]any)["id"]
		})
	}
	wg.Wait()
	close(ids)
	first := <-ids
	for id := range ids {
		if id != first {
			t.Fatalf("two suggestions: %v and %v", first, id)
		}
	}
	if _, kept := f.list(t); len(kept) != 1 {
		t.Fatalf("kept %+v", kept)
	}
}

func TestDownloadSuggestionsOfOtherAgentsAreCountedAndCanBeForgotten(t *testing.T) {
	f := newSuggestions(t)
	f.remember(t, f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer)
	f.assign(t, "Casey")
	f.remember(t, f.send(t, "Northstar-Invoice-1042.pdf", "ap@example.com").Suggestion.Offer)
	// Casey sees her own, and that one more is kept for another agent. Its
	// address is not shown.
	code, got := f.suggest(t, suggestionsBody{Action: "list"})
	if code != http.StatusOK || got["others"] != float64(1) || len(rows(t, got)) != 1 || strings.Contains(fmtJSON(got), "sarah@") {
		t.Fatalf("Casey's list = %d %v", code, got)
	}
	// Forgetting them keeps Casey's own.
	code, got = f.suggest(t, suggestionsBody{Action: "forget-others"})
	if code != http.StatusOK || got["others"] != float64(0) || len(rows(t, got)) != 1 {
		t.Fatalf("forget others = %d %v", code, got)
	}
	if record := f.moves(t); strings.Contains(record, "sarah@example.com") || !strings.Contains(record, "ap@example.com") {
		t.Fatalf("record = %s", record)
	}
	// Avery back: nothing of hers is left.
	f.assign(t, "Avery")
	if _, kept := f.list(t); len(kept) != 0 {
		t.Fatalf("Avery kept %+v", kept)
	}
}

func TestRememberRefusesBeyondTheBoundAndDropsNothing(t *testing.T) {
	f := newSuggestions(t)
	ref := f.ref(t)
	if _, err := f.h.linkedMoves.editSuggestions(ref, func(d *downloadSuggestions) error {
		for i := range maxSavedSuggestions {
			d.Saved = append(d.Saved, savedSuggestion{ID: strconv.Itoa(i), Step: stepEmail, Agent: "Avery", Who: "saved:old", To: "x@example.com", Type: ".txt", Words: []string{"old"}})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	code, got := f.remember(t, f.send(t, "Northstar-Invoice-1042.pdf", "sarah@example.com").Suggestion.Offer)
	refusedFor(t, code, got, "full")
	if kept, _ := f.h.linkedMoves.suggestions(ref); len(kept.Saved) != maxSavedSuggestions || kept.Saved[0].ID != "0" {
		t.Fatalf("dropped one: %d", len(kept.Saved))
	}
}

func (f *suggestionsFixture) ref(t *testing.T) DirectoryReference {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := ws.GetDirectoryReference("project")
	if err != nil {
		t.Fatal(err)
	}
	return *ref
}

// --- Without a Mac ----------------------------------------------------------

func TestSimilarFilesAreTheTypeAndTheLeadingWords(t *testing.T) {
	for name, want := range map[string][]string{
		"Northstar-Invoice-1042.pdf":    {".pdf", "northstar", "invoice"},
		"Hotel receipt May 2026.PDF":    {".pdf", "hotel", "receipt", "may"},
		"IMG_1234.jpg":                  {".jpg", "img"},
		"Northstar Invoice final 2.pdf": {".pdf", "northstar", "invoice", "final"},
		// Words that run to the end would keep the whole name.
		"Hotel-Receipt-May.pdf":     nil,
		"Offer letter Jane Doe.pdf": nil,
		"2026-05-01.pdf":            nil,
		"Notes":                     nil,
		"ab-12.pdf":                 nil,
	} {
		kind, words, ok := similarFiles(name)
		if got := append([]string{kind}, words...); ok != (want != nil) || ok && !slices.Equal(got, want) {
			t.Errorf("%s = %q %v %v", name, kind, words, ok)
		}
	}
	saved := savedSuggestion{Type: ".pdf", Words: []string{"northstar", "invoice"}}
	for name, fits := range map[string]bool{
		"Northstar-Invoice-1043.pdf":       true,
		"northstar invoice final 1044.pdf": true,
		"Northstar-Invoice.pdf":            true,
		"Northstar-Invoice-1043.txt":       false,
		"Northstar-Invoices-1043.pdf":      false,
		"Invoice-Northstar-1043.pdf":       false,
		"Northstar.pdf":                    false,
	} {
		if saved.fits(name) != fits {
			t.Errorf("%s fits = %v", name, !fits)
		}
	}
}

func TestSavedSuggestionsBelongToOneLinkAndAreBounded(t *testing.T) {
	store := NewLinkedMoveStore(t.TempDir())
	ref := DirectoryReference{WorkspaceID: "w", ID: "d", CreatedAt: time.Unix(10, 0)}
	for i := range maxSavedSuggestions + 5 {
		if _, err := store.editSuggestions(ref, func(d *downloadSuggestions) error {
			d.Saved = append(d.Saved, savedSuggestion{ID: string(rune('a' + i%26)), Words: []string{"n"}, At: time.Unix(int64(i), 0)})
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := store.suggestions(ref)
	// Equal, not !=: a time read back from JSON can carry another *Location.
	if err != nil || len(got.Saved) != maxSavedSuggestions || !got.Saved[0].At.Equal(time.Unix(5, 0)) {
		t.Fatalf("bounded = %d %v", len(got.Saved), err)
	}
	if n, err := store.SavedSuggestions(); err != nil || n != maxSavedSuggestions {
		t.Fatalf("count = %d %v", n, err)
	}
	// A later link of the same id keeps nothing of the earlier one.
	relinked := ref
	relinked.CreatedAt = time.Unix(11, 0)
	if again, err := store.suggestions(relinked); err != nil || len(again.Saved) != 0 {
		t.Fatalf("relinked = %+v %v", again, err)
	}
	// A refused edit writes nothing.
	if _, err := store.editSuggestions(ref, func(d *downloadSuggestions) error {
		d.Saved = nil
		return errSuggestionStore
	}); err == nil {
		t.Fatal("a refused edit succeeded")
	}
	if kept, _ := store.suggestions(ref); len(kept.Saved) != maxSavedSuggestions {
		t.Fatal("a refused edit was written")
	}
	// The reset of the help choice forgets them all.
	if err := store.ResetDownloadHelp(); err != nil {
		t.Fatal(err)
	}
	if n, _ := store.SavedSuggestions(); n != 0 {
		t.Fatalf("after reset = %d", n)
	}
}

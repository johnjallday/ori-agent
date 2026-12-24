package sessionhttp

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

func (e *looksEnv) report(t *testing.T, req everydayRequest) *teamReport {
	t.Helper()
	if req.Action == "" {
		req.Action = "report"
	}
	req.HQ = "hq"
	body, _ := json.Marshal(req)
	w := everydayPost(e.h, string(body))
	var answer struct{ Report *teamReport }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("%s: %d %s", req.Action, w.Code, w.Body)
	}
	return answer.Report
}

// look runs the whole line over the places offered, without the named ones.
func (e *looksEnv) lookAll(t *testing.T, without ...string) {
	t.Helper()
	offer := e.looks(t).Offer
	e.allow(t, offer, without...)
	for _, row := range offer {
		if row.State == lookReady && !slices.Contains(without, row.Name) {
			e.arrive(t)
			e.step <- struct{}{}
		}
	}
	e.service.Wait()
}

func (e *looksEnv) change(t *testing.T, id string, fn func(*folderagent.Record)) {
	t.Helper()
	if _, err := e.deps.Store.Update(id, func(r *folderagent.Record) error { fn(r); return nil }); err != nil {
		t.Fatal(err)
	}
}

func offersIn(offers []teamOffer) string {
	var out []string
	for _, offer := range offers {
		out = append(out, offer.Name+"="+offer.Kind)
	}
	return strings.Join(out, " ")
}

func addSongs(t *testing.T, e *looksEnv, folder string) {
	t.Helper()
	// The fixture's own project sits in the folder itself, which makes the
	// folder that one project.
	if err := os.Remove(filepath.Join(e.home, folder, "a.rpp")); err != nil {
		t.Fatal(err)
	}
	for _, song := range []string{"One", "Two", "Three", "Four"} {
		dir := filepath.Join(e.home, folder, song)
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "song.rpp"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTeamReportSaysThreeThingsWhenTheLineEnds(t *testing.T) {
	e, ids := looksFixture(t, "desktop", "Beats", "Code", "Notes", "Vault")
	addSongs(t, e, "Beats")
	if err := os.WriteFile(filepath.Join(e.home, "Desktop", "Screenshot 1.png"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	e.replies = map[string]string{
		ids["Code"]: "What it is: <img src=x onerror=alert(1)>",
	}
	offer := e.looks(t).Offer
	if e.report(t, everydayRequest{}) != nil {
		t.Fatal("a report before anybody looked")
	}
	e.allow(t, offer, "Vault")
	for i := range 4 {
		e.arrive(t)
		if i > 0 && e.report(t, everydayRequest{}) != nil {
			t.Fatal("a report while the line runs")
		}
		if i == 3 { // Notes, the last: the one before it has a question
			e.change(t, ids["Code"], func(r *folderagent.Record) { r.Sections.Question = "Which of these is current?" })
		}
		e.step <- struct{}{}
	}
	e.service.Wait()
	asked := len(e.asked)
	got := e.report(t, everydayRequest{})
	if got == nil || !got.Unread || got.Heading != "Everyone you chose has looked. Three things." || !strings.Contains(got.Note, "Map order") {
		t.Fatalf("report: %+v", got)
	}
	if rows := offersIn(got.Rows); rows != "Beats=map Desktop=job Code=question" || offersIn(got.More) != "Code=map Notes=map" {
		t.Fatalf("rows: %s, more: %s", rows, offersIn(got.More))
	}
	if !strings.Contains(got.Rows[0].Does, "Turn Beats into a group") || got.Rows[2].Found != "Which of these is current?" {
		t.Fatalf("words: %+v", got.Rows)
	}
	for _, row := range slices.Concat(got.Rows, got.More) {
		if row.Manager == "" || row.Found == "" || row.Does == "" || !strings.HasPrefix(row.Route, "/workspaces/") || strings.Contains(row.Route, e.home) {
			t.Fatalf("row: %+v", row)
		}
	}
	if !strings.Contains(states(got.Places), "Vault=left_out") || strings.Contains(offersIn(got.More), "Vault") {
		t.Fatalf("left out: %s, more %s", states(got.Places), offersIn(got.More))
	}
	if e.h.TeamReportUnread(t.Context(), userprofile.LocalUserID) != "hq" {
		t.Fatal("My HQ does not know of the message")
	}
	if today, ok := e.h.TeamReportToday(t.Context(), userprofile.LocalUserID); !ok || today.Heading != got.Heading || len(today.Workspaces) != 4 {
		t.Fatalf("Today: %+v %v", today, ok)
	}
	// Read, in this window or another; a message that is not the report's
	// changes nothing.
	if !e.report(t, everydayRequest{Action: "report_seen", Message: "another"}).Unread {
		t.Fatal("another message marked it read")
	}
	if e.report(t, everydayRequest{Action: "report_seen", Message: got.MessageID}).Unread || e.h.TeamReportUnread(t.Context(), userprofile.LocalUserID) != "" {
		t.Fatal("still unread")
	}
	// Making one that is there makes no second, and nothing asked a model.
	if again := e.report(t, everydayRequest{Action: "report_make"}); again.MessageID != got.MessageID || len(e.asked) != asked {
		t.Fatalf("second message: %+v, %d requests", again, len(e.asked)-asked)
	}
	// A report that changed since is shown as it stands now.
	e.change(t, ids["Beats"], func(r *folderagent.Record) {
		r.AsksPremise = true
		r.Facts.Portfolio = &foldermap.Portfolio{Shape: r.Facts.Shapes[0].Shape, Count: 4, HomeProviderKey: "music", HomeName: "Music Base"}
	})
	if row := e.report(t, everydayRequest{}).Rows[0]; row.Kind != offerMap || !strings.HasPrefix(row.Found, "This looks like") {
		t.Fatalf("the first question: %+v", row)
	}
	e.change(t, ids["Code"], func(r *folderagent.Record) { r.State = folderagent.StateKept; r.Sections.Question = "" })
	if now := e.report(t, everydayRequest{}); offersIn(now.Rows) != "Beats=map Desktop=job" || now.Heading != "Everyone you chose has looked. Two things." {
		t.Fatalf("after a change: %s %q", offersIn(now.Rows), now.Heading)
	}
	// A place in the Trash gives nothing and is not counted.
	beats := e.saved(t, ids["Beats"])
	beats.Status = "trashed"
	if err := e.h.workspaceStore.Save(beats); err != nil {
		t.Fatal(err)
	}
	if now := e.report(t, everydayRequest{}); strings.Contains(states(now.Places), "Beats") || offersIn(now.Rows) != "Desktop=job" {
		t.Fatalf("after the Trash: %s %s", states(now.Places), offersIn(now.Rows))
	}
}

func TestTeamReportCountsOnlyLooksThatFinished(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music", "Notes", "Photos")
	e.broken[ids["Code"]] = true
	e.lookAll(t)
	turn := func(name, reason string, said bool) {
		e.change(t, ids[name], func(r *folderagent.Record) {
			r.Turn = &folderagent.TurnReceipt{Status: folderagent.TurnFinished, Reason: reason, ModelCalls: 1}
			r.Sections = &folderlook.Sections{Question: "Which one?"}
			if said {
				r.Sections.WhatItIs = "Photos."
			}
		})
	}
	turn("Music", folderlook.ReasonTimeLimit, true)
	turn("Notes", folderlook.ReasonTokenLimit, false)
	turn("Photos", folderlook.ReasonStepLimit, true)
	report, line := e.report(t, everydayRequest{}), e.looks(t).Line
	want := "Code=failed Music=failed Notes=failed Photos=done"
	if states(report.Places) != want || states(line.Places) != want {
		t.Fatalf("message %s, card %s", states(report.Places), states(line.Places))
	}
	if !strings.HasPrefix(report.Heading, "1 of 4 looked.") {
		t.Fatalf("heading: %q", report.Heading)
	}
	for _, offer := range slices.Concat(report.Rows, report.More) {
		if offer.Name != "Photos" {
			t.Fatalf("a look that did not finish gives a row: %+v", offer)
		}
	}
	if !strings.Contains(line.Places[1].Text, "ran out of time") || !strings.Contains(line.Places[2].Text, "reached its limit") {
		t.Fatalf("why: %+v", line.Places)
	}
}

func TestTeamReportWithNobodyFinishedNamesEveryManager(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music")
	e.broken[ids["Code"]], e.broken[ids["Music"]] = true, true
	e.lookAll(t)
	report := e.report(t, everydayRequest{})
	if report == nil || report.Heading != "0 of 2 looked." || len(report.Rows)+len(report.More) != 0 || len(report.Places) != 2 || report.Note != "" {
		t.Fatalf("report: %+v", report)
	}
}

func TestTeamReportAfterStopAndLookAtTheRest(t *testing.T) {
	e, _ := looksFixture(t, "Code", "Music")
	e.allow(t, e.looks(t).Offer)
	e.arrive(t)
	e.send(t, everydayRequest{Action: "look_stop"})
	e.step <- struct{}{}
	e.service.Wait()
	first := e.report(t, everydayRequest{})
	if first == nil || first.Pending != 1 || !strings.HasPrefix(first.Heading, "1 of 2 looked.") {
		t.Fatalf("after the stop: %+v", first)
	}
	e.report(t, everydayRequest{Action: "report_seen", Message: first.MessageID})
	e.send(t, everydayRequest{Action: "look_rest"})
	e.arrive(t)
	e.step <- struct{}{}
	e.service.Wait()
	rest := e.report(t, everydayRequest{})
	if rest.SessionID != first.SessionID || rest.MessageID == first.MessageID || !rest.Unread || !strings.HasPrefix(rest.Heading, "Everyone has looked.") {
		t.Fatalf("after the rest: %+v", rest)
	}
	// A new answer covers other places: the report of the last one is over.
	if err := e.places.Replace(t.Context(), userprofile.LocalUserID, "hq", nil); err != nil {
		t.Fatal(err)
	}
	if e.report(t, everydayRequest{}) != nil {
		t.Fatal("the last answer's report outlived it")
	}
}

func TestTeamReportIsMadeOnAPressAfterARestart(t *testing.T) {
	e, _ := looksFixture(t, "Code", "Music")
	e.allow(t, e.looks(t).Offer)
	e.arrive(t)
	e.h.StopFolderScans() // the server stops while the first looks
	e.step <- struct{}{}
	e.service.Wait()
	e.restart()
	// Nothing is written at startup, and My HQ still leads to the message.
	if e.report(t, everydayRequest{}) != nil || e.h.TeamReportUnread(t.Context(), userprofile.LocalUserID) != "hq" {
		t.Fatal("a report nobody made")
	}
	made := e.report(t, everydayRequest{Action: "report_make"})
	if made == nil || made.Pending != 1 || !strings.HasPrefix(made.Heading, "1 of 2 looked.") {
		t.Fatalf("made: %+v", made)
	}
	// Another HQ made active has no report of this one's, and keeps it.
	e.hq = "other"
	if e.h.TeamReportUnread(t.Context(), userprofile.LocalUserID) != "" {
		t.Fatal("another HQ shows it")
	}
	if w := everydayPost(e.h, `{"hq":"hq","action":"report"}`); w.Code != http.StatusForbidden {
		t.Fatalf("read for an HQ that is not active: %d", w.Code)
	}
	e.hq = "hq"
	if e.report(t, everydayRequest{}).MessageID != made.MessageID {
		t.Fatal("lost")
	}
	if saved, err := e.h.looks.deps.Reports.TeamReport(t.Context(), userprofile.LocalUserID, "hq"); err != nil || saved.PickedBy != session.PickedByOri {
		t.Fatalf("saved: %+v %v", saved, err)
	}
}

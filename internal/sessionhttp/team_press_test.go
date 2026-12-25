package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (e *looksEnv) press(t *testing.T, workspaceID, ref string) (*teamReport, string) {
	t.Helper()
	body, _ := json.Marshal(everydayRequest{HQ: "hq", Action: "report_press", Workspace: workspaceID, Press: ref})
	w := everydayPost(e.h, string(body))
	var answer struct {
		Report *teamReport
		Notice string
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
		t.Fatalf("press: %d %s", w.Code, w.Body)
	}
	return answer.Report, answer.Notice
}

func beatsRow(t *testing.T, report *teamReport) teamOffer {
	t.Helper()
	rows := slices.Concat(report.Rows, report.More)
	i := slices.IndexFunc(rows, func(o teamOffer) bool { return o.Name == "Beats" })
	if i < 0 {
		t.Fatalf("Beats has no row: %s", offersIn(rows))
	}
	return rows[i]
}

// fakeBase is a music report's own set-up: it converts through the same
// FinishHomeChoice the real one does.
type fakeBase struct {
	e      *looksEnv
	mu     sync.Mutex
	choice folderagenthttp.HomeChoice
	fail   error
	draws  int
	ran    int
	during func()
}

func (b *fakeBase) DrawWithYes(context.Context, string, folderagent.RecordKey) (folderagenthttp.HomeChoice, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.draws++
	return b.choice, nil
}

func (b *fakeBase) PressWithYes(_ context.Context, owner string, key folderagent.RecordKey, digest string) (folderagenthttp.HomeChoice, error) {
	if digest != b.choice.Digest {
		return folderagenthttp.HomeChoice{}, personalassistant.ErrFolderPlanChanged
	}
	rec, _, _, err := b.e.service.HomeSourceWithYes(owner, key)
	if err != nil {
		return folderagenthttp.HomeChoice{}, err
	}
	return folderagenthttp.HomeChoice{Notice: "Ready."}, b.e.service.FinishHomeChoice(owner, key, rec.Revision, true, func() (*folderagent.WorkspaceRef, error) {
		if b.fail != nil {
			return nil, b.fail
		}
		b.ran++
		if b.during != nil {
			b.during()
		}
		return &folderagent.WorkspaceRef{ID: key.WorkspaceID, Name: "Beats"}, nil
	})
}

func plannedBase(e *looksEnv) *fakeBase {
	return &fakeBase{e: e, choice: folderagenthttp.HomeChoice{Action: "Set up Base", Digest: "one", Plan: &folderagenthttp.HomeSetupPlan{
		Access:    "Access changes.",
		Steps:     []folderagenthttp.HomeSetupStep{{Title: "Install Music", Chip: "0.17.0"}, {Title: "Hire Helper", Chip: "model-one"}},
		Assistant: &folderagenthttp.HomeSetupAssistant{Name: "Helper", Detail: "It joins the songs, now and later."},
	}}}
}

// musicPlace looks at a folder of songs whose report is a Base of its own.
func musicPlace(t *testing.T) (*looksEnv, *fakeBase, string) {
	t.Helper()
	e, ids := looksFixture(t, "Beats", "Code")
	addSongs(t, e, "Beats")
	if err := os.MkdirAll(filepath.Join(e.home, "Beats", "Five"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.home, "Beats", "Five", "song.rpp"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	e.deps.HomeFirst = true
	e.restart()
	base := plannedBase(e)
	e.h.looks.deps.Base = base
	e.lookAll(t)
	return e, base, ids["Beats"]
}

func TestTeamPressBuildsABaseAndAnswersItsQuestionInOnePress(t *testing.T) {
	e, base, id := musicPlace(t)
	quick := beatsRow(t, e.report(t, everydayRequest{Action: "report_make"}))
	if quick.Press != nil || !quick.Planning || base.draws != 0 {
		t.Fatalf("opening the message read the plan: %+v, %d draws", quick, base.draws)
	}
	row := beatsRow(t, e.report(t, everydayRequest{}))
	if row.Press == nil || row.Press.Label != "Set up Base" ||
		strings.Join(row.Press.Steps, "|") != "Install Music (0.17.0)|Hire Helper (model-one)" || !slices.Contains(row.Press.Notes, teamNothingYet) ||
		!slices.Contains(row.Press.Notes, "It joins the songs, now and later.") || !slices.Contains(row.Press.Notes, "To leave Helper out, open its report.") {
		t.Fatalf("row: %+v", row.Press)
	}
	asked := func() string {
		view, err := e.service.View(t.Context(), e.owner(t, id), id)
		if err != nil || view.Premise == nil {
			t.Fatalf("view: %+v %v", view.Premise, err)
		}
		return view.Premise.State
	}
	if asked() != folderagent.PremiseAsked {
		t.Fatal("listing the plan answered the question")
	}

	// The plan changed after it was listed: nothing runs, and the new one shows.
	base.choice.Digest = "two"
	changed, notice := e.press(t, id, row.Press.Ref)
	now := beatsRow(t, changed)
	if notice != teamPressChanged || base.ran != 0 || asked() != folderagent.PremiseAsked || now.Press == nil || now.Press.Ref == row.Press.Ref {
		t.Fatalf("changed plan: %q, ran %d, %+v", notice, base.ran, now)
	}
	// A set-up that cannot finish leaves the question asked.
	base.fail = &folderagent.Refusal{Message: "The plugin could not be installed."}
	if _, notice := e.press(t, id, now.Press.Ref); notice != "The plugin could not be installed." || asked() != folderagent.PremiseAsked {
		t.Fatalf("failed: %q", notice)
	}
	base.fail = errors.New("a path /Users/me/secret")
	if _, notice := e.press(t, id, now.Press.Ref); notice != teamPressFailed {
		t.Fatalf("an internal error reached the page: %q", notice)
	}
	base.fail = nil

	// Pressed from two windows at once, while the message is open in a third.
	base.during = func() {
		if !e.h.looks.isPressing(id) {
			t.Error("a message opened meanwhile would offer a second press")
		}
	}
	var wg sync.WaitGroup
	notices := make([]string, 2)
	reports := make([]*teamReport, 2)
	for i := range 2 {
		wg.Go(func() { reports[i], notices[i] = e.press(t, id, now.Press.Ref) })
	}
	wg.Wait()
	if base.ran != 1 || slices.Contains(notices, teamPressChanged) {
		t.Fatalf("ran %d times, said %q", base.ran, notices)
	}
	done := beatsRow(t, reports[0])
	if done.Done == "" || done.Press != nil || asked() != folderagent.PremiseConfirmed {
		t.Fatalf("after: %+v, question %s", done, asked())
	}
}

// A press on a folded row answers on that row, as one on a picked row does.
func TestTeamPressOnAFoldedRowKeepsItsRow(t *testing.T) {
	e, base, id := musicPlace(t)
	report := e.report(t, everydayRequest{})
	all := slices.Concat(report.Rows, report.More)
	code := slices.IndexFunc(all, func(o teamOffer) bool { return o.Name == "Code" && o.Kind == offerMap })
	if code < 0 {
		t.Fatalf("Code offers no Map change: %s", offersIn(all))
	}
	post := func(folded ...session.TeamPick) {
		t.Helper()
		if _, err := e.h.looks.deps.Reports.PostTeamReport(t.Context(), session.TeamReportInput{Owner: userprofile.LocalUserID, HQ: "hq", Agent: "Ada",
			Title: teamReportTitle, Content: teamReportText, PickedBy: session.PickedByAssistant,
			Picks: []session.TeamPick{all[code].pick()}, Folded: folded}); err != nil {
			t.Fatal(err)
		}
	}
	folded := func(report *teamReport) int {
		return slices.IndexFunc(report.More, func(o teamOffer) bool { return o.WorkspaceID == id && o.Kind == offerMap })
	}
	post(session.TeamPick{WorkspaceID: id, Kind: offerMap})
	row := beatsRow(t, e.report(t, everydayRequest{}))
	after, _ := e.press(t, id, row.Press.Ref)
	if i := folded(after); base.ran != 1 || i < 0 || after.More[i].Done == "" || after.More[i].Press != nil {
		t.Fatalf("ran %d, folded: %+v", base.ran, after.More)
	}
	// A message made after the set-up never offered it, so it has no row.
	post()
	if folded(e.report(t, everydayRequest{})) >= 0 {
		t.Fatal("a row for something the message never offered")
	}
}

// owner is who a place belongs to.
func (e *looksEnv) owner(t *testing.T, id string) string { return e.saved(t, id).OwnerUserID }

func TestTeamPressLeavesAChoiceToTheReport(t *testing.T) {
	e, base, id := musicPlace(t)
	for name, choice := range map[string]folderagenthttp.HomeChoice{
		"no default model": {Action: "Use this model", Digest: "m", Models: []folderagent.HireModel{{}}},
		"no model at all":  {Settings: "/settings"},
		"a Base already":   {Existing: true, Action: "Review adding folder"},
		"nothing to press": {},
	} {
		base.choice = choice
		row := beatsRow(t, e.report(t, everydayRequest{}))
		if row.Press != nil || row.Why == "" || row.Route == "" {
			t.Errorf("%s: %+v", name, row)
		}
	}
	// Answered on the report's own card meanwhile: something else.
	base.choice = plannedBase(e).choice
	ref := beatsRow(t, e.report(t, everydayRequest{})).Press.Ref
	if _, err := e.service.AnswerPremise(t.Context(), e.owner(t, id), id, folderagent.PremiseSomethingElse); err != nil {
		t.Fatal(err)
	}
	if _, notice := e.press(t, id, ref); notice != teamPressChanged || base.ran != 0 {
		t.Fatalf("after something else: %q, ran %d", notice, base.ran)
	}
}

func TestTeamPressSaysWhereAPluginComesFrom(t *testing.T) {
	for want, entry := range map[string]folderagent.InstallEntry{
		"Git 1.2.0, from Ori":                     {Name: "Git", Version: "1.2.0", Publisher: "Ori"},
		"Notion, found by search in claude-extra": {Name: "Notion", Search: true, Marketplace: "claude-extra"},
		"Notion, found by search":                 {Name: "Notion", Search: true},
		"Git":                                     {Name: "Git"},
	} {
		if got := installWords(entry); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}

func TestTeamPressRefusesWhatItDidNotOffer(t *testing.T) {
	e, base, id := musicPlace(t)
	ref := beatsRow(t, e.report(t, everydayRequest{})).Press.Ref
	for _, body := range []string{
		`{"hq":"hq","action":"report_press"}`,
		`{"hq":"hq","action":"report_press","workspace":"x","press":"short"}`,
		`{"hq":"hq","action":"report","workspace":"x"}`,
		`{"hq":"hq","action":"report","press":"` + ref + `"}`,
		`{"hq":"hq","action":"report_press","workspace":"` + id + `","press":"` + ref + `","path":"/tmp"}`,
	} {
		if w := everydayPost(e.h, body); w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d", body, w.Code)
		}
	}
	// Another place, a workspace outside the line, and one in the Trash.
	if _, notice := e.press(t, "hq", ref); notice != teamPressChanged {
		t.Fatalf("outside the line: %q", notice)
	}
	ws, err := e.h.workspaceStore.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	ws.Status = workspace.StatusTrashed
	if err := e.h.workspaceStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	if _, notice := e.press(t, id, ref); notice != teamPressChanged || base.ran != 0 {
		t.Fatalf("trashed: %q, ran %d", notice, base.ran)
	}
}

func TestTeamPressLooksAgainWhereTheReportOffersIt(t *testing.T) {
	e, ids := looksFixture(t, "Code", "Music")
	e.broken[ids["Code"]] = true
	e.lookAll(t)
	first := e.report(t, everydayRequest{})
	again := first.Looks[ids["Code"]]
	if again == nil || again.Label != "Look again" || first.Looks[ids["Music"]] != nil {
		t.Fatalf("looks: %+v", first.Looks)
	}
	asked := len(e.asked)
	e.set(func() { e.broken[ids["Code"]] = false })
	running, notice := e.press(t, ids["Code"], again.Ref)
	if notice != "" || running == nil {
		t.Fatalf("pressed: %q", notice)
	}
	// Its answer was lost and it is pressed again: one look, not two.
	if _, notice := e.press(t, ids["Code"], again.Ref); notice != "" {
		t.Fatalf("again: %q", notice)
	}
	e.arrive(t)
	e.step <- struct{}{}
	e.service.Wait()
	after := e.report(t, everydayRequest{})
	if len(e.asked) != asked+1 || len(after.Looks) != 0 || !strings.HasPrefix(after.Heading, "Everyone has looked.") {
		t.Fatalf("after: %d requests, %+v", len(e.asked)-asked, after)
	}
}

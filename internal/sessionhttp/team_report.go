package sessionhttp

// What the team found: when the line of looks has ended, the person's assistant
// posts one message, and under it stands a card with at most three offers, one
// of each kind, and the rest behind them. The card is read from the places' own
// reports every time. It lists no folder and asks no model, and only which
// offers come first is saved.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
)

// The kinds of offer, in the order the card shows them.
const (
	offerMap      = "map"      // changes the Map
	offerJob      = "job"      // a first job
	offerQuestion = "question" // the manager asks something
)

var offerKinds = []string{offerMap, offerJob, offerQuestion}

const teamReportTitle = "What your team found"

// teamReportText is the message as it is saved. It has to stay true after the
// card has moved on to a later message, so it counts and names nothing.
const teamReportText = "Your team’s looks have ended. Each report is in its manager’s chat."

// teamOffer is one row: what a place's report says, and what it offers. Found
// can hold a model's words or a folder's name, and is only ever shown as text.
type teamOffer struct {
	WorkspaceID string `json:"workspace_id"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Folder      string `json:"folder,omitempty"`
	Manager     string `json:"manager"`
	Character   string `json:"character,omitempty"`
	Found       string `json:"found,omitempty"`
	Does        string `json:"does,omitempty"`
	// Done says what became of an offer that is no longer open.
	Done string `json:"done,omitempty"`
	// Route is the page that holds the report's own card, or what the row
	// itself leads to; Open names the link to it.
	Route string `json:"route"`
	Open  string `json:"open,omitempty"`
	// Press is the row's one press; Why says what its report has to ask first
	// when it has none. Planning is a plan still to be read, and Busy a press
	// or set-up under way.
	Press    *teamPress `json:"press,omitempty"`
	Why      string     `json:"why,omitempty"`
	Planning bool       `json:"planning,omitempty"`
	Busy     bool       `json:"busy,omitempty"`
}

func (o teamOffer) pick() session.TeamPick {
	return session.TeamPick{WorkspaceID: o.WorkspaceID, Kind: o.Kind}
}

// teamReport is the card. Places are the line's own rows, so the card and Quick
// setup count and name the same.
type teamReport struct {
	SessionID string            `json:"session_id"`
	MessageID string            `json:"message_id"`
	MadeAt    time.Time         `json:"made_at"`
	Unread    bool              `json:"unread,omitempty"`
	Heading   string            `json:"heading"`
	Note      string            `json:"note,omitempty"`
	Rows      []teamOffer       `json:"rows"`
	More      []teamOffer       `json:"more,omitempty"`
	Places    []everydayLookRow `json:"places"`
	Running   bool              `json:"running,omitempty"`
	Pending   int               `json:"pending,omitempty"`
	// Looks are the places whose look did not finish and whose report offers
	// another, by workspace.
	Looks map[string]*teamPress `json:"looks,omitempty"`
}

// teamReads is how much of the report a reader needs: Today only its heading, a
// message being opened everything that is quick to read, its card all of it.
type teamReads int

const (
	readHeading teamReads = iota
	readQuick
	readAll
)

// handleTeamReport reads the report, makes one the line could not make before a
// restart, marks its message read, or runs one row's press.
func (h *Handler) handleTeamReport(w http.ResponseWriter, r *http.Request, owner string, req everydayRequest) {
	ctx := r.Context()
	reports := h.looks.deps.Reports
	if reports == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "What your team found is unavailable.")
		return
	}
	var err error
	reads, notice := readAll, ""
	switch req.Action {
	case "report_seen":
		reads, err = readHeading, reports.SeeTeamReport(ctx, owner, req.HQ, req.Message)
	case "report_make":
		reads, err = readQuick, h.missingTeamReport(ctx, owner, req.HQ)
	case "report_press":
		notice, err = h.runTeamPress(ctx, owner, req.HQ, req.Workspace, req.Press)
	}
	// A first look can be in progress before there is any saved report.
	// Only disclose the calling owner's line. Take this sample before the
	// read so a finishing line cannot leave the office stuck with no report.
	mine, _ := h.looks.of(owner, req.HQ)
	running := mine && h.folderManager.TeamLineRunning()
	var report *teamReport
	if err == nil {
		report, err = h.teamReport(ctx, owner, req.HQ, reads)
	}
	if err != nil {
		logger.Warn("Team report could not be read or saved", logger.Fields{"action": req.Action, "error": err.Error()})
		_ = orihttp.RespondError(w, http.StatusInternalServerError, "Ori couldn’t open what your team found. Each report is still in its manager’s chat.")
		return
	}
	answer := map[string]any{"report": report}
	if req.Action == "report" && running {
		answer["running"] = true
	}
	if notice != "" {
		answer["notice"] = notice
	}
	orihttp.WriteJSON(w, answer)
}

// missingTeamReport makes the report on the person's press when the line ended
// without one. It asks no model.
func (h *Handler) missingTeamReport(ctx context.Context, owner, hq string) error {
	h.everydayMu.Lock()
	defer h.everydayMu.Unlock()
	if h.folderManager.TeamLineRunning() {
		return nil
	}
	_, err := h.looks.deps.Reports.TeamReport(ctx, owner, hq)
	if !errors.Is(err, session.ErrNoTeamReport) {
		return err
	}
	return h.postTeamReport(ctx, owner, hq, false)
}

// postTeamReport puts the assistant's message in its conversation. With ask, as
// the line's last turn, its own model picks what comes first; otherwise, and
// whenever that comes to nothing, Ori does: the first of each kind, in Map order.
func (h *Handler) postTeamReport(ctx context.Context, owner, hq string, ask bool) error {
	deps := h.looks.deps
	if deps.Reports == nil || deps.Assistant == nil {
		return nil
	}
	assistant := deps.Assistant(ctx, owner, hq)
	if assistant == "" {
		return errors.New("no assistant to tell what the team found")
	}
	line, err := h.teamLine(ctx, owner, hq, false)
	if err != nil || len(line.Places) == 0 {
		return err
	}
	offers, by := h.teamOffers(ctx, owner, line.Places), session.PickedByOri
	var picks []session.TeamPick
	if ask {
		var asked bool
		if picks, asked = h.askAboutTeam(ctx, owner, hq, offers); asked {
			if h.looks.closing() || h.folderManager.EverydayHQ(ctx, owner) != hq {
				return nil
			}
			switch {
			case len(picks) > 0:
				by = session.PickedByAssistant
			case !h.looks.over():
				by = session.PickedInstead
			}
			// A place may have gone or changed while the model read.
			if line, err = h.teamLine(ctx, owner, hq, false); err != nil {
				return err
			}
			offers = h.teamOffers(ctx, owner, line.Places)
		}
	}
	picks = inOrder(offers, picks)
	var folded []session.TeamPick
	for _, offer := range offers {
		if !slices.Contains(picks, offer.pick()) {
			folded = append(folded, offer.pick())
		}
	}
	_, err = deps.Reports.PostTeamReport(ctx, session.TeamReportInput{Owner: owner, HQ: hq, Agent: assistant,
		Title: teamReportTitle, Content: teamReportText, Picks: picks, Folded: folded, PickedBy: by})
	return err
}

func firstOfEachKind(offers []teamOffer) (first []teamOffer) {
	for _, kind := range offerKinds {
		if i := slices.IndexFunc(offers, func(o teamOffer) bool { return o.Kind == kind }); i >= 0 {
			first = append(first, offers[i])
		}
	}
	return first
}

// teamReport is the report as its places stand now, nil when there is none.
func (h *Handler) teamReport(ctx context.Context, owner, hq string, reads teamReads) (*teamReport, error) {
	saved, err := h.looks.deps.Reports.TeamReport(ctx, owner, hq)
	if errors.Is(err, session.ErrNoTeamReport) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	line, err := h.teamLine(ctx, owner, hq, h.folderManager.TeamLineRunning())
	if err != nil {
		return nil, err
	}
	h.faces(line.Places)
	h.tellApart(line.Places)
	report := &teamReport{SessionID: saved.SessionID, MessageID: saved.MessageID, MadeAt: saved.MadeAt, Unread: saved.SeenAt == nil,
		Places: line.Places, Running: line.Running, Pending: line.Pending, Rows: []teamOffer{}}
	offers := h.teamOffers(ctx, owner, line.Places)
	for _, pick := range saved.Picks {
		if i := slices.IndexFunc(offers, func(o teamOffer) bool { return o.pick() == pick }); i >= 0 {
			report.Rows = append(report.Rows, offers[i])
			offers = slices.Delete(offers, i, i+1)
		} else if row, ok := h.settledOffer(ctx, owner, line.Places, pick); ok {
			report.Rows = append(report.Rows, row)
		}
	}
	report.More = h.withSettled(ctx, owner, line.Places, offers, saved.Folded)
	if reads > readHeading {
		h.presses(ctx, owner, report, reads == readAll)
	}
	report.Heading = teamHeading(line.Places, len(report.Rows))
	report.Note = teamNote(saved.PickedBy, len(report.Rows), len(report.More))
	return report, nil
}

// teamNote says who picked the rows, when there was anything to pick from.
func teamNote(by string, rows, more int) string {
	if rows == 0 || more == 0 {
		return ""
	}
	switch by {
	case session.PickedByAssistant:
		return "Your assistant picked these from what your team found."
	case session.PickedInstead:
		return "Your assistant’s model gave no answer Ori could use, so Ori picked: the first of each kind, in Map order."
	}
	return "Ori picked these: the first of each kind, in Map order."
}

// presses gives each row its press, and each unfinished place its next look.
func (h *Handler) presses(ctx context.Context, owner string, report *teamReport, drawn bool) {
	for _, rows := range [][]teamOffer{report.Rows, report.More} {
		for i := range rows {
			row := &rows[i]
			if row.Done != "" {
				continue
			}
			if h.looks.isPressing(row.WorkspaceID) && row.Kind != offerQuestion {
				row.Done, row.Busy = "Working on it…", true
				continue
			}
			if view, err := h.folderManager.View(ctx, owner, row.WorkspaceID); err == nil {
				row.Press, row.Why, row.Planning = h.pressOf(ctx, owner, *row, view, drawn)
			}
		}
	}
	for _, place := range report.Places {
		if place.State != lookFailed {
			continue
		}
		view, err := h.folderManager.View(ctx, owner, place.WorkspaceID)
		if err != nil {
			continue
		}
		if press := h.lookPress(owner, view); press != nil {
			if report.Looks == nil {
				report.Looks = map[string]*teamPress{}
			}
			report.Looks[place.WorkspaceID] = press
		}
	}
}

// teamHeading counts as Quick setup's card does: of the places the person
// allowed, how many managers finished looking.
func teamHeading(places []everydayLookRow, things int) string {
	allowed, looked := 0, 0
	for _, place := range places {
		switch place.State {
		case session.LookLeftOut:
			continue
		case lookDone:
			looked++
		}
		allowed++
	}
	heading := fmt.Sprintf("%d of %d looked.", looked, allowed)
	switch {
	case looked < allowed:
	case allowed < len(places):
		heading = "Everyone you chose has looked."
	default:
		heading = "Everyone has looked."
	}
	if things == 0 {
		if looked == 0 {
			return heading
		}
		return heading + " Nothing waits for you."
	}
	return heading + " " + []string{"One thing.", "Two things.", "Three things."}[min(things, 3)-1]
}

// teamLine is the line as the message tells it: what the person left out stays
// left out, whatever its own page has done since.
func (h *Handler) teamLine(ctx context.Context, owner, hq string, running bool) (everydayLookLine, error) {
	line, err := h.lookLine(ctx, owner, hq, running)
	for i := range line.Places {
		if row := &line.Places[i]; row.outcome == session.LookLeftOut {
			row.State, row.Text = session.LookLeftOut, ""
		}
	}
	return line, err
}

// teamOffers is what the reports of the places that were looked at offer now,
// in the line's order.
func (h *Handler) teamOffers(ctx context.Context, owner string, places []everydayLookRow) (offers []teamOffer) {
	for _, place := range places {
		if place.State != lookDone || place.outcome != session.LookAllowed {
			continue
		}
		view, err := h.folderManager.View(ctx, owner, place.WorkspaceID)
		if err != nil {
			continue
		}
		for _, offer := range h.offersOf(owner, view) {
			offers = append(offers, offer.of(place, view))
		}
	}
	return offers
}

func (o teamOffer) of(place everydayLookRow, view folderagent.View) teamOffer {
	o.WorkspaceID, o.Name, o.Folder, o.Manager, o.Character = place.WorkspaceID, place.Name, place.Folder, place.Manager, place.Character
	if o.Route = view.Route; o.Route == "" {
		o.Route = "/workspaces/" + url.PathEscape(place.WorkspaceID)
	}
	switch {
	case view.DocumentsFirstLook:
		o.Route += "#documents-first-look"
		o.Open = "Review collections"
	case view.DesktopFirstLook:
		o.Route += "#desktop-workbench"
		o.Open = "Open the Workbench"
	case o.Kind == offerQuestion:
		o.Open = "Answer on its report"
	}
	if o.Done != "" {
		o.Open = ""
	}
	return o
}

// offersOf reads one report: at most one offer of each kind. While it still
// asks its first question, that is all its own card shows, so it is here too.
func (h *Handler) offersOf(owner string, view folderagent.View) (offers []teamOffer) {
	switch {
	case view.DocumentsFirstLook:
		if summary, err := h.folderManager.DocumentsFirstLook(owner, view.WorkspaceID); err == nil && summary.Pending > 0 {
			does := "Reviews a suggested collection. Your files stay where they are."
			if summary.Pending > 1 {
				does = fmt.Sprintf("Reviews %d suggested collections. Your files stay where they are.", summary.Pending)
			}
			offers = append(offers, teamOffer{Kind: offerJob, Found: summary.Observation, Does: does})
		}
		return offers
	case view.DesktopFirstLook:
		if view.WhatItIs == "" {
			return nil
		}
		return []teamOffer{{Kind: offerJob, Found: view.WhatItIs, Does: "Opens the Desktop workbench. Nothing moves until you say so there."}}
	}
	if view.Premise != nil && view.Premise.State == folderagent.PremiseAsked {
		does := view.Premise.Outcome
		if does == "" {
			does = "Asks whether that is right, and then shows the plan."
		}
		return []teamOffer{{Kind: offerMap, Found: view.Premise.Sentence, Does: does}}
	}
	if view.State == folderagent.StateReported && slices.Contains(view.Actions, folderagent.ActionSetUp) {
		if does := planWords(view.Plan); does != "" {
			offers = append(offers, teamOffer{Kind: offerMap, Found: reportFound(view), Does: does})
		}
	}
	if slices.Contains(view.Actions, folderagent.ActionStartNext) && view.NextTicket != nil {
		offers = append(offers, teamOffer{Kind: offerJob, Found: reportFound(view), Does: "Starts the first ticket: " + view.NextTicket.Title})
	}
	if view.Look != nil && view.Look.Case == folderagent.LookQuestion && view.Question != "" {
		offers = append(offers, teamOffer{Kind: offerQuestion, Found: view.Question, Does: "Opens the report to answer. Your answer starts another look."})
	}
	return offers
}

func reportFound(view folderagent.View) string {
	if view.WhatItIs != "" {
		return view.WhatItIs
	}
	return view.FactsLine
}

// memoryOnly are the plan steps that only save words or give advice.
var memoryOnly = []string{folderagent.StepRules, folderagent.StepRemember, folderagent.FolderPlanFilingAdvice}

// planWords names the steps a report's own Set it up would run, "" when it
// would change nothing on the Map.
func planWords(plan *folderagent.PlanView) string {
	if plan == nil || !plan.Runnable {
		return ""
	}
	var steps []string
	changes := false
	for _, step := range plan.Steps {
		if step.Chosen {
			steps = append(steps, step.Title)
			changes = changes || !slices.Contains(memoryOnly, step.Kind)
		}
	}
	if !changes {
		return ""
	}
	return "Sets it up: " + strings.Join(steps, " · ")
}

// settledOffer is a row the report put first whose offer is no longer open: it
// says what became of it, or is not shown.
func (h *Handler) settledOffer(ctx context.Context, owner string, places []everydayLookRow, pick session.TeamPick) (teamOffer, bool) {
	i := slices.IndexFunc(places, func(p everydayLookRow) bool { return p.WorkspaceID == pick.WorkspaceID && p.State == lookDone })
	if i < 0 {
		return teamOffer{}, false
	}
	view, err := h.folderManager.View(ctx, owner, pick.WorkspaceID)
	if err != nil {
		return teamOffer{}, false
	}
	return h.settledRow(places[i], view, pick.Kind)
}

// withSettled is the fold: what is still offered, and what a press on a folded
// row came to, each where its place stands in Map order.
func (h *Handler) withSettled(ctx context.Context, owner string, places []everydayLookRow, offers []teamOffer, folded []session.TeamPick) []teamOffer {
	for _, was := range folded {
		if slices.ContainsFunc(offers, func(o teamOffer) bool { return o.pick() == was }) {
			continue
		}
		if row, ok := h.settledOffer(ctx, owner, places, was); ok {
			offers = append(offers, row)
		}
	}
	at := func(o teamOffer) int {
		place := slices.IndexFunc(places, func(p everydayLookRow) bool { return p.WorkspaceID == o.WorkspaceID })
		return place*len(offerKinds) + slices.Index(offerKinds, o.Kind)
	}
	slices.SortStableFunc(offers, func(a, b teamOffer) int { return at(a) - at(b) })
	return offers
}

func (h *Handler) settledRow(place everydayLookRow, view folderagent.View, kind string) (teamOffer, bool) {
	row := teamOffer{Kind: kind, Found: reportFound(view)}
	if view.Premise != nil {
		row.Found = view.Premise.Sentence
	}
	switch {
	case kind == offerMap && view.State == folderagent.StateSettingUp:
		row.Done, row.Busy = "Setting it up…", true
	case kind == offerMap && view.State == folderagent.StateSetUp && slices.Contains(view.Actions, folderagent.ActionSetUp):
		row.Done = "The set-up stopped part way. Its report has Try again."
	case kind == offerMap && view.State == folderagent.StateSetUp:
		row.Done = "Set up. Nothing in the folder was moved."
		if view.Setup != nil && view.Setup.Receipt != nil && view.Setup.Receipt.Home != nil {
			row.Done = "It’s a Base on the Map now. Nothing in the folder was moved."
			row.Found = ""
		}
	case kind == offerJob && view.DocumentsFirstLook:
		row.Done = "Every suggested collection has your answer."
	case kind == offerJob && view.NextTicket != nil && view.NextTicket.Started:
		row.Done = "Started: " + view.NextTicket.Title
	default:
		return teamOffer{}, false
	}
	return row.of(place, view), true
}

// TeamReportToday is the report's one row for Today: what it says, whether its
// message was read, and the places it covers in their order.
type TeamReportToday struct {
	HQ         string    `json:"hq"`
	Heading    string    `json:"heading"`
	Unread     bool      `json:"unread,omitempty"`
	MadeAt     time.Time `json:"made_at"`
	Workspaces []string  `json:"workspaces"`
	// Assistant is who tells it.
	Assistant string `json:"-"`
}

// TeamReportToday reads the active HQ's report. It changes nothing.
func (h *Handler) TeamReportToday(ctx context.Context, owner string) (TeamReportToday, bool) {
	if h == nil || h.looks.deps.Reports == nil || h.workspaceStore == nil {
		return TeamReportToday{}, false
	}
	hq := h.folderManager.EverydayHQ(ctx, owner)
	if hq == "" {
		return TeamReportToday{}, false
	}
	report, err := h.teamReport(ctx, owner, hq, readHeading)
	if err != nil || report == nil {
		return TeamReportToday{}, false
	}
	out := TeamReportToday{HQ: hq, Heading: report.Heading, Unread: report.Unread, MadeAt: report.MadeAt}
	if h.looks.deps.Assistant != nil {
		out.Assistant = h.looks.deps.Assistant(ctx, owner, hq)
	}
	for _, place := range report.Places {
		if place.State != session.LookLeftOut {
			out.Workspaces = append(out.Workspaces, place.WorkspaceID)
		}
	}
	return out, true
}

// TeamReportUnread is the active HQ when its report waits to be read, for the
// mark on its building.
func (h *Handler) TeamReportUnread(ctx context.Context, owner string) string {
	if h == nil || h.looks.deps.Reports == nil {
		return ""
	}
	hq := h.folderManager.EverydayHQ(ctx, owner)
	if hq == "" {
		return ""
	}
	saved, err := h.looks.deps.Reports.TeamReport(ctx, owner, hq)
	switch {
	case err == nil && saved.SeenAt == nil:
		return hq
	case errors.Is(err, session.ErrNoTeamReport) && !errors.Is(err, session.ErrTeamReportDeleted) && h.teamReportOwed(ctx, owner, hq):
		return hq
	}
	return ""
}

// teamReportOwed is a line that ended without its message, as when Ori was
// stopped. Opening it writes it. With no place left to look at, Quick setup is
// gone from Home, so the building has to lead there.
func (h *Handler) teamReportOwed(ctx context.Context, owner, hq string) bool {
	if h.folderManager.TeamLineRunning() {
		return false
	}
	line, err := h.teamLine(ctx, owner, hq, false)
	return err == nil && slices.ContainsFunc(line.Places, func(place everydayLookRow) bool {
		return place.State == lookDone || place.State == lookFailed
	})
}

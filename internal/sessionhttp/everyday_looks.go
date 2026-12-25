package sessionhttp

// Have everyone look around: one question for the managers Quick setup hired,
// and their first looks one after another on the server. Every look is the same
// one the place's own press starts, with the same checks made again at its turn.
// The answer is saved, so the line outlives the card and a restart, and nothing
// is ever started that the person did not tick.

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// EverydayLooks is what the line needs from the host. Model reads settings and
// the provider registry only; it must not send anything anywhere.
type EverydayLooks struct {
	Places *session.EverydayLookStore
	// Model is the one this manager's look would use now. names asks for the
	// Documents look, which sends one names-only request.
	Model func(workspaceID, agent string, names bool) (LookModel, bool)
	// Hold keeps a workspace's look on that model until released: any other one
	// is refused, so a change made meanwhile sends nothing to it.
	Hold func(workspaceID, pin string) (release func())
	// Positions are the saved places of the buildings on the person's Map.
	Positions func(ctx context.Context, owner string) map[string]LookPoint
	// Reports keeps the assistant's message about what the team found, and
	// Assistant names who writes it: this HQ's own, or "".
	Reports   session.TeamReportStore
	Assistant func(ctx context.Context, owner, hq string) string
	// Base sets up a music report's Base from its row.
	Base TeamBase
}

// LookModel is a model as the question names it, and a witness of where a
// request to it goes.
type LookModel struct{ Model, Pin string }

type LookPoint struct{ X, Y float64 }

// SetEverydayLooks wires the line. Without it nothing offers one.
func (h *Handler) SetEverydayLooks(deps EverydayLooks) { h.looks.deps = deps }

type everydayLooks struct {
	deps      EverydayLooks
	mu        sync.Mutex
	owner, hq string
	stop      bool // after the look under way
	closed    bool // the server is stopping
	// presses runs one press of the report at a time per place, and pressed is
	// where one is under way.
	presses workspace.LockTable
	pressed map[string]bool
	// reading ends the assistant's turn, and is nil outside it.
	reading context.CancelFunc
}

func (l *everydayLooks) begin(owner, hq string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.owner, l.hq, l.stop = owner, hq, false
}

func (l *everydayLooks) of(owner, hq string) (mine, stopping bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	mine = l.owner == owner && l.hq == hq
	return mine, mine && l.stop
}

func (l *everydayLooks) stopAfterThis(owner, hq string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.owner == owner && l.hq == hq {
		l.stop = true
		if l.reading != nil {
			l.reading()
		}
	}
}

func (l *everydayLooks) over() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.stop || l.closed
}

// closing says the server is stopping, and not that the person stopped the line.
func (l *everydayLooks) closing() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.closed
}

func (l *everydayLooks) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	if l.reading != nil {
		l.reading()
	}
}

// everydayLookChoice is one place of the question as the person left it. Review
// and Model are the server's own witnesses, sent back.
type everydayLookChoice struct {
	Review string `json:"review"`
	Model  string `json:"model,omitempty"`
	Allow  bool   `json:"allow,omitempty"`
}

var (
	everydayLookReview = regexp.MustCompile(`^everyday:[0-9a-f]{64}$`)
	everydayLookModel  = regexp.MustCompile(`^([0-9a-f]{64})?$`)
)

func validLookChoices(choices map[string]everydayLookChoice) bool {
	allowed := false
	for id, choice := range choices {
		if id == "" || len(id) > 128 || !everydayLookReview.MatchString(choice.Review) || !everydayLookModel.MatchString(choice.Model) {
			return false
		}
		allowed = allowed || choice.Allow
	}
	return allowed
}

// Where a place stands. Any but lookReady and lookNoModel comes from its look's
// own record, or from the saved answer.
const (
	lookReady   = "ready" // only on the question: a press may start it
	lookWaiting = "waiting"
	lookLooking = "looking"
	lookDone    = "done"
	lookFailed  = "failed"
	lookPending = "not_looked"
	lookReading = "reading" // the assistant's row alone
)

type everydayLookRow struct {
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	// Folder is the place's path, only where two rows share a name.
	Folder    string `json:"folder,omitempty"`
	Manager   string `json:"manager"`
	Character string `json:"character,omitempty"`
	// Documents is the look that lists and sends by its own limits.
	Documents bool   `json:"documents,omitempty"`
	State     string `json:"state"`
	// Text is what the look says of itself: host words or, for Documents, a
	// model's. Always plain text.
	Text string `json:"text,omitempty"`
	// Model is where details go; NoAI is a look that sends nothing.
	Model string `json:"model,omitempty"`
	NoAI  bool   `json:"no_ai,omitempty"`
	// Review, ModelReview and Ticked are the question's, on a ready row.
	Review      string `json:"review,omitempty"`
	ModelReview string `json:"model_review,omitempty"`
	Ticked      bool   `json:"ticked,omitempty"`
	pin         string
	// outcome is the saved one. A place the line passed over, or was told to
	// leave out, can have a look of its own since: the card shows it, but it is
	// no part of what the line found.
	outcome string
}

type everydayLookLine struct {
	Running  bool              `json:"running,omitempty"`
	Stopping bool              `json:"stopping,omitempty"`
	Pending  int               `json:"pending,omitempty"` // allowed, and not looked at
	Places   []everydayLookRow `json:"places"`
	// Assistant is the line's last turn while the line runs: it reads what the
	// others found.
	Assistant *everydayLookRow `json:"assistant,omitempty"`
}

type everydayLooksAnswer struct {
	Line  everydayLookLine  `json:"line"`
	Offer []everydayLookRow `json:"offer,omitempty"`
	// Reader is the assistant's model, named by the question beside the managers'.
	Reader *everydayReader `json:"reader,omitempty"`
	// Ask says nothing was started: what the question said no longer holds.
	Ask bool `json:"ask,omitempty"`
}

var (
	errLookLineOver = errors.New("the line is over")
	errLookLineBusy = errors.New("another line runs")
)

func (h *Handler) handleEverydayLooks(w http.ResponseWriter, r *http.Request, owner string, req everydayRequest) {
	if h.everydayAllowed == nil || !h.everydayAllowed(r, owner) || h.workspaceStore == nil || h.folderManager.EverydayHQ(r.Context(), owner) != req.HQ {
		_ = orihttp.RespondForbidden(w, "Open Quick setup with your active Personal HQ.")
		return
	}
	if h.looks.deps.Places == nil || h.looks.deps.Model == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "Looking around together is unavailable.")
		return
	}
	if req.report() {
		h.handleTeamReport(w, r, owner, req)
		return
	}
	answer, err := h.everydayLooksAnswer(r.Context(), owner, req)
	if errors.Is(err, errLookLineBusy) {
		_ = orihttp.RespondError(w, http.StatusConflict, "Another team is looking around. Try again when it’s done.")
		return
	}
	if err != nil {
		logger.Warn("Team looks could not be read or saved", logger.Fields{"action": req.Action, "error": err.Error()})
		_ = orihttp.RespondError(w, http.StatusInternalServerError, "Ori couldn’t read or save your answer. Nothing new was started.")
		return
	}
	orihttp.WriteJSON(w, answer)
}

func (h *Handler) everydayLooksAnswer(ctx context.Context, owner string, req everydayRequest) (answer everydayLooksAnswer, err error) {
	running := h.folderManager.TeamLineRunning()
	if mine, _ := h.looks.of(owner, req.HQ); running && !mine && (req.Action == "look" || req.Action == "look_rest") {
		return answer, errLookLineBusy
	}
	if req.Action == "look_stop" {
		h.looks.stopAfterThis(owner, req.HQ)
	} else if !running {
		// The question and the press read the folders' owners, so they wait for a
		// setup or a hire. Reading a line that runs does not.
		h.everydayMu.Lock()
		defer h.everydayMu.Unlock()
		switch req.Action {
		case "look":
			answer.Ask, err = h.allowLooks(ctx, owner, req.HQ, req.Looks, req.Reader)
		case "look_rest":
			err = h.startLooks(ctx, owner, req.HQ)
		}
		if err != nil {
			return answer, err
		}
		running = h.folderManager.TeamLineRunning()
	}
	if answer.Line, err = h.lookLine(ctx, owner, req.HQ, running); err != nil {
		return answer, err
	}
	if !running && req.Action != "look_stop" {
		places, err := h.looks.deps.Places.Places(ctx, owner, req.HQ)
		if err != nil {
			return answer, err
		}
		answer.Offer = h.offerLooks(ctx, owner, req.HQ, places)
		if slices.ContainsFunc(answer.Offer, func(row everydayLookRow) bool { return row.State == lookReady }) {
			if _, shown, ok := h.teamReader(ctx, owner, req.HQ); ok {
				answer.Reader = &shown
			}
		}
	}
	if answer.Line.Running {
		answer.Line.Assistant = h.assistantTurn(ctx, owner, req.HQ, answer.Line)
	}
	for _, rows := range [][]everydayLookRow{answer.Line.Places, answer.Offer} {
		h.faces(rows)
		h.tellApart(rows)
	}
	return answer, nil
}

// assistantTurn is the assistant's own row under the line's, when the question
// named its model.
func (h *Handler) assistantTurn(ctx context.Context, owner, hq string, line everydayLookLine) *everydayLookRow {
	reader, err := h.looks.deps.Places.Reader(ctx, owner, hq)
	if err != nil || reader.Model == "" || h.looks.deps.Assistant == nil {
		return nil
	}
	row := everydayLookRow{WorkspaceID: hq, Manager: h.looks.deps.Assistant(ctx, owner, hq), Model: reader.Model, State: lookWaiting}
	if row.Manager == "" || line.Stopping {
		return nil
	}
	if h.looks.isReading() {
		row.State = lookReading
	}
	rows := []everydayLookRow{row}
	h.faces(rows)
	return &rows[0]
}

// tellApart gives rows that share a name their folders, as Your team does.
func (h *Handler) tellApart(rows []everydayLookRow) {
	named := map[string]int{}
	for _, row := range rows {
		named[row.Name]++
	}
	for i := range rows {
		if named[rows[i].Name] < 2 {
			continue
		}
		ws, err := h.workspaceStore.Get(rows[i].WorkspaceID)
		if err != nil || ws == nil {
			continue
		}
		if ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); err == nil && ref != nil {
			rows[i].Folder = ref.Path
		}
	}
}

// faces gives each row its manager's portrait, when it has one.
func (h *Handler) faces(rows []everydayLookRow) {
	if h.agentStore == nil {
		return
	}
	for i := range rows {
		if profile, ok := h.agentStore.GetAgent(rows[i].Manager); ok && profile != nil {
			rows[i].Character = profile.Appearance.CharacterCatalogID()
		}
	}
}

// allowLooks saves the person's answer and starts the line. ask is true, with
// nothing saved or started, when any ticked place is not as the question said.
func (h *Handler) allowLooks(ctx context.Context, owner, hq string, choices map[string]everydayLookChoice, review string) (ask bool, err error) {
	if h.folderManager.TeamLineRunning() {
		return false, nil // the first of two presses
	}
	allowed := 0
	for _, choice := range choices {
		if choice.Allow {
			allowed++
		}
	}
	var places []session.EverydayLookPlace
	for _, row := range h.offerLooks(ctx, owner, hq, nil) {
		choice, asked := choices[row.WorkspaceID]
		if !asked || row.State != lookReady {
			continue
		}
		place := session.EverydayLookPlace{WorkspaceID: row.WorkspaceID, Name: row.Name, Manager: row.Manager,
			Review: row.Review, Model: row.Model, ModelPin: pinWitness(row.pin), Outcome: session.LookLeftOut}
		if choice.Allow {
			if choice.Review != row.Review || choice.Model != row.ModelReview {
				return true, nil
			}
			place.Outcome = session.LookAllowed
			allowed--
		}
		places = append(places, place)
	}
	if allowed != 0 { // one is gone, looked at already, or was never offered
		return true, nil
	}
	reader, asked := h.allowedReader(ctx, owner, hq, review)
	if !asked {
		return true, nil
	}
	if err := h.looks.deps.Places.Replace(ctx, owner, hq, places, reader); err != nil {
		return false, err
	}
	return false, h.startLooks(ctx, owner, hq)
}

// startLooks runs the line over the saved answer's places that have not been
// looked at. h.everydayMu is held, so two presses cannot both get here first.
func (h *Handler) startLooks(ctx context.Context, owner, hq string) error {
	places, err := h.looks.deps.Places.Places(ctx, owner, hq)
	if err != nil {
		return err
	}
	places = slices.DeleteFunc(places, func(p session.EverydayLookPlace) bool { return !h.lookPending(owner, p) })
	if len(places) == 0 || h.folderManager.TeamLineRunning() {
		return nil
	}
	h.looks.begin(owner, hq)
	h.folderManager.RunTeamLine(func(turn folderagent.TeamTurn) { h.runLooks(owner, hq, places, turn) })
	return nil
}

func (h *Handler) runLooks(owner, hq string, places []session.EverydayLookPlace, turn folderagent.TeamTurn) {
	ctx := context.Background()
	logger.Info("Team looks started", logger.Fields{"places": len(places)})
	defer logger.Info("Team looks ended", logger.Fields{"places": len(places)})
	h.lookAround(ctx, owner, hq, places, turn)
	// Still the line's: whoever reads that it has ended finds the message there.
	// A line the server cut short has none, and nothing makes one at startup.
	if h.looks.closing() || h.folderManager.EverydayHQ(ctx, owner) != hq {
		return
	}
	if err := h.postTeamReport(ctx, owner, hq, true); err != nil {
		logger.Warn("What the team found was not posted", logger.Fields{"error": err.Error()})
	}
}

func (h *Handler) lookAround(ctx context.Context, owner, hq string, places []session.EverydayLookPlace, turn folderagent.TeamTurn) {
	for _, place := range places {
		if h.looks.over() {
			return
		}
		release := func() {}
		var skipped string
		err := turn(folderagent.RecordKey{WorkspaceID: place.WorkspaceID}, func() (err error) {
			skipped, release, err = h.startPlaceLook(ctx, owner, hq, place)
			return err
		})
		release()
		if errors.Is(err, errLookLineOver) {
			return
		}
		if skipped != "" {
			logger.Info("Team look skipped", logger.Fields{"workspace_id": place.WorkspaceID, "reason": skipped})
			if err := h.looks.deps.Places.Skip(ctx, owner, hq, place.WorkspaceID, skipped); err != nil {
				logger.Warn("Team look skip was not saved", logger.Fields{"workspace_id": place.WorkspaceID, "error": err.Error()})
			}
		}
	}
}

// startPlaceLook is one place's turn: everything the question said is checked
// again, and nothing is recorded, ticketed or pinned when it no longer holds.
func (h *Handler) startPlaceLook(ctx context.Context, owner, hq string, place session.EverydayLookPlace) (skipped string, release func(), err error) {
	release = func() {}
	h.everydayMu.Lock()
	defer h.everydayMu.Unlock()
	if h.looks.over() || h.folderManager.EverydayHQ(ctx, owner) != hq {
		return "", release, errLookLineOver
	}
	if h.looked(owner, place.WorkspaceID) {
		return "", release, folderagent.ErrWrongState // its own press was first
	}
	refused := func(why string) (string, func(), error) { return why, release, folderagent.ErrWrongState }
	look, start, ok := h.startableLook(ctx, owner, place.WorkspaceID)
	if !ok || look.Review() != place.Review {
		return refused(session.LookChanged)
	}
	model, uses, ok := h.modelOfLook(look)
	if !ok {
		return refused(session.LookNoModel)
	}
	if pinWitness(model.Pin) != place.ModelPin {
		return refused(session.LookModelChanged)
	}
	if uses && h.looks.deps.Hold != nil {
		release = h.looks.deps.Hold(place.WorkspaceID, model.Pin)
	}
	if err := start(ctx, look); err != nil {
		if h.looked(owner, place.WorkspaceID) {
			return "", release, err
		}
		return refused(session.LookChanged)
	}
	return "", release, nil
}

func (h *Handler) looked(owner, id string) bool {
	_, err := h.folderManager.Record(owner, id)
	return !errors.Is(err, folderagent.ErrNoRecord)
}

func (h *Handler) lookPending(owner string, place session.EverydayLookPlace) bool {
	return place.Outcome == session.LookAllowed && h.lookPlaceStands(owner, place.WorkspaceID) && !h.looked(owner, place.WorkspaceID)
}

// lookPlaceStands is false for a workspace that is gone or in the Trash.
func (h *Handler) lookPlaceStands(owner, id string) bool {
	ws, err := h.workspaceStore.Get(id)
	return err == nil && ws != nil && ws.OwnerUserID == owner && (ws.Status == "" || ws.Status == workspace.StatusActive)
}

// looksHQ is the active Personal HQ when its line still has this place to look
// around, passed it over, or is there now. It reads the saved answer and the
// place's own record.
func (h *Handler) looksHQ(ws *workspace.Workspace) string {
	if h.looks.deps.Places == nil || (ws.Status != "" && ws.Status != workspace.StatusActive) {
		return ""
	}
	ctx := context.Background()
	hq := h.folderManager.EverydayHQ(ctx, ws.OwnerUserID)
	if hq == "" {
		return ""
	}
	if chosen, err := h.looks.deps.Places.Chosen(ctx, ws.OwnerUserID, hq, ws.ID); err != nil || !chosen {
		return ""
	}
	if rec, err := h.folderManager.Record(ws.OwnerUserID, ws.ID); !errors.Is(err, folderagent.ErrNoRecord) && (err != nil || rec.State != folderagent.StateLooking) {
		return ""
	}
	return hq
}

// modelOfLook is where this look would send what it reads. Desktop's sends
// nothing, so it needs no model.
func (h *Handler) modelOfLook(look folderagent.EverydayLook) (model LookModel, uses, ok bool) {
	policy := h.folderManager.KnownRootPolicy(look.Root)
	if policy == folderlook.RootDesktop {
		return LookModel{}, false, true
	}
	model, ok = h.looks.deps.Model(look.WorkspaceID, look.Agent, policy == folderlook.RootDocuments)
	return model, true, ok && model.Pin != ""
}

// offerLooks is the question: every place Quick setup added that has a manager,
// in Map order. One already looked at stands as it is, and one without a model
// cannot be ticked. last is the last answer: what was left out stays unticked.
func (h *Handler) offerLooks(ctx context.Context, owner, hq string, last []session.EverydayLookPlace) []everydayLookRow {
	names := map[string]string{"documents": "Documents", "downloads": "Downloads", "desktop": "Desktop"}
	var rows []everydayLookRow
	for _, folder := range h.everydayRows(owner, hq, nil) {
		if folder.WorkspaceID == "" || folder.Manager == "" {
			continue
		}
		ws, err := h.workspaceStore.Get(folder.WorkspaceID)
		if err != nil || ws == nil || ws.SharedData[everydayRootKey] == nil {
			continue
		}
		row := everydayLookRow{WorkspaceID: folder.WorkspaceID, Name: folder.Name, Manager: folder.Manager, Documents: folder.Key == "documents"}
		if name := names[folder.Key]; name != "" {
			row.Name = name
		}
		if h.looked(owner, row.WorkspaceID) {
			if h.standing(ctx, owner, &row) {
				rows = append(rows, row)
			}
			continue
		}
		look, _, ok := h.startableLook(ctx, owner, row.WorkspaceID)
		if !ok {
			continue
		}
		model, uses, ok := h.modelOfLook(look)
		row.Manager, row.Model, row.NoAI, row.pin = look.Agent, model.Model, !uses, model.Pin
		if !ok {
			row.State, row.Model = session.LookNoModel, ""
			rows = append(rows, row)
			continue
		}
		row.State, row.Review = lookReady, look.Review()
		if uses {
			row.ModelReview = lookModelReview(owner, hq, row.WorkspaceID, model)
		}
		row.Ticked = !slices.ContainsFunc(last, func(p session.EverydayLookPlace) bool {
			return p.WorkspaceID == row.WorkspaceID && p.Outcome == session.LookLeftOut
		})
		rows = append(rows, row)
	}
	var points map[string]LookPoint
	if h.looks.deps.Positions != nil {
		points = h.looks.deps.Positions(ctx, owner)
	}
	return inMapOrder(rows, points)
}

// lookMapRow is how close two buildings' tops are when they stand in one row of
// the Map: half a building's height.
const lookMapRow = 85

// inMapOrder is the order the looks run in: down the Map's rows, and left to
// right in each. A place the person's Map has no saved position for comes after
// those, in the order the card lists it.
func inMapOrder(rows []everydayLookRow, points map[string]LookPoint) []everydayLookRow {
	var placed, rest []everydayLookRow
	for _, row := range rows {
		if _, ok := points[row.WorkspaceID]; ok {
			placed = append(placed, row)
		} else {
			rest = append(rest, row)
		}
	}
	at := func(row everydayLookRow) LookPoint { return points[row.WorkspaceID] }
	slices.SortStableFunc(placed, func(a, b everydayLookRow) int { return cmp.Compare(at(a).Y, at(b).Y) })
	for start := 0; start < len(placed); {
		end := start + 1
		for end < len(placed) && at(placed[end]).Y-at(placed[start]).Y < lookMapRow {
			end++
		}
		slices.SortStableFunc(placed[start:end], func(a, b everydayLookRow) int { return cmp.Compare(at(a).X, at(b).X) })
		start = end
	}
	return append(placed, rest...)
}

// lookLine is where the last answer's places stand. It reads saved records:
// no folder is listed and no model is asked.
func (h *Handler) lookLine(ctx context.Context, owner, hq string, running bool) (everydayLookLine, error) {
	mine, stopping := h.looks.of(owner, hq)
	line := everydayLookLine{Running: running && mine, Stopping: running && stopping, Places: []everydayLookRow{}}
	places, err := h.looks.deps.Places.Places(ctx, owner, hq)
	if err != nil {
		return line, err
	}
	for _, place := range places {
		if !h.lookPlaceStands(owner, place.WorkspaceID) {
			continue
		}
		row := everydayLookRow{WorkspaceID: place.WorkspaceID, Name: place.Name, Manager: place.Manager, State: place.Outcome,
			Model: place.Model, NoAI: place.Model == "" && place.Outcome != session.LookNoModel}
		row.outcome = place.Outcome
		switch {
		case h.looked(owner, place.WorkspaceID): // by the line, or by its own press since
			if !h.standing(ctx, owner, &row) {
				continue
			}
		case place.Outcome != session.LookAllowed:
		case line.Running && !line.Stopping:
			row.State = lookWaiting
			line.Pending++
		default:
			row.State = lookPending
			line.Pending++
		}
		line.Places = append(line.Places, row)
	}
	return line, nil
}

// standing words a place's own look, from its record.
func (h *Handler) standing(ctx context.Context, owner string, row *everydayLookRow) bool {
	view, err := h.folderManager.View(ctx, owner, row.WorkspaceID)
	if err != nil {
		return false
	}
	switch {
	case view.Waiting:
		row.State = lookWaiting
		return true
	case view.State == folderagent.StateLooking:
		row.State = lookLooking
		return true
	case view.State == folderagent.StateFailed:
		row.State, row.Text = lookFailed, view.Failure
		return true
	}
	rec, err := h.folderManager.Record(owner, row.WorkspaceID)
	if err != nil && view.State == folderagent.StateSetUp {
		row.State, row.Text = lookDone, view.FactsLine // a Base now: only its receipt is left
		return true
	}
	if err != nil {
		return false
	}
	row.State, row.Text = lookDone, view.FactsLine
	problem := view.ModelSentence
	if rec.DocumentsLook != nil || rec.DesktopLook != nil {
		row.Text = view.WhatItIs
	}
	if rec.DocumentsLook != nil && rec.DocumentsLook.Advice != nil {
		problem = rec.DocumentsLook.Advice.Problem
	}
	// A look that reached a limit is saved as reported, with Ori's own facts.
	if problem == "" {
		problem = folderagent.LookCutShort(rec)
	}
	if problem != "" {
		row.State, row.Text = lookFailed, strings.TrimSpace(problem+" "+row.Text)
	}
	return true
}

// lookModelReview is something only this server can write, so a press names the
// model the person was shown. After a restart the question is asked again.
func lookModelReview(owner, hq, id string, model LookModel) string {
	mac := hmac.New(sha256.New, everydayReaderSecret)
	mac.Write([]byte("look\x00" + owner + "\x00" + hq + "\x00" + id + "\x00" + model.Model + "\x00" + model.Pin))
	return fmt.Sprintf("%x", mac.Sum(nil))
}

// pinWitness is what is saved of a model's destination, to compare with later.
func pinWitness(pin string) string {
	if pin == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(pin)))
}

package sessionhttp

// The one press a row of the team's report has. It runs the action that place's
// own report offers now, through the same service call, with the checks that
// report's own button passes. A press names a workspace and the reference the
// server gave its row, which stands for exactly what the row listed.

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
)

// TeamBase draws and runs a music report's own Set up Base as if its first
// question had its Yes. Drawing answers and writes nothing.
type TeamBase interface {
	DrawWithYes(ctx context.Context, owner string, key folderagent.RecordKey) (folderagenthttp.HomeChoice, error)
	PressWithYes(ctx context.Context, owner string, key folderagent.RecordKey, digest string) (folderagenthttp.HomeChoice, error)
}

// teamDrawLimit bounds one plan's drawing: it can ask for a release's facts.
const teamDrawLimit = 20 * time.Second

const (
	teamPressChanged = "Something changed since this was shown, so nothing ran. This is how it stands now."
	teamPressFailed  = "That could not be run. Open its report to see how it stands."
	teamNothingYet   = "Nothing is installed or created until you press."
)

// teamPress is a row's one press, with what it will do. Ref stands for the
// workspace, the action and the plan listed here.
type teamPress struct {
	Label string `json:"label"`
	Ref   string `json:"ref"`
	// Steps are what the press runs, in order; Installs and Hires name each
	// plugin and each agent with its model.
	Steps    []string `json:"steps,omitempty"`
	Installs []string `json:"installs,omitempty"`
	Hires    []string `json:"hires,omitempty"`
	Notes    []string `json:"notes,omitempty"`

	run func(context.Context) (string, error)
}

func newTeamPress(workspaceID, action, plan, label string, run func(context.Context) (string, error)) *teamPress {
	sum := sha256.Sum256([]byte("team-press/v1\x00" + workspaceID + "\x00" + action + "\x00" + plan))
	return &teamPress{Label: label, Ref: fmt.Sprintf("%x", sum), run: run}
}

// pressOf is the row's press, or why its report has to be opened instead.
// drawn is false for a quick read, which leaves a Base's plan for later.
func (h *Handler) pressOf(ctx context.Context, owner string, offer teamOffer, view folderagent.View, drawn bool) (press *teamPress, why string, planning bool) {
	key := folderagent.RecordKey{WorkspaceID: view.WorkspaceID}
	switch offer.Kind {
	case offerMap:
		if h.folderManager.HomeFirstWithYes(owner, key) {
			if !drawn {
				return nil, "", true
			}
			press, why = h.basePress(ctx, owner, key)
			return press, why, false
		}
		press, why = h.setUpPress(owner, key, view)
	case offerJob:
		if slices.Contains(view.Actions, folderagent.ActionStartNext) && view.NextTicket != nil {
			press = newTeamPress(view.WorkspaceID, "start", view.NextTicket.ID, "Start", func(ctx context.Context) (string, error) {
				_, err := h.folderManager.StartNext(ctx, owner, view.WorkspaceID)
				return "", err
			})
		}
	}
	return press, why, false
}

func (h *Handler) basePress(ctx context.Context, owner string, key folderagent.RecordKey) (*teamPress, string) {
	base := h.looks.deps.Base
	if base == nil {
		return nil, "Open its report to set it up."
	}
	ctx, cancel := context.WithTimeout(ctx, teamDrawLimit)
	defer cancel()
	choice, err := base.DrawWithYes(ctx, owner, key)
	var refusal *folderagent.Refusal
	switch {
	case errors.As(err, &refusal):
		return nil, refusal.Message
	case err != nil:
		return nil, "Its plan can’t be read right now. Open its report to see it."
	case choice.Existing:
		return nil, "You have a Base for these already. Its report reviews adding this folder, step by step."
	case len(choice.Models) > 0 || choice.Settings != "":
		return nil, "Ori needs a model for this first. Its report asks which."
	case choice.Plan == nil || choice.Digest == "":
		return nil, "Open its report to set it up."
	}
	press := newTeamPress(key.WorkspaceID, "base", choice.Digest, choice.Action, func(ctx context.Context) (string, error) {
		done, err := base.PressWithYes(ctx, owner, key, choice.Digest)
		return done.Notice, err
	})
	for _, step := range choice.Plan.Steps {
		line := step.Title
		if step.Chip != "" {
			line += " (" + step.Chip + ")"
		}
		press.Steps = append(press.Steps, line)
	}
	press.Notes = append(press.Notes, choice.Plan.Access)
	if tools := choice.Plan.Tools; tools != nil && tools.Why != "" {
		press.Notes = append(press.Notes, tools.Why)
	}
	if choice.PluginDisclosure != nil || (choice.Plan.Tools != nil && choice.Plan.Tools.Step != "") {
		press.Notes = append(press.Notes, "Its report lists what each plugin may do.")
	}
	if mate := choice.Plan.Assistant; mate != nil {
		press.Notes = append(press.Notes, mate.Detail, "To leave "+mate.Name+" out, open its report.")
	}
	press.Notes = append(press.Notes, choice.Next, teamNothingYet)
	return press, ""
}

// setUpPress is Set it up on the plan the report shows, with its own ticks.
func (h *Handler) setUpPress(owner string, key folderagent.RecordKey, view folderagent.View) (*teamPress, string) {
	plan := view.Plan
	if plan == nil || !plan.Runnable || plan.Digest == "" || plan.Handoff != "" {
		return nil, "Open its report to set it up."
	}
	req := folderagent.SetUpRequest{PlanDigest: plan.Digest, HireFaces: map[string]string{},
		Yes: view.Premise != nil && view.Premise.State == folderagent.PremiseAsked}
	press := newTeamPress(key.WorkspaceID, "set_up", plan.Digest, "Set it up", func(ctx context.Context) (string, error) {
		_, err := h.folderManager.SetUpAt(ctx, owner, key, req)
		return "", err
	})
	for _, step := range plan.Steps {
		if step.Chosen {
			press.Steps = append(press.Steps, step.Title)
		}
	}
	for _, entry := range plan.Installs {
		press.Installs = append(press.Installs, installWords(entry))
	}
	for _, hire := range plan.Hires {
		if hire.Model == "" || hire.Model == folderagent.NoModelYet {
			return nil, "Ori needs a model for the agents this hires first. Its report asks which."
		}
		name := hire.Key
		if name == "" {
			name = hire.Name
		}
		req.HireFaces[name] = hire.Character
		press.Hires = append(press.Hires, hire.Name+", on "+hire.Model)
	}
	if plan.HiresNote != "" {
		press.Hires = append(press.Hires, plan.HiresNote)
	}
	press.Notes = []string{teamNothingYet}
	return press, ""
}

// installWords names a plugin with where it comes from, as its report does.
func installWords(entry folderagent.InstallEntry) string {
	words := strings.TrimSpace(entry.Name + " " + entry.Version)
	switch {
	case entry.Search && entry.Marketplace != "":
		return words + ", found by search in " + entry.Marketplace
	case entry.Search:
		return words + ", found by search"
	case entry.Publisher != "":
		return words + ", from " + entry.Publisher
	}
	return words
}

// lookPress looks again where the place's report offers that itself: Try again
// after a failed look, or asking the lead who could not look.
func (h *Handler) lookPress(owner string, view folderagent.View) *teamPress {
	if view.Look == nil || !slices.Contains(view.Actions, folderagent.ActionLookFurther) ||
		(view.Look.Case != folderagent.LookRetry && view.Look.Case != folderagent.LookAskLead) {
		return nil
	}
	rec, err := h.folderManager.Record(owner, view.WorkspaceID)
	if err != nil {
		return nil
	}
	return newTeamPress(view.WorkspaceID, "look", strconv.Itoa(rec.Revision), "Look again", func(ctx context.Context) (string, error) {
		_, err := h.folderManager.LookFurther(ctx, owner, view.WorkspaceID, nil, "")
		return "", err
	})
}

// runTeamPress runs the press ref stands for, and says what the person should
// know beside the row. A started press finishes when the page goes away, and a
// second one waits for it and then finds its row settled.
func (h *Handler) runTeamPress(ctx context.Context, owner, hq, workspaceID, ref string) (notice string, err error) {
	ctx = context.WithoutCancel(ctx)
	defer h.looks.presses.Lock(workspaceID)()
	line, err := h.teamLine(ctx, owner, hq, false)
	if err != nil {
		return "", err
	}
	i := slices.IndexFunc(line.Places, func(p everydayLookRow) bool { return p.WorkspaceID == workspaceID })
	if i < 0 || line.Places[i].outcome != session.LookAllowed {
		return teamPressChanged, nil
	}
	place := line.Places[i]
	if place.State == lookWaiting || place.State == lookLooking {
		return "", nil // it is looking again already
	}
	view, err := h.folderManager.View(ctx, owner, workspaceID)
	if err != nil {
		return teamPressChanged, nil
	}
	if place.State == lookFailed {
		if press := h.lookPress(owner, view); press != nil && press.Ref == ref {
			return runTeamAction(ctx, workspaceID, press)
		}
		return teamPressChanged, nil
	}
	for _, offer := range h.offersOf(owner, view) {
		if press, _, _ := h.pressOf(ctx, owner, offer, view, true); press != nil && press.Ref == ref {
			h.looks.pressing(workspaceID, true)
			defer h.looks.pressing(workspaceID, false)
			return runTeamAction(ctx, workspaceID, press)
		}
	}
	// The same press made twice finds what the first one did.
	for _, kind := range []string{offerMap, offerJob} {
		if settled, ok := h.settledRow(place, view, kind); ok && settled.Done != "" {
			return "", nil
		}
	}
	return teamPressChanged, nil
}

func runTeamAction(ctx context.Context, workspaceID string, press *teamPress) (string, error) {
	notice, err := press.run(ctx)
	if err == nil {
		return notice, nil
	}
	logger.Warn("Team report press ran nothing", logger.Fields{"workspace_id": workspaceID, "label": press.Label, "error": err.Error()})
	var refusal *folderagent.Refusal
	switch {
	case errors.As(err, &refusal):
		return refusal.Message, nil
	case errors.Is(err, folderagent.ErrWrongState), errors.Is(err, folderagent.ErrPremiseOwed),
		errors.Is(err, personalassistant.ErrFolderPlanChanged), errors.Is(err, folderagent.ErrNoRecord):
		return teamPressChanged, nil
	}
	return teamPressFailed, nil
}

// pressing marks a place whose press is under way, so a message opened again
// meanwhile says so and offers no second one.
func (l *everydayLooks) pressing(id string, on bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.pressed == nil {
		l.pressed = map[string]bool{}
	}
	if on {
		l.pressed[id] = true
	} else {
		delete(l.pressed, id)
	}
}

func (l *everydayLooks) isPressing(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.pressed[id]
}

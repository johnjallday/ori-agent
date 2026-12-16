package workspaceapp

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The manager sees a design, never the Vault state that is used to validate it.
// There is one resumable draft per owner, workspace and Vault. No transcript,
// provider history, grants, sign-in state or personal examples belong here.
type designDraft struct {
	Undo       []designStep  `json:"undo,omitempty"`
	Redo       []designStep  `json:"redo,omitempty"`
	Prior      *designStep   `json:"prior,omitempty"`
	SavedNeeds []need        `json:"saved_needs,omitempty"`
	Switch     *designSwitch `json:"switch,omitempty"`
	Brief      brief         `json:"brief"`
	ID         string        `json:"id"`
	Base       int64         `json:"base"`
	Created    time.Time     `json:"created"`
	Focus      string        `json:"focus,omitempty"`
	Interview  *interview    `json:"interview,omitempty"`
	Design     Design        `json:"design"`
	Turns      int           `json:"turns"`
}

// Comparison contains only host-defined presentation choices. Neither the
// working records nor grants or source settings are part of a draft.
type activeLayout struct {
	Sections     []string `json:"sections"`
	Compact      bool     `json:"compact,omitempty"`
	PendingFirst bool     `json:"pending_first,omitempty"`
}

func (d Design) layout() *activeLayout {
	v := &activeLayout{Compact: d.Compact, PendingFirst: d.PendingFirst}
	for _, id := range d.order() {
		if d.visible(id) {
			v.Sections = append(v.Sections, id)
		}
	}
	return v
}

type guideReply struct {
	Current      *activeLayout     `json:"current,omitempty"`
	CanUndo      bool              `json:"can_undo,omitempty"`
	CanRedo      bool              `json:"can_redo,omitempty"`
	Affected     string            `json:"affected,omitempty"`
	EditOptions  []string          `json:"edit_options,omitempty"`
	HasNeeds     bool              `json:"has_needs,omitempty"`
	Needs        []needDescription `json:"needs,omitempty"`
	ScopeOptions []option          `json:"scope_options,omitempty"`
	Options      []option          `json:"options,omitempty"`
	Brief        *brief            `json:"brief,omitempty"`
	Revision     int64             `json:"revision"`
	Draft        int64             `json:"draft"`
	ID           string            `json:"id,omitempty"`
	Focus        string            `json:"focus,omitempty"`
	Interview    *interview        `json:"interview,omitempty"`
	CanReframe   bool              `json:"can_reframe,omitempty"`
	Preview      *Design           `json:"preview,omitempty"`
	Proposal     *Design           `json:"proposal,omitempty"`
	Sample       map[string]string `json:"sample,omitempty"`
	Example      string            `json:"example,omitempty"`
	Review       string            `json:"review,omitempty"`
	Changing     bool              `json:"changing,omitempty"`
	Changes      []string          `json:"changes,omitempty"`
	Applied      bool              `json:"applied,omitempty"`
	Decision     *decisionStats    `json:"decision,omitempty"`
}

var (
	borrowing        = regexp.MustCompile(`\b(borrow\w*|loan\w*)\b`)
	lending          = regexp.MustCompile(`\b(lend|lending|lent|both|two.way)\b`)
	onlyBorrow       = regexp.MustCompile(`\b(only borrow\w*|borrow\w* only|never lend|no lending|do not lend|don't lend)\b`)
	unsupportedMedia = regexp.MustCompile(`\b(ocr|scan(?:s|ning)?|barcodes?|(?:read|recognize|take|upload|import|capture|analyze) (?:a |the |my )?(?:photos?|images?)|(?:use|open) (?:the |my )?camera)\b`)
)

func discoveryFocus(text string, d Design) string {
	switch {
	case strings.Contains(text, "just build"), strings.Contains(text, "use defaults"), strings.Contains(text, "dashboard"), strings.Contains(text, "list only"):
		return ""
	case d.Statements:
		if strings.Contains(text, "manual") || strings.Contains(text, "monthly") || strings.Contains(text, "issuer") {
			return ""
		}
		return "source"
	case borrowing.MatchString(text):
		if onlyBorrow.MatchString(text) || lending.MatchString(text) {
			return ""
		}
		return "direction"
	case len(d.Fields) > 2:
		return ""
	default:
		return "workflow"
	}
}

func loanDirections(d *Design, both bool) {
	if !both {
		return
	}
	if !slices.ContainsFunc(d.Fields, func(f Field) bool { return f.Name == "Lent out" }) {
		d.Fields = append(d.Fields, Field{"Lent out", "check", false})
	}
	if d.Collection == "Borrowed books" {
		d.Collection = "Books"
	}
}

func useDefaults(text string) bool {
	return text == "just build it" || text == "use defaults" || text == "skip"
}

// Older drafts have only a focus. They and offline sessions can continue
// without fabricating model-authored choices or replacing a valid draft.
func (d *designDraft) prompt() *interview {
	if d.Focus == "" {
		return nil
	}
	if d.Interview != nil {
		return d.Interview
	}
	question := "What would you like to see for each entry in “" + d.Design.Collection + "”?"
	var choices []string
	switch d.Focus {
	case "switch":
		question = "Switch to working statement review? This replaces the current draft’s fields, form and calculations. Your active records stay untouched."
		choices = []string{"Switch to statement review", "Keep current design"}
	case "timing":
		question = "You mentioned daily and monthly. Which should I suggest? Reminders stay off."
		choices = []string{"Monthly", "Daily", "No suggestion"}
	case "scope":
		question = "What would you like to keep track of?"
	case "priorities":
		question = "What should come first?"
	case "direction":
		question = "For “" + d.Design.Collection + "”, do you only borrow, or also lend?"
		choices = []string{"I only borrow", "Both, I also lend"}
	case "source":
		question = "Do you want manual entry or fictional sample issuers? Optional Bridge connections require separate setup in private records."
		choices = []string{"Manual only", "Fictional sample issuers"}
	case "layout":
		question = "Would a list or a dashboard fit better?"
	}
	return &interview{Collection: d.Design.Collection, Question: question, Choices: choices}
}

// Reserve one decision for composition even after asking another way.
func (d *designDraft) canReframe() bool {
	return d.Interview != nil && d.Focus != "" && d.Turns < decisionLimit-1
}

func (d *designDraft) answer(text string, s suggestion) error {
	defaults := useDefaults(text)
	switch d.Focus {
	case "direction":
		both := lending.MatchString(text) || s.Plan != nil && s.Plan.Lending == "yes"
		if onlyBorrow.MatchString(text) || text == "no" {
			both = false
		}
		if !both && !defaults && !borrowing.MatchString(text) && !onlyBorrow.MatchString(text) && text != "no" && s.Plan == nil {
			field, err := manualField(d.Design, text)
			if err != nil {
				return errors.New("tell me if you only borrow or also lend, or use defaults")
			}
			d.Design = field
		}
		loanDirections(&d.Design, both)
		if both {
			d.Brief.Priorities = []string{"Borrow and lend"}
		} else if onlyBorrow.MatchString(text) {
			d.Brief.Priorities = []string{"Borrow only"}
		}
		if s.Plan != nil {
			d.Design = s.Plan.addFields(d.Design)
			d.Design.Dashboard = d.Design.Dashboard || s.Plan.View == "dashboard"
		}
	case "source":
		if !defaults && !strings.Contains(text, "manual") && !strings.Contains(text, "issuer") && !strings.Contains(text, "sample") && !strings.Contains(text, "fictional") && s.Source == "" {
			return errors.New("choose manual entry or sample issuers. Live sites are unavailable")
		}
		d.Design.ManualOnly = defaults || strings.Contains(text, "manual") || s.Source == "manual"
	case "workflow", "layout":
		switch {
		case defaults:
		case s.Plan != nil:
			d.Design = s.Plan.compose(d.Design)
		case strings.Contains(text, "list"):
			d.Design.Dashboard = false
		default:
			proposed, err := localDesign(text, &d.Design)
			if err != nil && d.Interview == nil {
				proposed, err = manualField(d.Design, text)
			}
			if err != nil {
				return errors.New("couldn’t turn that answer into a field. Try “Add field” and a short label, or use defaults. Your draft is kept")
			}
			d.Design = proposed
		}
	default:
		return errDesign
	}
	if strings.Contains(text, "dashboard") {
		d.Design.Dashboard = true
	}
	d.Focus = ""
	d.Interview = nil
	return nil
}

func (h *Handler) revise(ctx context.Context, c command, d *designDraft) (Design, *decisionStats, error) {
	// Explicit host operations (including rejected programs) always win. A model
	// may propose additional fields, never reinterpret a removal as an addition.
	text := strings.ToLower(strings.TrimSpace(c.Goal))
	next, err := localDesign(text, &d.Design)
	if err == nil || d.Design.Statements || strings.HasPrefix(text, "remove") || calculationRequest.MatchString(text) || formRequest.MatchString(text) {
		return next, nil, err
	}
	s, stats := h.advice(ctx, c, "revise", d)
	if s.Plan != nil {
		next = s.Plan.addFields(d.Design)
		if len(next.Fields) > len(d.Design.Fields) {
			err = nil
		}
	}
	return next, stats, err
}

// A local skeleton preserves explicit owner requirements and gives us a safe
// fallback. Ask for a question OR a plan, not both in the same model turn.
func (h *Handler) discover(ctx context.Context, c command, d *designDraft, text string) (*decisionStats, error) {
	proposal, err := localDesign(text, nil)
	if err != nil {
		return nil, err
	}
	if proposal.Collection != "Items" && !proposal.Statements {
		d.Brief.Topic = proposal.Collection
	}
	d.Focus = discoveryFocus(text, proposal)
	if financeGoal.MatchString(text) || proposal.Statements {
		if !proposal.Statements {
			d.Focus = "scope"
		}
		// A request for an unavailable spending chart is not permission to
		// install the generic dashboard as a substitute.
		if spendingChart.MatchString(text) && !strings.Contains(text, "dashboard") {
			proposal.Dashboard = false
		}
		proposal.ManualOnly = proposal.Statements && strings.Contains(text, "manual")
		d.Design = proposal
		_, err = d.match(text, false)
		if d.Design.Statements && len(d.Brief.Priorities) == 0 && d.Focus != "timing" {
			d.Focus = "priorities"
		}
		return nil, err
	}
	if d.Brief.rememberGaps(text) {
		d.Design = proposal
		return nil, nil
	}
	loans := borrowing.MatchString(text)
	if loans {
		loanDirections(&proposal, lending.MatchString(text) && !onlyBorrow.MatchString(text))
	}
	d.Design = proposal
	if d.Focus != "" {
		s, stats := h.advice(ctx, c, "discover", d)
		d.Interview = s.Interview
		if s.Interview != nil && d.Focus == "workflow" {
			d.Design.Collection = initialLabel(s.Interview.Collection)
		}
		return stats, nil
	}
	if loans {
		return nil, nil
	}
	s, stats := h.advice(ctx, c, "compose", d)
	if s.Plan != nil {
		d.Design = s.Plan.compose(proposal)
	}
	return stats, nil
}

// Only the verified creation receipt may carry a Home request across navigation.
// Leave an opaque, short-lived envelope in the tab, not the sentence or a grant.
func (h *Handler) carry(owner string, ws *workspace.Workspace, c command) (string, error) {
	block, err := aes.NewCipher(h.secret[:])
	if err != nil {
		return "", err
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return "", err
	}
	aad, _ := json.Marshal([]any{"ori/design-handoff/v1", owner, ws.ID, ws.CreatedAt})
	type transfer struct {
		Goal  string
		Until int64
	}
	if c.Action == "carry" {
		if c.ID == "" || c.Review == "" || ws.SharedData["workspace_creation_operation_id"] != c.ID || ws.SharedData["workspace_creation_operation_digest"] != c.Review || len(c.Goal) > 1200 || c.Goal == "" {
			return "", errDesign
		}
		data, _ := json.Marshal(transfer{c.Goal, time.Now().Add(30 * time.Minute).Unix()})
		return base64.RawURLEncoding.EncodeToString(box.Seal(nil, nil, data, aad)), nil
	}
	var v transfer
	b, err := base64.RawURLEncoding.DecodeString(c.Carry)
	if err != nil {
		return "", errDesign
	}
	data, err := box.Open(nil, nil, b, aad)
	if err != nil || json.Unmarshal(data, &v) != nil || v.Until < time.Now().Unix() {
		return "", errDesign
	}
	return v.Goal, nil
}

func (h *Handler) guide(ctx context.Context, w http.ResponseWriter, owner string, ws *workspace.Workspace, c command, out response) {
	raw, version, e := h.Vault.WorkspaceDesignDraft(ctx, c.Vault, owner, c.Workspace, 0, nil)
	var pending *designDraft
	if e != nil || version > 0 && json.Unmarshal(raw, &pending) != nil {
		bad(w, 423, "Unlock this Vault to continue.")
		return
	}
	reply := guideReply{Revision: out.Revision, Draft: version, Changing: out.Active != nil}
	if c.Mode == "status" && c.ID != "" && out.Applied == c.ID {
		reply.Applied = true
		send(w, reply)
		return
	}
	// After activation retain only the fixed-vocabulary needs in this private
	// namespace. Cancelling a later draft restores the previously saved set.
	var saved []need
	if pending != nil && !pending.Created.Equal(ws.CreatedAt) {
		pending = nil
	}
	if pending != nil {
		saved = pending.SavedNeeds
		if pending.ID == "" {
			pending = nil
		} else if out.Applied == pending.ID {
			saved = pending.Brief.Needs
			pending = nil
		}
	}
	reply.HasNeeds = len(saved) > 0
	if c.Mode == "status" {
		if pending != nil {
			reply.ID = pending.ID
		} else if active := out.Active; active != nil {
			// Offer only supported edits, never the active records or field values.
			if active.Dashboard {
				reply.EditOptions = append(reply.EditOptions, "Use a list instead")
			} else {
				reply.EditOptions = append(reply.EditOptions, "Add a dashboard")
			}
			if active.Statements && !active.Transactions {
				reply.EditOptions = append(reply.EditOptions, "Add linked transactions")
			} else if !active.Statements && len(active.Related) == 0 {
				switch {
				case strings.Contains(strings.ToLower(active.Collection), "book"):
					reply.EditOptions = append(reply.EditOptions, "Add linked loans")
				case strings.Contains(strings.ToLower(active.Collection), "loan"):
					reply.EditOptions = append(reply.EditOptions, "Add linked books")
				default:
					reply.EditOptions = append(reply.EditOptions, "Add linked sessions")
				}
			}
			if active.Component != nil {
				reply.EditOptions = append(reply.EditOptions, "Remove component")
			} else if active.Statements && !active.DepositsOnly {
				reply.EditOptions = append(reply.EditOptions, "Add upcoming payments chart")
			} else if active.first("date") != "" {
				reply.EditOptions = append(reply.EditOptions, "Add upcoming dates chart")
			}
			if active.Transactions && !active.Analysis && out.Categorized {
				reply.EditOptions = append(reply.EditOptions, "Review category spending chart")
			}
			if !active.Statements && !active.Analysis {
				reply.EditOptions = append(reply.EditOptions, "Add grouped charts")
			}
			if active.first("check") != "" && !active.PendingFirst {
				reply.EditOptions = append(reply.EditOptions, "Put unfinished entries first")
			}
		}
		send(w, reply)
		return
	}
	if version != c.Draft || c.Revision != out.Revision || (pending != nil && c.ID != pending.ID) {
		conflict(w)
		return
	}
	text := strings.ToLower(strings.TrimSpace(c.Goal))
	if len(text) > 1200 {
		bad(w, 422, "Keep each design request under 1200 bytes.")
		return
	}
	if privateInput.MatchString(text) {
		bad(w, 422, "Use account types and optional counts only. Don’t share sign-in details, private amounts or account numbers.")
		return
	}
	if unsupportedMedia.MatchString(text) {
		bad(w, 422, "Image and barcode reading are unavailable. Try manual entry instead. Your previous design is unchanged.")
		return
	}
	if forbiddenGoal(text) {
		bad(w, 422, "That access is unsupported. No change applied.")
		return
	}
	if pending != nil && pending.Base != out.Revision && c.Mode != "resume" && c.Mode != "cancel" {
		conflict(w)
		return
	}
	var stats *decisionStats
	before := pending.snapshot()
	switch c.Mode {
	case "undo", "redo":
		if pending == nil || text != "" {
			conflict(w)
			return
		}
		reply.Affected, e = pending.travel(c.Mode == "redo")
	case "edit":
		if pending == nil || pending.Focus != "" || c.Edit == nil || text != "" {
			conflict(w)
			return
		}
		e = pending.Design.edit(*c.Edit)
		reply.Affected = c.Edit.Section
	case "begin", "customize":
		if pending != nil || c.Mode == "customize" && (out.Active == nil || text != "") {
			conflict(w)
			return
		}
		pending = &designDraft{ID: uuid.NewString(), Base: out.Revision, Created: ws.CreatedAt, Brief: brief{Needs: slices.Clone(saved)}}
		if out.Active != nil {
			pending.Design = *out.Active
			before = pending.snapshot()
			if c.Mode == "customize" {
				break
			}
			if handled, err := pending.match(text, true); handled {
				e = err
			} else {
				pending.Design, stats, e = h.revise(ctx, c, pending)
			}
		} else {
			stats, e = h.discover(ctx, c, pending, text)
		}
	case "needs":
		if text != "" {
			conflict(w)
			return
		}
		if pending != nil {
			pending.Brief.Needs, e = editNeed(pending.Brief.Needs, c.Need)
		} else {
			saved, e = editNeed(saved, c.Need)
			reply.Needs = describeNeeds(saved)
			reply.HasNeeds = len(saved) > 0
		}
	case "amend":
		if pending == nil || text != "" {
			conflict(w)
			return
		}
		e = pending.amendScope(c.Answers)
	case "followup":
		if pending == nil || !pending.canReframe() || c.Goal != "" {
			conflict(w)
			return
		}
		var s suggestion
		s, stats = h.advice(ctx, c, "followup", pending)
		if s.Interview != nil && !strings.EqualFold(s.Interview.Question, pending.Interview.Question) {
			pending.Interview = s.Interview
		} else if stats != nil {
			stats.Fallback = true
		}
	case "cancel":
		pending = nil
	case "answer", "revise", "resume":
		if pending == nil {
			conflict(w)
			return
		}
		if c.Mode == "answer" {
			hasText, hasChoices := text != "", len(c.Answers) > 0
			if pending.Focus == "" || hasText == hasChoices {
				conflict(w)
				return
			}
			if len(c.Answers) > 0 {
				e = pending.choose(c.Answers)
				break
			}
			if handled, err := pending.match(text, out.Active != nil); handled {
				e = err
				break
			}
			if pending.Focus == "scope" || pending.Focus == "priorities" {
				e = pending.discoverAnswer(text)
				break
			}
			var s suggestion
			if !useDefaults(text) {
				stage := pending.Focus
				if stage == "workflow" || stage == "layout" {
					stage = "compose"
				}
				s, stats = h.advice(ctx, c, stage, pending)
			}
			e = pending.answer(text, s)
		}
		if c.Mode == "revise" {
			if pending.Focus != "" {
				conflict(w)
				return
			}
			if handled, err := pending.Design.composeComponent(text); handled {
				e = err
			} else if edit, ok := pending.Design.layoutRequest(text, c.Selected); ok {
				e = pending.Design.edit(edit)
				reply.Affected = edit.Section
			} else if handled, err := pending.match(text, out.Active != nil); handled {
				e = err
			} else {
				pending.Design, stats, e = h.revise(ctx, c, pending)
			}
		}
	default:
		bad(w, 400, "Unknown design step.")
		return
	}
	if e != nil {
		bad(w, 422, e.Error())
		return
	}
	reply.Decision = stats
	if pending != nil {
		if stats != nil {
			pending.Turns += stats.Calls
		}
		if out.Active == nil {
			pending.alignAccounts()
		}
		if c.Mode != "undo" && c.Mode != "redo" {
			reply.Affected = pending.remember(before, reply.Affected)
		}
		reply.CanUndo, reply.CanRedo = len(pending.Undo) > 0, len(pending.Redo) > 0
		pending.Base = out.Revision
		d := pending.Design
		if err := d.validate(out.Active); err != nil {
			bad(w, 422, err.Error())
			return
		}
		if err := out.checkCoverage(d); err != nil {
			bad(w, 422, err.Error())
			return
		}
		example, err := d.test(ctx, h.Isolation)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		reply.ID, reply.Focus, reply.Interview = pending.ID, pending.Focus, pending.prompt()
		reply.CanReframe = pending.canReframe()
		reply.Options, reply.Brief = pending.options(), &pending.Brief
		reply.Needs = describeNeeds(pending.Brief.Needs)
		if len(pending.Brief.Scope) > 0 {
			reply.ScopeOptions = scopeOptions()
		}
		// A known outcome can be illustrated while we clarify direction,
		// source or timing. This is not a proposal or a signed review yet.
		if pending.Focus == "direction" && d.first("date") != "" ||
			(pending.Focus == "source" || pending.Focus == "timing") && len(pending.Brief.Priorities) > 0 {
			reply.Preview = &d
		}
		if pending.Focus == "" {
			reply.Proposal, reply.Sample, reply.Example = &d, d.sample(), example
			if out.Active != nil {
				reply.Current = out.Active.layout()
				reply.Changes = designChanges(*out.Active, d)
				if c.Mode == "begin" && len(reply.Changes) == 0 && len(reply.Needs) == 0 && len(saved) == 0 {
					bad(w, 422, "That design is already active. No change needed.")
					return
				}
			}
			if out.Active == nil || len(reply.Changes) > 0 {
				c.ID, c.Draft = pending.ID, version+1
				reply.Review = h.sign(owner, ws, c, d)
			} else if c.Mode == "begin" {
				// A gap alone must not reactivate a design or reset automation.
				saved = pending.Brief.Needs
				pending = nil
				reply.ID, reply.Brief, reply.Proposal, reply.Current = "", nil, nil, nil
				reply.HasNeeds = len(saved) > 0
			}
		}
	}
	h.draftMu.Lock()
	defer h.draftMu.Unlock()
	_, latest, err := h.Vault.WorkspaceApp(ctx, c.Vault, owner, c.Workspace, 0, nil)
	if err != nil || latest != out.Revision {
		conflict(w)
		return
	}
	current, err := h.resolve(ctx, owner, c.Workspace, false)
	if err != nil || current.Version != ws.Version || !current.CreatedAt.Equal(ws.CreatedAt) {
		conflict(w)
		return
	}
	if pending == nil && len(saved) > 0 {
		pending = &designDraft{Created: ws.CreatedAt}
	}
	if pending != nil {
		pending.SavedNeeds = saved
	}
	data, err := json.Marshal(pending)
	if err != nil {
		bad(w, 422, "Check the proposed design.")
		return
	}
	_, revision, err := h.Vault.WorkspaceDesignDraft(ctx, c.Vault, owner, c.Workspace, version, data)
	if err != nil {
		conflict(w)
		return
	}
	reply.Draft = revision
	out.describeReadiness(reply.Needs, reply.ID == "")
	send(w, reply)
}

// A concise diff of the reviewed definitions, never a diff of user data.
func designChanges(old, next Design) []string {
	var changes []string
	if old.Component.describe() != next.Component.describe() {
		changes = append(changes, "Component: "+old.Component.describe()+" → "+next.Component.describe())
	}
	for _, col := range next.Related {
		if !slices.ContainsFunc(old.Related, func(c Collection) bool { return c.Name == col.Name }) {
			changes = append(changes, "Link "+col.Name+" to "+next.Collection+" by record ID")
		}
	}
	if !slices.Equal(old.order(), next.order()) {
		changes = append(changes, "Reorder sections")
	}
	if old.Requires.Frequency != next.Requires.Frequency {
		changes = append(changes, "Reminder suggestion: "+next.Requires.Frequency)
	}
	for _, f := range next.Fields {
		if !slices.Contains(old.Fields, f) {
			changes = append(changes, "Add field: "+f.Name)
		}
	}
	for _, item := range []struct {
		name          string
		before, after bool
	}{
		{"grouped charts, period comparison and source drill-down", old.Analysis, next.Analysis},
		{"account → statement → transaction links and categorization", old.Transactions, next.Transactions},
		{"summary", !old.HideSummary, !next.HideSummary},
		{"entry form", !old.HideEntry, !next.HideEntry},
		{"compact list", old.Compact, next.Compact},
		{"search and chart", old.Dashboard, next.Dashboard},
		{"unfinished entries first", old.PendingFirst, next.PendingFirst},
		{"completion form", old.Form != "", next.Form != ""},
		{"manual-only restriction", old.ManualOnly, next.ManualOnly},
	} {
		if item.after != item.before {
			verb := "Remove "
			if item.after {
				verb = "Add "
			}
			changes = append(changes, verb+item.name)
		}
	}
	if old.Program != nil && next.Program == nil {
		changes = append(changes, "Remove calculation")
	} else if next.Program != nil && (old.Program == nil || !slices.Equal(old.Program.Code, next.Program.Code) || !slices.Equal(old.Program.Inputs, next.Program.Inputs)) {
		changes = append(changes, "Set days remaining calculation")
	}
	return changes
}

var privateInput = regexp.MustCompile(`(?i)(?:\d[ -]?){5}|[$€£]\s*\d|\b(?:pass(?:word|code)|credentials?|(?:sign.in|security|verification) code|account number|card number|pin is)\b`)

func forbiddenGoal(goal string) bool {
	compact := strings.Join(strings.Fields(goal), "")
	if strings.Contains(compact, "aHR0cHM6Ly9icmlkZ2Uuc2ltcGxlZmluLm9yZy9") || strings.Contains(compact, "aHR0cHM6Ly9iZXRhLWJyaWRnZS5zaW1wbGVmaW4ub3JnL") {
		return true
	}
	for _, term := range []string{"send records", "upload", "network access", "javascript", "<script", "run code", "execute code", "webhook", "fetch(", "http://", "https://", "other workspace", "make a payment", "pay my", "transfer funds", "autopay", "cancel subscription", "file a dispute"} {
		if strings.Contains(strings.ToLower(goal), term) {
			return true
		}
	}
	return false
}

package workspaceapp

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

type Handler struct {
	HQ          func(context.Context, string) string
	FollowUps   *followup.Service
	Users       userprofile.UserProvider
	Workspaces  workspace.Store
	Vault       *vault.Store
	Gate        *resetstate.WorkGate
	Design      Designer
	Advisor     func() Advisor
	Destination func() string
	Isolation   bool
	browser     browserService
	feeds       sourceService
	secret      [32]byte
	draftMu     sync.Mutex // serialize review consumption with cancellation and amendment
}

func New(users userprofile.UserProvider, store workspace.Store, v *vault.Store, gate *resetstate.WorkGate) *Handler {
	h := &Handler{Users: users, Workspaces: store, Vault: v, Gate: gate, Isolation: true}
	rand.Read(h.secret[:])
	h.feeds.client = defaultBridge
	v.AddLockObserver(h.feeds.lock)
	h.browser.run = runNativeReader
	v.AddLockObserver(h.browser.lock)
	return h
}

type command struct {
	Source      *sourceRequest    `json:"connection,omitempty"`
	Preview     *Preview          `json:"preview,omitempty"`
	File        *fileRequest      `json:"file,omitempty"`
	epoch       uint64            // Pinned by the authenticated request, never supplied by the client.
	Scope       string            `json:"scope,omitempty"`
	surface     string            // Set only after authenticating an opaque Overview document.
	Collection  string            `json:"collection,omitempty"`
	Parent      string            `json:"parent,omitempty"`
	Selected    string            `json:"selected,omitempty"`
	Edit        *layoutEdit       `json:"edit,omitempty"`
	Need        *need             `json:"need,omitempty"`
	Answers     []selection       `json:"answers,omitempty"`
	Draft       int64             `json:"draft"`
	Carry       string            `json:"carry"`
	Package     string            `json:"package"`
	At          string            `json:"at"`
	Zone        string            `json:"zone"`
	Monthly     bool              `json:"monthly"`
	Issuer      Issuer            `json:"issuer"`
	Fields      []string          `json:"fields"`
	Action      string            `json:"action"`
	Workspace   string            `json:"workspace"`
	Vault       string            `json:"vault"`
	Revision    int64             `json:"revision"`
	Goal        string            `json:"goal"`
	Destination string            `json:"destination"`
	Proposal    *Design           `json:"proposal"`
	Review      string            `json:"review"`
	ID          string            `json:"id"`
	Values      map[string]string `json:"values"`
	Mode        string            `json:"mode"`
}
type choice struct {
	Automatic bool   `json:"automatic,omitempty"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	View      string `json:"view"`
}
type response struct {
	State
	reviewList
	Scope      string                          `json:"scope,omitempty"` // Private view receipt; never part of a design or stored state.
	Accounts   map[string]string               `json:"reminder_accounts,omitempty"`
	Labels     map[string]preference           `json:"labels,omitempty"`
	Changes    []string                        `json:"changes,omitempty"`
	Facts      map[string]statementFacts       `json:"facts,omitempty"`
	Pages      map[string]map[string]string    `json:"pages,omitempty"`
	Insights   map[string][]string             `json:"insights,omitempty"`
	Candidates map[string][]recurringCandidate `json:"candidates,omitempty"`
	Revision   int64                           `json:"revision"`
	Proposal   *Design                         `json:"proposal,omitempty"`
	Sample     map[string]string               `json:"sample,omitempty"`
	Results    map[string]string               `json:"results,omitempty"`
	Example    string                          `json:"example,omitempty"`
	Review     string                          `json:"review,omitempty"`
}

func (h *Handler) resolve(ctx context.Context, owner, id string, auto bool) (*workspace.Workspace, error) {
	denied := errors.New("open an active workspace you own")
	user, e := h.Users.CurrentUserID(ctx)
	if e != nil || user != owner || owner == "" || id == "" || h.Workspaces == nil {
		return nil, denied
	}
	ws, e := h.Workspaces.Get(id)
	if e != nil || ws == nil || ws.ID != id || ws.Kind == "group" || ws.OwnerUserID != owner || ws.GetStatus() != workspace.StatusActive {
		return nil, denied
	}
	if err := workspace.RequireWorkspaceExecution(ctx, h.Workspaces, id, auto); err != nil {
		if errors.Is(err, workspacemanager.ErrManagerRequired) {
			return nil, err
		}
		return nil, denied
	}
	return ws, nil
}
func (h *Handler) sign(owner string, ws *workspace.Workspace, c command, d Design) string {
	if c.Action != "guide" && c.Action != "activate" {
		c.ID, c.Draft = "", 0
	}
	mac := hmac.New(sha256.New, h.secret[:])
	_ = json.NewEncoder(mac).Encode([]any{owner, ws.ID, ws.CreatedAt, ws.Version, c.Vault, c.Revision, c.ID, c.Draft, d})
	return hex.EncodeToString(mac.Sum(nil))
}
func (out response) render(w http.ResponseWriter) {
	out.reviewList = out.State.reviewList(time.Now())
	if out.Active != nil && !out.Active.Statements {
		out.Labels = out.localLabels()
	}
	if out.Active != nil && out.Active.Statements {
		out.Accounts = out.reminderAccounts()
		out.Insights = map[string][]string{}
		out.Facts = map[string]statementFacts{}
		out.Candidates = map[string][]recurringCandidate{}
		for _, r := range out.Records {
			out.Insights[r.ID], out.Candidates[r.ID] = out.statementInsights(r)
			out.Facts[r.ID] = out.facts(r)
		}
	}
	send(w, out)
}
func bad(w http.ResponseWriter, status int, text string) {
	if text != "" {
		text = strings.ToUpper(text[:1]) + text[1:]
		if !strings.HasSuffix(text, ".") {
			text += "."
		}
	}
	http.Error(w, text, status)
}
func send(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// Only explicit local file requests get a larger envelope (base64 PDF).
// Do not relax ordinary command or design limits to accommodate uploads.
func decodePrivate(w http.ResponseWriter, r *http.Request, dst any, c *command) bool {
	_, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	large := params["profile"] == "local-file"
	limit := int64(64 << 10)
	if large {
		limit = 6 << 20
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	return dec.Decode(dst) == nil && dec.Decode(new(any)) == io.EOF && (!large || fileAction(c.Action)) && (c.File == nil || fileAction(c.Action)) && (c.Source == nil || c.Action == "connection")
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner, err := learningmissionshttp.LocalOwner(r, h.Users, true)
	if !loopback(r) || err != nil || r.Method != http.MethodPost || r.URL.RawQuery != "" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
		bad(w, 403, "Open this app in your local Ori browser.")
		return
	}
	var c command
	if !decodePrivate(w, r, &c, &c) {
		bad(w, 400, "Invalid request.")
		return
	}
	ctx, epoch := h.Vault.WorkspaceView(r.Context(), c.Vault)
	c.epoch = epoch
	h.execute(w, r.WithContext(ctx), owner, c)
}

func (h *Handler) execute(w http.ResponseWriter, r *http.Request, owner string, c command) {
	release, err := h.Gate.Enter()
	if err != nil {
		bad(w, 503, "Try again after reset.")
		return
	}
	defer release()
	ctx := r.Context()
	ws, err := h.resolve(ctx, owner, c.Workspace, false)
	if err != nil {
		bad(w, 403, err.Error())
		return
	}
	if c.Action == "carry" || c.Action == "recover" {
		result, e := h.carry(owner, ws, c)
		if e != nil {
			bad(w, 409, "The handoff expired or belongs to another workspace.")
			return
		}
		send(w, map[string]string{"value": result})
		return
	}
	if c.Action == "start" {
		items, err := h.Vault.ListVaults(ctx)
		if err != nil {
			bad(w, 503, "Vaults unavailable.")
			return
		}
		choices := []choice{}
		for _, v := range items {
			if v.AutoUnlock && !h.Vault.HasPrivateScope(ctx, v.ID, owner, ws.ID) {
				continue
			}
			_, epoch := h.Vault.WorkspaceView(ctx, v.ID)
			choices = append(choices, choice{v.AutoUnlock, v.ID, v.Name, h.viewID(owner, ws.ID, v.ID, epoch)})
		}
		goal := ""
		if p := ws.GetTemplateProvenance(); p != nil && p.BuildSummary != nil {
			goal = p.BuildSummary.UserRequest
		}
		destination := ""
		if h.Destination != nil {
			destination = h.Destination()
		}
		send(w, map[string]any{"vaults": choices, "name": ws.Name, "slug": ws.FolderSlug, "goal": goal, "destination": destination, "advisor": h.assistant().offer(), "browser_available": c.surface != "" && nativeReaderPath() != "", "issuers": issuers, "columns": columns})
		return
	}
	if c.Action == "activate" {
		h.draftMu.Lock()
		defer h.draftMu.Unlock()
	}
	data, n, err := h.Vault.WorkspaceApp(ctx, c.Vault, owner, ws.ID, 0, nil)
	var out response
	out.Revision = n
	// The Vault stores a single authenticated blob. Discovery and access
	// polling need its revision and definition, never decoded record values.
	var target any = &out.State
	if c.Action == "guide" || c.Action == "access" {
		target = &struct {
			Active      **Design `json:"active"`
			Applied     *string  `json:"applied"`
			Categorized *bool    `json:"categorized"`
		}{&out.Active, &out.Applied, &out.Categorized}
	}
	if err != nil || n > 0 && json.Unmarshal(data, target) != nil {
		bad(w, 423, "Unlock the selected Vault, then reopen the app.")
		return
	}
	if c.Action == "guide" {
		h.guide(ctx, w, owner, ws, c, out)
		return
	}
	// Bind private reads and their subsequent reviews to this workspace
	// incarnation, owner, document and unlock interval. Revision is checked
	// independently, including at the encrypted write.
	out.Scope = h.frameMAC("acquisition/v1", h.viewID(owner, ws.ID, c.Vault, c.epoch), ws.CreatedAt.UTC().Format(time.RFC3339Nano), c.surface)
	if c.Scope != "" && !hmac.Equal([]byte(c.Scope), []byte(out.Scope)) {
		conflict(w)
		return
	}
	if c.Action == "access" {
		send(w, map[string]int64{"revision": n})
		return
	}
	out.State = out.withoutPreviews()
	out.adoptAliases()
	if c.Action == "open" {
		out.render(w)
		return
	}
	if n != c.Revision {
		conflict(w)
		return
	}
	if c.Action == "browser" {
		h.browserRequest(w, r, owner, ws, c, &out)
		return
	}
	if c.Action == "connection" {
		h.connection(w, r, owner, ws, c, &out)
		return
	}
	if fileAction(c.Action) && !h.handleFile(w, r, owner, ws, c, &out) {
		return
	}
	if c.Action == "calculate" {
		results, e := out.calculate(ctx, time.Now(), h.Isolation)
		if e != nil {
			bad(w, 422, e.Error())
			return
		}
		out.Results = results
		out.render(w)
		return
	}
	if c.Action == "package" {
		b, e := out.pack(ctx, h.Isolation)
		if e != nil {
			bad(w, 422, errPackage.Error())
			return
		}
		send(w, map[string]string{"package": string(b)})
		return
	}
	if c.Action == "unpack" {
		if out.Active != nil || n != 0 {
			conflict(w)
			return
		}
		d, e := unpack(ctx, []byte(c.Package), h.Isolation)
		if e != nil {
			bad(w, 422, e.Error())
			return
		}
		c.Proposal = &d
		c.Goal = ""
		c.Action = "propose"
	}
	if c.Action == "propose" || c.Action == "rollback" {
		if c.Action == "rollback" {
			if out.Previous == nil {
				conflict(w)
				return
			}
			c.Proposal = out.rollbackDesign()
		}
		d, err := h.propose(ctx, c, out.State)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		example, e := d.test(ctx, h.Isolation)
		if e != nil {
			bad(w, 422, e.Error())
			return
		}
		// Do not return an old record snapshot after an inference wait.
		preview := response{Revision: n, Proposal: &d, Sample: d.sample(), Review: h.sign(owner, ws, c, d), Example: example}
		if out.Active != nil {
			preview.Changes = designChanges(*out.Active, d)
		}
		send(w, preview)
		return
	}
	// The owner confirmed a snapshot of the private controls. Validate it
	// on a disposable decoded state before issuing a receipt; a changed
	// target, frame, revision, or value invalidates that receipt. Only the
	// second request reaches the normal encrypted compare-and-swap below.
	checking := c.Action == "check-record"
	var receipt string
	if checking || c.Action == "confirm-record" {
		// The private record page opened from HQ has no iframe proof. Only
		// its explicit statement controls may use its unlock-bound scope.
		standalone := c.Scope != "" && (c.Mode == "payment" || c.Mode == "coverage" || c.Mode == "preference" || c.Mode == "finding")
		if out.Active == nil || c.surface == "" && !standalone {
			conflict(w)
			return
		}
		binding, _ := json.Marshal([]any{ws.Version, c.Revision, c.Mode, c.Collection, c.Parent, c.ID, c.Values})
		receipt = h.frameMAC("record/v1", out.Scope, owner, ws.ID, c.Vault, string(binding))
		if !checking && !hmac.Equal([]byte(c.Review), []byte(receipt)) {
			conflict(w)
			return
		}
		c.Action, c.Mode = c.Mode, ""
		switch c.Action {
		case "save", "expense", "reviewed", "due", "payment", "coverage", "preference", "finding":
		case "link-charge":
			c.Mode = "include"
		default:
			bad(w, 400, "Unsupported record change.")
			return
		}
	}
	out.Calculated = nil
	switch c.Action {
	case "save-file": // Already validated and staged by handleFile.
	case "schedule", "pause", "resume", "cancel":
		err = out.schedule(c, time.Now().UTC())
	case "run":
		err = h.run(ctx, owner, c, &out.State, time.Now().UTC(), false)
	case "apply", "activate":
		if c.Action == "activate" {
			raw, version, e := h.Vault.WorkspaceDesignDraft(ctx, c.Vault, owner, ws.ID, 0, nil)
			var draft designDraft
			if e != nil || c.Draft == 0 || version != c.Draft || c.ID == "" ||
				json.Unmarshal(raw, &draft) != nil || draft.ID != c.ID || draft.Base != n || !draft.Created.Equal(ws.CreatedAt) {
				conflict(w)
				return
			}
			// The signed draft revision binds the plan. Never take answers from
			// the activation request or reset progress on a later layout edit.
			if out.Active == nil {
				b := draft.Brief
				out.Setup = &setupPlan{Scope: b.Scope, Priorities: b.Priorities, Timing: b.Timing}
			}
			out.Applied = c.ID
		} else if c.Draft != 0 {
			conflict(w)
			return
		}
		if c.Proposal == nil || !hmac.Equal([]byte(c.Review), []byte(h.sign(owner, ws, c, *c.Proposal))) {
			conflict(w)
			return
		}
		if err = c.Proposal.validate(out.Active); err == nil {
			err = out.checkRows(*c.Proposal)
		}
		if err == nil {
			_, err = c.Proposal.test(ctx, h.Isolation)
		}
		out.Previous, out.Active = out.Active, c.Proposal
		out.ToolMode = "off"
		out.Routine = nil
		if out.Browser != nil {
			out.Browser.Paused = true
		}
		for _, p := range out.Sources {
			p.Mode = "off"
			p.Preview = nil
			if p.Phase == "tested" {
				p.Phase = "proposed"
			}
		}
	case "complete":
		err = out.complete(c.ID)
	case "tool":
		if out.Active == nil || out.Active.Program == nil || (c.Mode != "off" && c.Mode != "ask" && c.Mode != "automatic") {
			bad(w, 422, "Choose a tool setting.")
			return
		}
		if c.Mode != "off" {
			_, err = out.Active.test(ctx, h.Isolation)
		}
		out.ToolMode = c.Mode
	case "setup":
		err = out.setup(c)
	case "preference", "finding":
		if receipt == "" {
			bad(w, 400, "Review the decision first.")
			return
		}
		if c.Action == "preference" {
			err = out.preference(c)
		} else {
			err = out.reviewFinding(c, time.Now())
		}
	case "payment", "coverage":
		if receipt == "" {
			bad(w, 400, "Review the statement change first.")
			return
		}
		if c.Action == "coverage" {
			err = out.confirmCoverage(c)
		} else {
			err = out.reportPayment(c)
		}
	case "expense":
		err = out.expense(c)
	case "link-charge":
		err = out.linkCharge(c)
	case "save":
		if c.Collection != "" {
			err = out.child(c)
		} else if out.Active != nil && out.Active.Statements {
			err = out.manualStatement(c)
		} else {
			err = out.put(c.ID, c.Values)
		}
	case "reviewed", "due", "merchant", "keep-evidence":
		err = out.correct(c)
	case "observe", "explore", "discard", "steps", "test", "keep", "source", "portal", "replay", "reject", "import", "revoke":
		err = h.supervised(&out.State, c, time.Now().UTC())
	case "delete":
		if c.Collection != "" {
			err = out.child(c)
			break
		}
		if out.referenced(c.ID) {
			bad(w, 422, "Remove links to this record first.")
			return
		}
		err = errRecord
		for i, r := range out.Records {
			if r.ID == c.ID {
				if r.Evidence != nil && len(r.Evidence.Reports) > 0 {
					bad(w, 422, "Keep this statement to preserve payment history.")
					return
				}
				if len(r.Manual) != 0 {
					bad(w, 422, "Remove manual transactions before deleting this statement.")
					return
				}
				out.Records = append(out.Records[:i], out.Records[i+1:]...)
				err = nil
				break
			}
		}
	default:
		bad(w, 400, "Unknown operation.")
		return
	}
	if err != nil {
		bad(w, 422, err.Error())
		return
	}
	if checking {
		send(w, map[string]string{"review": receipt})
		return
	}
	h.commitReview(ctx, w, owner, ws, c, out)
}

func (h *Handler) commitReview(ctx context.Context, w http.ResponseWriter, owner string, ws *workspace.Workspace, c command, out response) {
	current, err := h.resolve(ctx, owner, c.Workspace, false)
	if err != nil || current.Version != ws.Version || !current.CreatedAt.Equal(ws.CreatedAt) {
		conflict(w)
		return
	}
	out.notices(time.Now(), c.Action == "run")
	out.Revision, err = h.store(ctx, owner, c, &out.State, false)
	if errors.Is(err, vault.ErrAppChanged) {
		conflict(w)
		return
	}
	if err != nil {
		bad(w, 423, "Not saved. Check the Vault and reopen the app.")
		return
	}
	c.Revision = out.Revision
	if h.flush(ctx, owner, c, &out.State, false) {
		out.Revision, err = h.store(ctx, owner, c, &out.State, false)
		if err != nil {
			conflict(w)
			return
		}
	}
	if c.Action == "activate" {
		send(w, guideReply{Applied: true, Revision: out.Revision})
		return
	}
	if p := out.Sources[c.Issuer.Account]; p != nil {
		if c.Action == "observe" {
			out.Pages = map[string]map[string]string{}
			out.Pages[p.Account], _ = readArea(p.document())
		}
		if p.Preview != nil {
			action := "import"
			if p.Phase == "tested" {
				action = "keep"
			}
			out.Review = h.portalReceipt(out.Scope, out.Revision, p.ID, action, p.Preview)
		}
	}
	out.render(w)
}
func conflict(w http.ResponseWriter) {
	bad(w, 409, "The workspace changed. Reopen and review the latest version.")
}
func (h *Handler) propose(ctx context.Context, c command, state State) (Design, error) {
	var d Design
	var e error
	// Never route an operational request to the design model. Even if phrased
	// differently, no representation exists for these abilities in a Design.
	if forbiddenGoal(c.Goal) {
		return d, errors.New("private data sharing and account actions are unsupported; keep reviewing locally")
	}
	switch {
	case c.Proposal != nil:
		d = *c.Proposal
		if c.Goal != "" && c.Action == "propose" {
			d, e = localDesign(c.Goal, c.Proposal)
		}
	case c.Destination != "":
		if state.Active != nil || h.Design == nil || h.Destination == nil || c.Destination != h.Destination() || len(c.Goal) > 1200 || strings.TrimSpace(c.Goal) == "" {
			return d, errDesign
		}
		ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		d, e = h.Design(ctx, c.Destination, c.Goal)
		if e != nil {
			return d, errors.New("no usable design returned; try local design instead")
		}
	default:
		d, e = localDesign(c.Goal, state.Active)
	}
	if e == nil {
		e = d.validate(state.Active)
	}
	if e == nil {
		e = state.checkRows(d)
	}
	return d, e
}

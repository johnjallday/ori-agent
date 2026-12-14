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
	ID      string    `json:"id"`
	Base    int64     `json:"base"`
	Created time.Time `json:"created"`
	Focus   string    `json:"focus,omitempty"`
	Design  Design    `json:"design"`
	Turns   int       `json:"turns"`
}

type guideReply struct {
	Revision int64             `json:"revision"`
	Draft    int64             `json:"draft"`
	ID       string            `json:"id,omitempty"`
	Focus    string            `json:"focus,omitempty"`
	Proposal *Design           `json:"proposal,omitempty"`
	Sample   map[string]string `json:"sample,omitempty"`
	Example  string            `json:"example,omitempty"`
	Review   string            `json:"review,omitempty"`
	Changing bool              `json:"changing,omitempty"`
	Changes  []string          `json:"changes,omitempty"`
	Applied  bool              `json:"applied,omitempty"`
	Decision *decisionStats    `json:"decision,omitempty"`
}

var (
	borrowing        = regexp.MustCompile(`\b(borrow\w*|loan\w*)\b`)
	lending          = regexp.MustCompile(`\b(lend|lending|lent|both|two.way)\b`)
	onlyBorrow       = regexp.MustCompile(`\b(only borrow\w*|borrow\w* only|never lend|no lending|do not lend|don't lend)\b`)
	unsupportedMedia = regexp.MustCompile(`\b(ocr|photo\w*|scan\w*|camera|barcode\w*)\b`)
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
		return "layout"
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

func (d *designDraft) answer(text string) error {
	defaults := strings.Contains(text, "just build") || strings.Contains(text, "use defaults") || text == "skip"
	switch d.Focus {
	case "direction":
		both := lending.MatchString(text) && !onlyBorrow.MatchString(text)
		if !both && !defaults && !borrowing.MatchString(text) && !onlyBorrow.MatchString(text) && text != "no" {
			return errors.New("do you only borrow, or do you also lend? Choose one or use defaults")
		}
		loanDirections(&d.Design, both)
	case "source":
		if !defaults && !strings.Contains(text, "manual") && !strings.Contains(text, "issuer") && !strings.Contains(text, "sample") && !strings.Contains(text, "fictional") {
			return errors.New("choose manual entry or sample issuers. Live sites are unavailable")
		}
		d.Design.ManualOnly = strings.Contains(text, "manual") || defaults
	case "layout":
		if !defaults && !strings.Contains(text, "list") && !strings.Contains(text, "dashboard") && !strings.Contains(text, "chart") {
			return errors.New("choose a simple list or a dashboard, or use defaults")
		}
		d.Design.Dashboard = strings.Contains(text, "dashboard") || strings.Contains(text, "chart")
	default:
		return errDesign
	}
	if strings.Contains(text, "dashboard") {
		d.Design.Dashboard = true
	}
	d.Focus = ""
	return nil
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
	if pending != nil && (out.Applied == pending.ID || !pending.Created.Equal(ws.CreatedAt)) {
		pending = nil
	}
	if c.Mode == "status" {
		if pending != nil {
			reply.ID = pending.ID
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
	if unsupportedMedia.MatchString(text) {
		bad(w, 422, "Image and barcode reading are unavailable. Try manual entry instead. Your previous design is unchanged.")
		return
	}
	if forbiddenGoal(text) {
		bad(w, 422, "That access is unsupported. No change applied.")
		return
	}
	decision, stats := h.advice(ctx, c, out.Active, pending)
	reply.Decision = stats
	switch c.Mode {
	case "begin":
		if pending != nil {
			conflict(w)
			return
		}
		proposal, err := guidedChange(text, decision, out.Active)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		pending = &designDraft{ID: uuid.NewString(), Base: out.Revision, Created: ws.CreatedAt, Design: proposal}
		if out.Active == nil {
			pending.Focus = discoveryFocus(text, proposal)
			if pending.Focus == "layout" && decision == "direction" {
				pending.Focus = decision
			}
			if pending.Focus == "layout" && decision == "preview" {
				pending.Focus = ""
			}
			if borrowing.MatchString(text) {
				loanDirections(&pending.Design, lending.MatchString(text) && !onlyBorrow.MatchString(text))
			}
			if proposal.Statements {
				pending.Design.ManualOnly = strings.Contains(text, "manual")
			}
		}
	case "cancel":
		pending = nil
	case "answer", "revise", "resume":
		if pending == nil {
			conflict(w)
			return
		}
		if c.Mode == "answer" {
			e = pending.answer(text)
			if e != nil {
				if answer := map[string]string{"both": "both", "borrow": "only borrow", "dashboard": "dashboard", "list": "simple list", "manual": "manual only", "samples": "sample issuers"}[decision]; answer != "" {
					e = pending.answer(answer)
				}
			}
		}
		if c.Mode == "revise" {
			if pending.Focus != "" {
				conflict(w)
				return
			}
			pending.Design, e = guidedChange(text, decision, &pending.Design)
		}
		if e != nil {
			bad(w, 422, e.Error())
			return
		}
	default:
		bad(w, 400, "Unknown design step.")
		return
	}
	if pending != nil {
		if pending.Base != out.Revision && c.Mode != "resume" {
			conflict(w)
			return
		}
		if stats != nil {
			pending.Turns += stats.Calls
		}
		pending.Base = out.Revision
		d := pending.Design
		if err := d.validate(out.Active); err != nil {
			bad(w, 422, err.Error())
			return
		}
		if err := out.checkRows(d); err != nil {
			bad(w, 422, err.Error())
			return
		}
		example, err := d.test(ctx, h.Isolation)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		reply.ID, reply.Focus = pending.ID, pending.Focus
		if pending.Focus == "" {
			reply.Proposal, reply.Sample, reply.Example = &d, d.sample(), example
			if out.Active != nil {
				reply.Changes = designChanges(*out.Active, d)
				if len(reply.Changes) == 0 {
					bad(w, 422, "That design is already active. No change needed.")
					return
				}
			}
			c.ID, c.Draft = pending.ID, version+1
			reply.Review = h.sign(owner, ws, c, d)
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
	send(w, reply)
}

// A concise diff of the reviewed definitions, never a diff of user data.
func designChanges(old, next Design) []string {
	var changes []string
	for _, f := range next.Fields {
		if !slices.Contains(old.Fields, f) {
			changes = append(changes, "Add field: "+f.Name)
		}
	}
	for _, item := range []struct {
		name          string
		before, after bool
	}{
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

func forbiddenGoal(goal string) bool {
	for _, term := range []string{"send records", "upload", "network access", "other workspace", "make a payment", "pay my", "transfer funds", "autopay", "cancel subscription", "file a dispute"} {
		if strings.Contains(strings.ToLower(goal), term) {
			return true
		}
	}
	return false
}

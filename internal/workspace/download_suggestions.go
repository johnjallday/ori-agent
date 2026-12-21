package workspace

import (
	"context"
	"crypto/hmac"
	"errors"
	"net/http"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filewords"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// Suggestions the person chose to keep. When an email about a download was
// sent, the Sent answer offers to remember its step for similar downloads: an
// email to the address Gmail accepted, for files of the same type whose names
// start with the same words, compared as Suggest folders compares them
// (filewords). The send itself keeps no recipient. The offer travels with the
// page, signed with the send, the link, the agent and exactly those facts, so
// Remember keeps what the receipt named and nothing the page supplies.
//
// A suggestion belongs to an assignment: this workspace's Downloads link and
// the agent that helps there, known by its name and by its own folder on this
// Mac. An agent renamed, removed, or replaced by another of the same name is
// not that agent any more, and its suggestions stay out of sight; they come
// back only when that very agent is assigned again.
//
// Suggestions live in the link's private record beside the help choice, never
// in the workspace folder, the agent's folder or the browser, and nothing here
// is logged. Unlinking forgets them, and so does the reset of the help choice.
// Matching reads no file and calls no model. A suggestion only fills To: every
// read, attachment and send is asked for again, and none of it counts as
// permission.

const (
	stepEmail = "email"
	// maxSavedSuggestions bounds one link's list. Remember refuses beyond it;
	// the store's own bound, dropping the oldest, is only a backstop.
	maxSavedSuggestions = 50
	// suggestionOfferLife is as long as Ori keeps what became of a send.
	suggestionOfferLife = 24 * time.Hour
)

var errSuggestionStore = refuse(http.StatusServiceUnavailable, "Couldn’t read or save suggestions. Try again.")

// downloadSuggestions is one link's saved suggestions and its switch. Off
// keeps what was saved, out of every card and receipt, until it is forgotten.
type downloadSuggestions struct {
	LinkCreated int64             `json:"link_created"`
	Off         bool              `json:"off,omitempty"`
	Saved       []savedSuggestion `json:"saved,omitempty"`
}

func (d downloadSuggestions) matches(ref DirectoryReference) bool {
	return d.LinkCreated == ref.CreatedAt.UnixNano()
}

// savedSuggestion is everything one suggestion keeps: the step, the agent it
// was saved with, the address and which files it is for. No name, subject,
// message, summary or attachment.
type savedSuggestion struct {
	ID    string `json:"id"`
	Step  string `json:"step"`
	Agent string `json:"agent"`
	// Who is the agent's own folder as this Mac knows it.
	Who   string    `json:"who"`
	To    string    `json:"to"`
	Type  string    `json:"type"`
	Words []string  `json:"words"`
	At    time.Time `json:"at"`
}

// assignedAgent is the agent that helps with a workspace's Downloads, as a
// suggestion is kept for. who is "" when its folder cannot be told: then
// nothing is offered or shown, since another agent of that name would look
// the same.
type assignedAgent struct{ name, who string }

func (s savedSuggestion) heldBy(agent assignedAgent) bool {
	return agent.who != "" && s.Agent == agent.name && s.Who == agent.who
}

// fits says a file of this name is one the suggestion was saved for: the same
// type, and a name that starts with the same words.
func (s savedSuggestion) fits(name string) bool {
	if len(s.Words) == 0 || !learnableName(name) || fileType(name) != s.Type {
		return false
	}
	words := filewords.Words(name)
	return len(words) >= len(s.Words) && slices.Equal(words[:len(s.Words)], s.Words)
}

func (s savedSuggestion) same(agent assignedAgent, to, kind string, words []string) bool {
	return s.heldBy(agent) && s.Step == stepEmail && strings.EqualFold(s.To, to) && s.Type == kind && slices.Equal(s.Words, words)
}

// similarFiles is what a suggestion for this file would be kept for: its type
// and the words its name starts with, before the first word with a digit. ok
// is false for a name with no such words, since the type alone would match
// too much; for one whose words run to its end, since that would keep the
// whole name; and for one that may not be remembered.
func similarFiles(name string) (kind string, words []string, ok bool) {
	if !learnableName(name) {
		return "", nil, false
	}
	all := filewords.Words(name)
	kind, words = fileType(name), filewords.Leading(all)
	return kind, words, kind != "" && len(words) > 0 && len(words) < len(all)
}

// similarText says which files: “PDF files whose names start with “northstar
// invoice””.
func similarText(kind string, words []string) string {
	return strings.ToUpper(strings.TrimPrefix(kind, ".")) + " files whose names start with “" + strings.Join(words, " ") + "”"
}

// suggestionsAgent is who helps with this workspace's Downloads now.
func (h *HTTPHandler) suggestionsAgent(workspaceID string) assignedAgent {
	ws, err := h.store.Get(workspaceID)
	if err != nil || ws == nil {
		return assignedAgent{}
	}
	lead := h.leadOf(ws)
	if lead == nil {
		return assignedAgent{}
	}
	agent := assignedAgent{name: lead.Lead}
	// The saved agent's folder when there is one, whether or not the
	// workspace also keeps a copy of it: a copy made later must not make it
	// another agent. An agent only the workspace holds is its copy's folder.
	folder, kind := lead.Folder, "saved"
	if folder == "" && lead.WorkspaceCopy {
		kind = "copy"
		if h.folderResolver != nil {
			if root, err := h.folderResolver.GetFolderPath(ws.ID); err == nil {
				folder, _ = workspaceAgentDir(root, lead.Lead)
			}
		}
	}
	if folder == "" {
		return agent
	}
	info, err := os.Lstat(folder) // #nosec G703 -- the agent's own folder, named by its store
	if err != nil {
		return agent
	}
	if id := agentFolderIdentity(info); id != "" {
		agent.who = kind + ":" + id
	}
	return agent
}

// --- The private record ---------------------------------------------------

func (s *LinkedMoveStore) suggestions(ref DirectoryReference) (downloadSuggestions, error) {
	if s == nil {
		return downloadSuggestions{}, errSuggestionStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return downloadSuggestions{}, errSuggestionStore
	}
	saved := doc.Suggestions[linkedMoveKey(ref.WorkspaceID, ref.ID)]
	if !saved.matches(ref) {
		return downloadSuggestions{}, nil
	}
	return saved, nil
}

// editSuggestions changes this link's suggestions in one write, or not at all
// when edit refuses. What an earlier link of the same id kept is not this
// link's.
func (s *LinkedMoveStore) editSuggestions(ref DirectoryReference, edit func(*downloadSuggestions) error) (downloadSuggestions, error) {
	if s == nil {
		return downloadSuggestions{}, errSuggestionStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return downloadSuggestions{}, errSuggestionStore
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	saved := doc.Suggestions[key]
	if !saved.matches(ref) {
		saved = downloadSuggestions{}
	}
	saved.Saved = slices.Clone(saved.Saved)
	if err := edit(&saved); err != nil {
		return downloadSuggestions{}, err
	}
	saved.LinkCreated = ref.CreatedAt.UnixNano()
	if extra := len(saved.Saved) - maxSavedSuggestions; extra > 0 {
		saved.Saved = slices.Clone(saved.Saved[extra:])
	}
	if !saved.Off && len(saved.Saved) == 0 {
		delete(doc.Suggestions, key)
	} else {
		if doc.Suggestions == nil {
			doc.Suggestions = map[string]downloadSuggestions{}
		}
		doc.Suggestions[key] = saved
	}
	if s.save(doc) != nil {
		return downloadSuggestions{}, errSuggestionStore
	}
	return saved, nil
}

// --- The offer on the receipt ---------------------------------------------

// suggestionOffer is Remember's only input: what the receipt named, signed.
type suggestionOffer struct {
	ID     string   `json:"id"` // the send's review
	Issued int64    `json:"issued"`
	Link   int64    `json:"link"` // the link as the send saw it
	Lead   string   `json:"lead"`
	To     string   `json:"to"`
	Type   string   `json:"type"`
	Words  []string `json:"words"`
	Token  string   `json:"token"`
}

// sentSuggestion is what the Sent answer says about offering this step again:
// an offer to remember it, or the saved suggestion it already is.
type sentSuggestion struct {
	Lead  string           `json:"lead"`
	To    string           `json:"to"`
	For   string           `json:"for"`
	Offer *suggestionOffer `json:"offer,omitempty"`
	Saved *suggestionRow   `json:"saved,omitempty"`
}

func (h *HTTPHandler) signOffer(ref DirectoryReference, who string, o suggestionOffer, expires int64) string {
	if who == "" {
		return ""
	}
	return h.signLinked(ref, "", o.ID, "download-suggestion", []any{o.Issued, o.Link, o.Lead, who, o.To, o.Type, o.Words}, expires)
}

// offerAfterSend is what the Sent answer of this send offers, or nil. Only the
// direct answer to Send calls it: a page that learns of a send later is told
// nothing about suggestions, and gives no address of its own.
func (h *HTTPHandler) offerAfterSend(ref DirectoryReference, req downloadEmailBody) *sentSuggestion {
	name := path.Base(req.Item.Path)
	kind, words, ok := similarFiles(name)
	if !ok || req.Review == nil || h.linkedMoves == nil {
		return nil
	}
	agent := h.suggestionsAgent(ref.WorkspaceID)
	if agent.who == "" || agent.name != req.Review.Lead {
		return nil
	}
	saved, err := h.linkedMoves.suggestions(ref)
	if err != nil || saved.Off {
		return nil
	}
	out := &sentSuggestion{Lead: agent.name, To: req.To, For: similarText(kind, words)}
	for _, s := range slices.Backward(saved.Saved) {
		if s.heldBy(agent) && s.Step == stepEmail && strings.EqualFold(s.To, req.To) && s.fits(name) {
			row := s.row()
			out.Saved, out.For = &row, row.For
			return out
		}
	}
	offer := suggestionOffer{ID: req.Review.ID, Issued: time.Now().Unix(), Link: ref.CreatedAt.UnixNano(),
		Lead: agent.name, To: req.To, Type: kind, Words: words}
	offer.Token = h.signOffer(ref, agent.who, offer, offer.Issued+int64(suggestionOfferLife/time.Second))
	if offer.Token == "" {
		return nil
	}
	out.Offer = &offer
	return out
}

// suggestionRefused says why nothing was saved or drafted. what names the
// fact: restart, link, agent, changed, expired, unsent, off, full or gone.
func suggestionRefused(what, message string) error {
	return &emailRefusal{status: http.StatusConflict, code: "suggestion_refused", message: message, details: map[string]string{"what": what}}
}

// remember keeps the step an offer names, once, for the assignment it was made
// for. Pressed twice or in two tabs, it is still one suggestion.
func (h *HTTPHandler) remember(ctx context.Context, ref DirectoryReference, offer *suggestionOffer) (suggestionRow, error) {
	if offer == nil || offer.ID == "" || offer.Token == "" {
		return suggestionRow{}, refuse(http.StatusBadRequest, "Choose a suggestion to remember.")
	}
	nothing := func(what, why string) (suggestionRow, error) {
		return suggestionRow{}, suggestionRefused(what, why+" Nothing was saved.")
	}
	agent := h.suggestionsAgent(ref.WorkspaceID)
	switch {
	case offer.Issued > 0 && offer.Issued < processStarted.Unix():
		return nothing("restart", "Ori started again since this email was sent.")
	case offer.Link != ref.CreatedAt.UnixNano():
		return nothing("link", "Downloads was linked again since this email was sent.")
	case agent.name == "":
		return nothing("agent", "No agent helps with Downloads now.")
	case agent.name != offer.Lead:
		return nothing("agent", agent.name+" helps with Downloads now, not "+offer.Lead+".")
	}
	prefix, _, _ := strings.Cut(offer.Token, ".")
	expires, err := strconv.ParseInt(prefix, 10, 64)
	want := ""
	if err == nil {
		want = h.signOffer(ref, agent.who, *offer, expires)
	}
	if want == "" || !hmac.Equal([]byte(offer.Token), []byte(want)) {
		return nothing("changed", "This is not the agent or the email the offer was made for.")
	}
	if now := time.Now().Unix(); expires <= now || expires > offer.Issued+int64(suggestionOfferLife/time.Second) {
		return nothing("expired", "This offer has expired.")
	}
	if h.downloadEmail == nil {
		return nothing("unsent", "Ori has no record of sending this email.")
	}
	if sent, ok := h.downloadEmail.Outcome(ctx, offer.ID); !ok || sent.State != "sent" {
		return nothing("unsent", "Ori has no record of sending this email.")
	}
	var row suggestionRow
	_, err = h.linkedMoves.editSuggestions(ref, func(d *downloadSuggestions) error {
		if d.Off {
			_, err := nothing("off", "Suggestions are off for this Downloads.")
			return err
		}
		for _, s := range d.Saved {
			if s.same(agent, offer.To, offer.Type, offer.Words) {
				row = s.row()
				return nil
			}
		}
		// Nothing the person chose is ever dropped to make room.
		if len(d.Saved) >= maxSavedSuggestions {
			_, err := nothing("full", "This Downloads already keeps 50 suggestions. Forget one under When to help first.")
			return err
		}
		s := savedSuggestion{ID: uuid.NewString(), Step: stepEmail, Agent: agent.name, Who: agent.who,
			To: offer.To, Type: offer.Type, Words: slices.Clone(offer.Words), At: time.Now().UTC()}
		d.Saved = append(d.Saved, s)
		row = s.row()
		return nil
	})
	return row, err
}

// --- What the page reads and changes --------------------------------------

type suggestionRow struct {
	ID  string `json:"id"`
	To  string `json:"to"`
	For string `json:"for"`
}

func (s savedSuggestion) row() suggestionRow {
	return suggestionRow{ID: s.ID, To: s.To, For: similarText(s.Type, s.Words)}
}

// suggestionsView is the agent assigned now and its saved suggestions, newest
// first. On is the switch; while it is off the list still shows what is kept,
// so it can be forgotten. Others counts what this Downloads keeps for any
// other agent: one assigned before, or one renamed, removed or replaced. They
// are not shown, but they are kept, so the person can still forget them.
type suggestionsView struct {
	On     bool            `json:"on"`
	Lead   string          `json:"lead,omitempty"`
	Saved  []suggestionRow `json:"saved"`
	Others int             `json:"others"`
}

func viewSuggestions(agent assignedAgent, d downloadSuggestions, keep func(savedSuggestion) bool) suggestionsView {
	v := suggestionsView{On: !d.Off, Lead: agent.name, Saved: []suggestionRow{}}
	for _, s := range slices.Backward(d.Saved) {
		switch {
		case !s.heldBy(agent):
			v.Others++
		case keep == nil || keep(s):
			v.Saved = append(v.Saved, s.row())
		}
	}
	return v
}

type suggestionsBody struct {
	// list, match, use, remember, forget, forget-others or switch.
	Action string           `json:"action"`
	Name   string           `json:"name,omitempty"`
	ID     string           `json:"id,omitempty"`
	On     *bool            `json:"on,omitempty"`
	Offer  *suggestionOffer `json:"offer,omitempty"`
}

// fileName is one name in Downloads as the card shows it, never a path. It is
// only compared, never opened.
func fileName(name string) bool {
	return name != "" && len(name) <= 1024 && path.Base(name) == name && name != "." && name != ".."
}

// DownloadSuggestions handles POST …/download-suggestions: the saved
// suggestions of the agent assigned now (list), those for one file (match),
// one of them to draft with (use), Remember, Forget, forgetting what is kept
// for other agents, and the switch. None of it reads a file, calls a model or
// grants anything.
func (h *HTTPHandler) DownloadSuggestions(w http.ResponseWriter, r *http.Request) {
	var req suggestionsBody
	ref, err := h.suggestionRequest(w, r, &req)
	if err != nil {
		writeSuggestionError(w, err)
		return
	}
	answer, err := h.downloadSuggestions(r.Context(), ref, req)
	if err != nil {
		writeSuggestionError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, answer)
}

func (h *HTTPHandler) downloadSuggestions(ctx context.Context, ref DirectoryReference, req suggestionsBody) (any, error) {
	agent := h.suggestionsAgent(ref.WorkspaceID)
	edit := func(change func(*downloadSuggestions)) (any, error) {
		d, err := h.linkedMoves.editSuggestions(ref, func(d *downloadSuggestions) error {
			change(d)
			return nil
		})
		return viewSuggestions(agent, d, nil), err
	}
	switch req.Action {
	case "list":
		d, err := h.linkedMoves.suggestions(ref)
		return viewSuggestions(agent, d, nil), err
	case "match":
		if !fileName(req.Name) {
			break
		}
		d, err := h.linkedMoves.suggestions(ref)
		v := viewSuggestions(agent, d, func(s savedSuggestion) bool { return s.fits(req.Name) })
		if d.Off {
			v.Saved = []suggestionRow{}
		}
		return v, err
	case "use":
		if !fileName(req.Name) || req.ID == "" {
			break
		}
		return h.useSuggestion(ref, agent, req.ID, req.Name)
	case "remember":
		row, err := h.remember(ctx, ref, req.Offer)
		return map[string]any{"saved": row}, err
	case "forget":
		if req.ID == "" {
			break
		}
		// One already gone is not an error: the answer says what is kept.
		return edit(func(d *downloadSuggestions) {
			d.Saved = slices.DeleteFunc(d.Saved, func(s savedSuggestion) bool { return s.ID == req.ID })
		})
	case "forget-others":
		// Everything kept here for an agent other than the one assigned now.
		return edit(func(d *downloadSuggestions) {
			d.Saved = slices.DeleteFunc(d.Saved, func(s savedSuggestion) bool { return !s.heldBy(agent) })
		})
	case "switch":
		if req.On == nil {
			break
		}
		on := *req.On
		return edit(func(d *downloadSuggestions) { d.Off = !on })
	}
	return nil, refuse(http.StatusBadRequest, "Choose a suggestion and what to do with it.")
}

// useSuggestion gives the address a saved suggestion fills To with, once it
// is still saved, switched on, the assigned agent's and for this file.
func (h *HTTPHandler) useSuggestion(ref DirectoryReference, agent assignedAgent, id, name string) (any, error) {
	d, err := h.linkedMoves.suggestions(ref)
	if err != nil {
		return nil, err
	}
	nothing := func(what, why string) (any, error) {
		return nil, suggestionRefused(what, why+" Nothing was drafted.")
	}
	i := slices.IndexFunc(d.Saved, func(s savedSuggestion) bool { return s.ID == id })
	switch {
	case i < 0:
		return nothing("gone", "This suggestion was forgotten.")
	case d.Off:
		return nothing("off", "Suggestions are off for this Downloads.")
	case !d.Saved[i].heldBy(agent):
		return nothing("agent", "This suggestion was saved for another agent.")
	case !d.Saved[i].fits(name):
		return nothing("changed", "This suggestion is for other files.")
	}
	return map[string]string{"to": d.Saved[i].To}, nil
}

func writeSuggestionError(w http.ResponseWriter, err error) {
	var refusal *emailRefusal
	switch {
	case errors.As(err, &refusal):
		writeJSON(w, refusal.status, orihttp.APIError{Code: refusal.code, Message: refusal.message, Details: refusal.details})
	case errors.As(err, new(*moveRefusal)):
		writeMoveRefusal(w, err)
	default:
		orihttp.InternalError(w, "Ori couldn’t do that. Nothing was saved.")
	}
}

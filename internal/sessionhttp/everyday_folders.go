package sessionhttp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

var everydayKeys = [...]string{"documents", "downloads", "desktop"}

const everydayRootKey = folderagent.EverydayRootKey

type everydayFolder struct {
	Key         string `json:"key"`
	Path        string `json:"path,omitempty"`
	Problem     string `json:"problem,omitempty"`
	Review      string `json:"review,omitempty"`
	WorkspaceID string `json:"workspace_id,omitempty"`
	LinkID      string `json:"link_id,omitempty"`
	LinkRequest string `json:"link_request,omitempty"`
	Manager     string `json:"manager,omitempty"`
	Added       bool   `json:"added,omitempty"`
	LookReview  string `json:"look_review,omitempty"`
	HireReview  string `json:"hire_review,omitempty"`
	HireProblem string `json:"hire_problem,omitempty"`
	PendingName string `json:"pending_name,omitempty"`
	Hired       bool   `json:"hired,omitempty"`
	Character   string `json:"character,omitempty"`
	// Name is a found folder's own. While its role is open, ManagerName and Brief
	// are what the card opens on, and Existing is the person's agent of that name.
	Name        string `json:"name,omitempty"`
	ManagerName string `json:"manager_name,omitempty"`
	Brief       string `json:"brief,omitempty"`
	Existing    string `json:"existing,omitempty"`
	// LookState is where a found place's first look stands, once there is one.
	LookState   string `json:"look_state,omitempty"`
	LookWaiting bool   `json:"look_waiting,omitempty"`
	// Only a scan's rows carry these.
	LooseFiles  int    `json:"loose_files,omitempty"`
	Screenshots int    `json:"screenshots,omitempty"`
	Projects    int    `json:"projects,omitempty"`
	Holds       string `json:"holds,omitempty"`
	Note        string `json:"note,omitempty"`
	Ticked      bool   `json:"ticked,omitempty"`
	// A suggested folder is one the scan recognized nothing in and the person's
	// assistant pointed at. Label and Why are the model's words, as plain text.
	Suggested bool   `json:"suggested,omitempty"`
	Label     string `json:"label,omitempty"`
	Why       string `json:"why,omitempty"`
	Interest  string `json:"interest,omitempty"`
	identity  string
	found     bool
}

type everydayRequest struct {
	// First steps reviews one role or one first look at a time. Its hire
	// must match the saved profile name shown on the combined roster.
	FirstSteps  bool                    `json:"first_steps,omitempty"`
	LinkRequest string                  `json:"link_request,omitempty"`
	HQ          string                  `json:"hq"`
	Action      string                  `json:"action"`
	Selected    map[string]string       `json:"selected,omitempty"`
	Hires       map[string]everydayHire `json:"hires,omitempty"`
	// Scan is the token of the result the selection was made from. It names
	// nothing: a found row is only ever confirmed against that held result.
	Scan string `json:"scan,omitempty"`
	// Reader is the review of the model the question named. Without it a scan
	// sends nothing to any model. With Allow and start it is the assistant's, which
	// reads what the looks found.
	Reader string `json:"reader,omitempty"`
	// Looks are the places of the look-around question, by workspace.
	Looks map[string]everydayLookChoice `json:"looks,omitempty"`
	// Message is the assistant's message a person has read.
	Message string `json:"message,omitempty"`
	// Workspace and Press are one row's press in what the team found: its place,
	// and the reference the server gave that row.
	Workspace string `json:"workspace,omitempty"`
	Press     string `json:"press,omitempty"`
}

func (r everydayRequest) valid() bool {
	if r.LinkRequest != "" && (r.Action != "setup" || r.Scan != "" || !validCreationOperationID(r.LinkRequest)) {
		return false
	}
	if r.FirstSteps && r.Action != "review" && r.Action != "hire" {
		return false
	}
	if r.HQ == "" || len(r.Scan) > 64 || (r.Scan != "" && r.Action != "setup") ||
		(r.Reader != "" && ((r.Action != "scan" && r.Action != "look") || len(r.Reader) != 64)) || (r.Looks != nil && r.Action != "look") ||
		len(r.Message) > 64 || (r.Message != "") != (r.Action == "report_seen") ||
		len(r.Workspace) > 64 || (r.Workspace != "") != (r.Action == "report_press") ||
		(r.Action == "report_press") != (len(r.Press) == 64) || (r.Action != "report_press" && r.Press != "") {
		return false
	}
	if r.looks() {
		return r.Selected == nil && r.Hires == nil && (r.Action != "look" || validLookChoices(r.Looks))
	}
	if r.Action == "hire" {
		for key, hire := range r.Hires {
			if !hire.fits(key) || hire.WorkspaceID == "" || len(hire.Review) != 64 {
				return false
			}
		}
		return r.Selected == nil && len(r.Hires) > 0
	}
	if r.Hires != nil {
		return false
	}
	if r.Action == "review" || r.Action == "scan" || r.Action == "stop" {
		return r.Selected == nil
	}
	if r.Action != "setup" || len(r.Selected) == 0 {
		return false
	}
	for key, proof := range r.Selected {
		if (!slices.Contains(everydayKeys[:], key) && !everydayFoundKey.MatchString(key)) || len(proof) != 64 {
			return false
		}
	}
	return true
}

// looks says the request is about the line of looks: read it, answer its
// question, look at the rest, stop after the look under way, or anything about
// what it found.
func (r everydayRequest) looks() bool {
	return r.report() || slices.Contains([]string{"looks", "look", "look_rest", "look_stop"}, r.Action)
}

// report says the request is about the assistant's message.
func (r everydayRequest) report() bool {
	return slices.Contains([]string{"report", "report_make", "report_seen", "report_press"}, r.Action)
}

const (
	everydayBodyMax = 4096
	// everydayHireBodyMax holds a name, a model and a brief for every role the
	// card lists, or a look's review for every place. That list has no fixed
	// end: each scan can add to it.
	everydayHireBodyMax = 1 << 20
)

func readEveryday(w http.ResponseWriter, r *http.Request) (req everydayRequest, ok bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, everydayHireBodyMax))
	if err != nil {
		return req, false
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || (len(body) > everydayBodyMax && req.Action != "hire" && req.Action != "look") {
		return req, false
	}
	return req, req.valid()
}

func (h *Handler) HandleEverydayFolders(w http.ResponseWriter, r *http.Request, owner string) {
	req, ok := readEveryday(w, r)
	if !ok {
		_ = orihttp.RespondBadRequest(w, "Review the everyday folders again.")
		return
	}
	if req.looks() {
		h.handleEverydayLooks(w, r, owner, req)
		return
	}
	// A scan is long and Stop has to reach it, so neither waits for the lock.
	if req.Action == "scan" || req.Action == "stop" {
		if h.workspaceStore == nil || h.folderManager.EverydayHQ(r.Context(), owner) != req.HQ {
			_ = orihttp.RespondForbidden(w, "Open Quick setup with your active Personal HQ.")
		} else if req.Action == "scan" {
			h.scanEveryday(w, r, owner, req.HQ, req.Reader)
		} else {
			h.everydayScans.stop(everydayScanKey(owner, req.HQ))
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	// The question names the model its folder names would go to.
	var reader *everydayReader
	if req.Action == "review" {
		if named, ok := h.namesReader(r.Context(), owner); ok {
			reader = &everydayReader{Model: named.Model, Review: named.review(owner, req.HQ)}
		}
	}
	h.everydayMu.Lock()
	defer h.everydayMu.Unlock()
	if h.workspaceStore == nil || h.folderManager.EverydayHQ(r.Context(), owner) != req.HQ {
		_ = orihttp.RespondForbidden(w, "Open Quick setup with your active Personal HQ.")
		return
	}
	var held *everydayScan
	if scan, ok := h.everydayScans.result(everydayScanKey(owner, req.HQ), req.Scan); ok {
		held = &scan
	}
	rows := h.everydayRows(owner, req.HQ, held)
	for key := range req.Selected {
		// A found row this result does not hold: a restart, a newer scan, or an
		// invented key. It is never resolved from what the browser sent.
		if !slices.ContainsFunc(rows, func(row everydayFolder) bool { return row.Key == key }) {
			rows = append(rows, everydayFolder{Key: key, Problem: everydayLookAgain, found: true})
		}
	}
	models := h.folderManager.EverydayModels(r.Context())
	if req.Action == "hire" {
		rows = h.requestedRoles(owner, req.HQ, req.Hires, rows)
		h.hireEveryday(r.Context(), owner, req, rows, models)
	}
	for i := range rows {
		row := &rows[i]
		row.offer(owner, req.HQ)
		// A First steps review may remember the expected ID to recognize
		// an interrupted link. It cannot be submitted as a review witness.
		if req.FirstSteps && req.Action == "review" && row.Review != "" && !row.found {
			row.LinkID = everydayID(row.Review)
		}
		if review, selected := req.Selected[row.Key]; selected {
			h.setupEveryday(r.Context(), owner, req.HQ, row, review, req.LinkRequest)
		}
	}
	answer := map[string]any{"folders": rows, "models": models}
	if agents := h.offerTeam(r.Context(), owner, req.HQ, rows); len(agents) > 0 {
		answer["agents"] = agents
	}
	if req.FirstSteps && req.Action == "review" {
		h.firstTeamOffers(r.Context(), owner, rows)
	}
	if reader != nil {
		answer["reader"] = reader
	}
	orihttp.WriteJSON(w, answer)
}

// Quick setup uses a separate group offer. First steps instead needs to
// know which everyday managers still have an individual first look.
func (h *Handler) firstTeamOffers(ctx context.Context, owner string, rows []everydayFolder) {
	var profiles store.StaffingSnapshot
	loaded := false
	for i := range rows {
		row := &rows[i]
		if row.found || row.Problem != "" || row.WorkspaceID == "" {
			continue
		}
		if row.HireReview != "" {
			if !loaded {
				profiles = store.ReadStaffingSnapshot(ctx, h.agentStore)
				loaded = true
			}
			if profiles.Complete {
				if pending, ok := h.pendingEverydayProfile(*row, profiles); ok {
					row.PendingName = pending.Name
				}
			}
		} else if row.Manager != "" && row.Key != "downloads" {
			if look, ok := h.everydayLook(owner, row.WorkspaceID); ok && look.Identity == row.identity && look.Agent == row.Manager {
				row.LookReview = look.Review()
			}
		}
	}
}

// offerTeam adds what the card opens each role on, and each manager's first look
// where a press would start one. It returns the person's own agents to choose.
func (h *Handler) offerTeam(ctx context.Context, owner, hq string, rows []everydayFolder) []everydayAgent {
	for i := range rows {
		row := &rows[i]
		if row.HireReview != "" && !row.found {
			row.Character = folderagent.PreferredCharacter(h.folderManager.KnownRootPolicy(row.Path))
		}
		if row.WorkspaceID == "" || row.Manager == "" {
			continue
		}
		if row.Key == "downloads" {
			if look, ok := h.everydayLook(owner, row.WorkspaceID); ok && look.Identity == row.identity {
				row.LookReview = look.Review()
			}
		} else if row.found {
			if look, ok := h.foundLook(owner, hq, row.WorkspaceID); ok {
				row.LookReview = look.Review()
			} else {
				row.LookState, row.LookWaiting = h.lookState(owner, row.WorkspaceID)
			}
		}
	}
	return h.proposeManagers(ctx, owner, rows)
}

// offer gives a row that can be added its review.
func (row *everydayFolder) offer(owner, hq string) {
	if row.WorkspaceID == "" && row.Problem == "" {
		row.Review = row.witness(owner, hq)
	}
}

// Resolve all three even for a single selection: a redirected Desktop can
// now be the very same directory as Downloads. A review is a comparison
// witness, never a path, a grant, or authority to choose another folder.
func (h *Handler) everydayFolders(owner, hq, ignoreID string) []everydayFolder {
	guards := h.everydayGuards()
	rows := make([]everydayFolder, len(everydayKeys))
	counts := make(map[string]int)
	for i, key := range everydayKeys {
		row := &rows[i]
		row.Key = key
		path, err := h.folderManager.EverydayRoot(key)
		if err != nil || !filepath.IsAbs(path) {
			row.Problem = "Not available on this computer."
			continue
		}
		checked, err := folderpath.Check(path, guards)
		if err != nil || checked.Path != path {
			row.Problem = "This location isn’t safe to connect."
			continue
		}
		row.Path = path
		row.identity = directoryid.At(path)
		counts[row.identity]++
	}
	for i := range rows {
		row := &rows[i]
		if row.Problem != "" {
			continue
		}
		if row.identity == "" || counts[row.identity] != 1 {
			row.Problem = "Couldn’t verify a distinct folder."
			continue
		}
		row.Problem = h.checkEverydayOwner(row, owner, hq, ignoreID)
	}
	return rows
}

func (h *Handler) everydayStillOwned(look folderagent.EverydayLook) bool {
	for _, row := range h.everydayFolders(look.Owner, "", "") {
		if row.WorkspaceID == look.WorkspaceID && row.Manager == look.Agent && row.Path == look.Root && row.identity == look.Identity && row.Problem == "" {
			return true
		}
	}
	return false
}

func (h *Handler) everydayLook(owner, id string) (folderagent.EverydayLook, bool) {
	return h.anchoredLook(owner, id, false)
}

// anchoredLook reviews a look by the workspace's own manager or, with assigned,
// by an agent the person already had. Only foundLook may ask for the second.
func (h *Handler) anchoredLook(owner, id string, assigned bool) (folderagent.EverydayLook, bool) {
	var no folderagent.EverydayLook
	ws, err := h.anchorStore().Get(id)
	if err != nil || ws == nil || ws.OwnerUserID != owner || !h.OrdinaryWorkspace(ws) {
		return no, false
	}
	if h.agentStore == nil {
		return no, false
	}
	profile, ok := h.agentStore.GetAgent(ws.EntryAgentName())
	if !ok || profile == nil || (!profile.WorkspaceManager.ManagesWorkspace(id) && (!assigned || profile.WorkspaceManager != nil)) {
		return no, false
	}
	if _, err := h.folderManager.Record(owner, id); !errors.Is(err, folderagent.ErrNoRecord) {
		return no, false
	}
	return folderagent.ReviewEverydayLook(ws)
}

func (row everydayFolder) witness(owner, hq string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+hq+"\x00"+row.Key+"\x00"+row.Path+"\x00"+row.identity)))
}

func (row everydayFolder) vacancy(ws *workspace.Workspace, owner, hq string) string {
	witness := row.witness(owner, hq)
	proof := vacancyReview(witness, ws.AnchorDirectoryReferenceID())
	if hq == "" || ws.ID != everydayID(witness) || ws.OwnerUserID != owner || ws.SharedData[workspace.EverydayVacancyKey] != proof ||
		ws.SharedData[everydayRootKey] != row.identity || len(ws.AgentInstances) != 0 || ws.SharedData[workspaceEntryAgentNameKey] != nil ||
		len(ws.MCPBindings) != 1 || ws.MCPBindings[0].Enabled || !ws.MCPBindings[0].ExplicitAccess {
		return ""
	}
	return proof
}

func (h *Handler) checkEverydayOwner(row *everydayFolder, owner, hq, ignoreID string) string {
	const conflict = "Couldn’t verify who owns this folder. Check its workspace."
	for _, root := range []string{h.workspaceStore.BasePath(), h.createWorkspaceLocation("")} {
		if root != "" {
			normalized, err := normalizeImportPath(root)
			if err != nil || folderpath.RootsOverlap(row.Path, normalized) {
				return "This location overlaps the Workspace Directory."
			}
		}
	}
	// Unlike the ordinary chooser, never open a portable file for its name.
	if _, err := os.Lstat(filepath.Join(row.Path, workspace.WorkspaceConfigFile)); !os.IsNotExist(err) { // #nosec G304 G703 -- fixed marker under a host-resolved known folder; metadata only
		return "This location may already contain a workspace. Check it before importing."
	}
	id, err := projectconnection.UniqueFolderOwner(h.workspaceStore, row.Path, ignoreID)
	if err != nil {
		return conflict
	}
	primary, ok := h.anchorStore().(projectconnection.FolderOwnerStore)
	if !ok {
		return conflict
	}
	live, err := projectconnection.UniqueFolderOwner(primary, row.Path, ignoreID)
	if err != nil || live != id {
		return conflict
	}
	if id == "" {
		return ""
	}
	var reference, manager, vacancy string
	var quick bool
	for _, store := range []projectconnection.FolderOwnerStore{primary, h.workspaceStore} {
		ws, err := store.Get(id)
		if err != nil || ws == nil || LinkedLookOwner(ws) != owner || !h.OrdinaryWorkspace(ws) || ws.ParentID != "" || (ws.Status != "" && ws.Status != workspace.StatusActive) {
			return conflict
		}
		ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
		if err != nil || ref == nil || ref.ID == "" || ref.Purpose != "" || ref.WorkspaceID != id || directoryid.At(ref.Path) != row.identity || (reference != "" && reference != ref.ID) {
			return conflict
		}
		if proof, exists := ws.SharedData[everydayRootKey]; exists && proof != row.identity {
			return "The original folder changed. Check the workspace before reconnecting."
		}
		_, isQuick := ws.SharedData[everydayRootKey]
		linkRequest, _ := ws.SharedData[firstStepsLinkKey].(string)
		if reference != "" && row.LinkRequest != linkRequest {
			return conflict
		}
		row.LinkRequest = linkRequest
		if reference != "" && (quick != isQuick || manager != ws.EntryAgentName()) {
			return conflict
		}
		reference, manager, quick = ref.ID, ws.EntryAgentName(), isQuick
		if !quick {
			continue
		}
		if ws.OwnerUserID != owner || ws.ID != id || ref.Path != row.Path {
			return conflict
		}
		if manager == "" {
			vacancy = row.vacancy(ws, owner, hq)
			if vacancy == "" {
				return conflict
			}
			continue
		}
		lead, unique := ws.FindUniqueAgentInstance(manager, "")
		if !unique || !lead.EntryPoint || lead.ID == "" || h.agentStore == nil || ws.SharedData[workspace.EverydayVacancyKey] != nil {
			return conflict
		}
		profile, ok := h.agentStore.GetAgent(manager)
		if !ok || profile == nil {
			return conflict
		}
		if !profile.WorkspaceManager.ManagesWorkspace(id) {
			// A place Quick setup added can have an agent the person already had,
			// which carries no mark. One of the three never does.
			if _, added := h.addedPlace(ws, owner, hq); !row.found || !added || profile.WorkspaceManager != nil {
				return conflict
			}
		}
		row.Character = profile.Appearance.CharacterCatalogID()
	}
	row.WorkspaceID, row.Manager, row.HireReview = id, manager, vacancy
	return ""
}

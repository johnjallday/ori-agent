package sessionhttp

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// What is left of a one-press Base set-up (base-setup-one-press), read from
// what the server knows about the Base: its set-up record and its library.
// The Map shows it as one card with one press until the owner dismisses it.
// Reading it runs nothing and grants nothing.

// processStartedAt tells a listing this process is running from one a
// restart cut off: a scan record still "running" from before it never ends.
var processStartedAt = time.Now()

// listingStale is how long a running listing can last at most; a tree scan
// stops at its time budget, so one running longer than this was cut off.
const listingStale = folderdigest.DefaultBudget + 2*time.Minute

// Stages of an open set-up, in the order the Map's press runs them.
const (
	baseSetupStart       = "start"       // the song list is not started
	baseSetupConnect     = "connect"     // the folder is not connected
	baseSetupList        = "list"        // connected, not listed (or the last listing failed)
	baseSetupListing     = "listing"     // a listing is running now
	baseSetupInterrupted = "interrupted" // a listing was cut off by a restart
	baseSetupResult      = "result"      // listed: the songs found
)

type baseSetupView struct {
	Open   bool   `json:"open"`
	Folder string `json:"folder,omitempty"`
	Stage  string `json:"stage,omitempty"`
	RootID string `json:"root_id,omitempty"`
	// Path is the connected song folder; empty until it is connected.
	Path string `json:"path,omitempty"`
	// Status is how the last listing ended (complete, partial, failed,
	// cancelled, interrupted) or "running".
	Status  string `json:"status,omitempty"`
	Songs   *int   `json:"songs,omitempty"`
	Partial bool   `json:"partial,omitempty"`
	// Linked is how many saved links starting the list would also bring in.
	Linked          int    `json:"linked,omitempty"`
	Revision        int64  `json:"revision,omitempty"`
	TreeScanScope   string `json:"tree_scan_scope,omitempty"`
	TreeScanLimit   int    `json:"tree_scan_limit,omitempty"`
	PickerAvailable bool   `json:"picker_available,omitempty"`
}

// baseSetupState is the Map card's state for one Base.
func (h *Handler) baseSetupState(scope projectlibrary.Scope, station *workspace.Workspace, now time.Time) (baseSetupView, error) {
	state := station.GetAssistantProgramState()
	record := state.GetHomeSetup()
	if !record.Open() || station.GetAssistantProjectLink() != nil || !h.assistantLibraryProviderEvidence(scope, station) {
		// A Base set up any other way, a dismissed set-up, or a read-only
		// Base: no card.
		return baseSetupView{}, nil
	}
	view := baseSetupView{Open: true, Folder: record.Folder}
	view.TreeScanScope, view.TreeScanLimit = projectlibrary.TreeScanDisclosure(state.GetSongDetailsConsent())
	if h.assistantLibraryRoots != nil {
		view.PickerAvailable = h.assistantLibraryRoots.PickerAvailable()
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if errors.Is(err, projectlibrary.ErrNotInitialized) {
		view.Stage = baseSetupStart
		view.Linked = len(workspace.SongProjectIDs(h.workspaceTaskStore, state.LinkedProjectIDs))
		return view, nil
	}
	if err != nil {
		return baseSetupView{}, err
	}
	return baseSetupStage(view, doc, record.RootID, h.inactiveRoots(station.ID), now), nil
}

// baseSetupStage is where an initialized library stands for the set-up's root.
func baseSetupStage(view baseSetupView, doc projectlibrary.Document, rootID string, inactive map[string]bool, now time.Time) baseSetupView {
	view.Revision = doc.Revision
	var root *projectlibrary.Root
	for i := range doc.Roots {
		if rootID != "" && doc.Roots[i].ID == rootID && doc.Roots[i].RevokedAt == nil && !inactive[rootID] {
			root = &doc.Roots[i]
		}
	}
	if root == nil {
		view.Stage = baseSetupConnect
		return view
	}
	view.RootID, view.Path, view.Stage = root.ID, root.Path, baseSetupList
	for i := len(doc.Scans) - 1; i >= 0; i-- {
		scan := doc.Scans[i]
		if scan.RootID != root.ID || scan.ScopeID != "" {
			continue
		}
		view.Status = scan.Status
		switch scan.Status {
		case "running":
			view.Stage = baseSetupInterrupted
			if scan.StartedAt.After(processStartedAt) && now.Sub(scan.StartedAt) < listingStale {
				view.Stage = baseSetupListing
			}
		case "complete", "partial":
			if scan.RootRevision == root.Revision {
				songs := listedUnder(doc, root.ID)
				view.Stage, view.Songs, view.Partial = baseSetupResult, &songs, listingPartial(scan)
			}
		}
		break
	}
	return view
}

// GetAssistantLibraryBaseSetup handles
// GET /api/workspaces/{workspaceID}/assistant-program/library/base-setup.
func (h *Handler) GetAssistantLibraryBaseSetup(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	view, err := h.baseSetupState(scope, station, time.Now())
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	_ = orihttp.RespondSuccess(w, view)
}

// RecordAssistantLibraryBaseSetupRoot handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/base-setup/root:
// the Map's press connected the set-up's folder through the library's own
// reviewed commit, and the card follows that root from now on. It grants
// nothing: the root must already be connected to this Base.
func (h *Handler) RecordAssistantLibraryBaseSetupRoot(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		RootID string `json:"root_id"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	rootID := strings.TrimSpace(request.RootID)
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	found := false
	for _, root := range doc.Roots {
		found = found || (root.ID == rootID && root.RevokedAt == nil && !h.inactiveRoots(station.ID)[rootID])
	}
	if rootID == "" || !found {
		_ = orihttp.RespondNotFound(w, "That folder is not connected to this Base")
		return
	}
	h.respondBaseSetupWrite(w, scope, workspace.RecordHomeSetupRoot(h.workspaceTaskStore, station.ID, rootID))
}

// DismissAssistantLibraryBaseSetup handles
// POST /api/workspaces/{workspaceID}/assistant-program/library/base-setup/dismiss:
// the set-up's card is ended for good. Nothing in the library changes.
func (h *Handler) DismissAssistantLibraryBaseSetup(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok || !emptyLibraryAction(w, r) {
		return
	}
	err := workspace.EndHomeSetup(h.workspaceTaskStore, station.ID, time.Now())
	if errors.Is(err, workspace.ErrHomeSetupMissing) {
		err = nil // already ended: the answer is the same
	}
	h.respondBaseSetupWrite(w, scope, err)
}

func (h *Handler) respondBaseSetupWrite(w http.ResponseWriter, scope projectlibrary.Scope, err error) {
	if errors.Is(err, workspace.ErrHomeSetupMissing) {
		_ = orihttp.RespondConflict(w, "This Base has no set-up to finish")
		return
	}
	if err != nil {
		_ = orihttp.RespondInternalError(w, "The Base set-up could not be saved")
		return
	}
	station, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil || station == nil {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return
	}
	view, err := h.baseSetupState(scope, station, time.Now())
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

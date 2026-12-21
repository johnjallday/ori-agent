package workspace

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// downloadHelpStatus is what every open Ori page shows. It names a file only
// when the notice is about one, never a path, and like the Mailroom's own
// listing it is answered only to a page on this Mac.
type downloadHelpStatus struct {
	// Available is false when no workspace links this person's Downloads, or no
	// link can be used now. Mode is still named then, when one was chosen.
	Available bool `json:"available"`
	// Starting: Ori has only just started and cannot say yet.
	Starting bool   `json:"starting,omitempty"`
	Mode     string `json:"mode,omitempty"`
	// Browser says whether Chrome can bring up help with this Downloads now:
	// "ready", or why not, "disconnected" or "unreachable". "When the browser
	// finishes" is offered only when ready, and is paused while it is not.
	Browser string               `json:"browser,omitempty"`
	Links   []downloadHelpOnLink `json:"links,omitempty"` // the one that speaks first
	Notice  *downloadNotice      `json:"notice,omitempty"`
}

type downloadHelpOnLink struct {
	WorkspaceID string `json:"workspace_id"`
	DirectoryID string `json:"directory_id"`
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	Anchored    bool   `json:"anchored,omitempty"`
	// QuickSetup says which reviewed hire fills an open role here.
	QuickSetup bool `json:"quick_setup,omitempty"`
	// Lead is absent when nobody leads the workspace, or the agent is gone.
	Lead *DownloadLead `json:"lead,omitempty"`
}

type downloadNotice struct {
	ID string `json:"id"`
	// Through is the last file the page has been told of. Dismissing names it,
	// so a file that joins while the person presses keeps its own notice.
	Through int    `json:"through"`
	Count   int    `json:"count"`
	Name    string `json:"name,omitempty"`
}

// status reads the current answer. Callers hold mu.
func (s *downloadHelpService) status() downloadHelpStatus {
	if !s.running {
		return downloadHelpStatus{Starting: s.h.helpsWithDownloads()}
	}
	s.verify()
	if len(s.links) == 0 {
		return downloadHelpStatus{Mode: s.mode}
	}
	out := downloadHelpStatus{Available: true, Mode: s.mode}
	_, out.Browser = s.browserPairing(directoryid.At(s.links[0].ref.Path))
	for _, link := range s.links {
		on := downloadHelpOnLink{WorkspaceID: link.ref.WorkspaceID, DirectoryID: link.ref.ID, Anchored: link.anchored, QuickSetup: link.quick}
		// The same record Ask agent addresses, read again for each answer.
		if ws, err := s.h.store.Get(link.ref.WorkspaceID); err == nil && ws != nil {
			on.Name, on.Slug, on.Lead = ws.Name, ws.FolderSlug, s.h.leadOf(ws)
		}
		out.Links = append(out.Links, on)
	}
	if files := s.openFiles(); len(files) > 0 {
		out.Notice = &downloadNotice{ID: s.trigger.id, Through: files[len(files)-1].seq, Count: len(files)}
		if len(files) == 1 {
			out.Notice.Name = files[0].Name
		}
	}
	return out
}

// GetDownloadHelp handles GET /api/downloads/help.
func (h *HTTPHandler) GetDownloadHelp(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) || r.URL.RawQuery != "" {
		orihttp.Forbidden(w, "Use Downloads on this Mac.")
		return
	}
	h.downloadHelp.mu.Lock()
	defer h.downloadHelp.mu.Unlock()
	writeJSON(w, http.StatusOK, h.downloadHelp.status())
}

// helpRequest checks one of the page's own actions and answers with the new
// status, so the page never shows what it only hopes happened.
func (h *HTTPHandler) helpRequest(w http.ResponseWriter, r *http.Request, body any, act func(*downloadHelpService) error) {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || !h.linkedDesktop {
		orihttp.Forbidden(w, "Use Downloads on this Mac.")
		return
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	d.DisallowUnknownFields()
	if err != nil || kind != "application/json" || r.URL.RawQuery != "" || d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		orihttp.BadRequest(w, "Choose an action for Downloads.")
		return
	}
	s := h.downloadHelp
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running {
		orihttp.ServiceUnavailable(w, "Help with new downloads is not running.")
		return
	}
	switch err := act(s); {
	case errors.Is(err, errHelpChoice):
		orihttp.BadRequest(w, "Choose when Ori should help.")
	case errors.Is(err, errNoDownloads):
		orihttp.Conflict(w, "Link Downloads to a workspace first.")
	case errors.Is(err, errBrowserUnready):
		orihttp.Conflict(w, "Connect Chrome to Downloads first, then choose this.")
	case err != nil:
		orihttp.ServiceUnavailable(w, "Couldn’t save that. Try again.")
	default:
		writeJSON(w, http.StatusOK, s.status())
	}
}

// ChooseDownloadHelp handles POST /api/downloads/help/mode.
func (h *HTTPHandler) ChooseDownloadHelp(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mode string `json:"mode"`
	}
	h.helpRequest(w, r, &body, func(s *downloadHelpService) error {
		if !validDownloadHelp(body.Mode) {
			return errHelpChoice
		}
		return s.choose(body.Mode)
	})
}

// LeaveDownloads handles POST /api/downloads/help/leave: dismissing the notice
// as it was shown, or leaving exactly the files a listing showed, one or all.
func (h *HTTPHandler) LeaveDownloads(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Notice  string   `json:"notice"`
		Through int      `json:"through,omitempty"`
		Files   []string `json:"files,omitempty"`
	}
	h.helpRequest(w, r, &body, func(s *downloadHelpService) error {
		return s.leave(body.Notice, func(file arrivedFile) bool {
			if len(body.Files) > 0 {
				return slices.Contains(body.Files, h.arrivalKey(file.downloadID))
			}
			return file.seq <= body.Through
		})
	})
}

// ReturnToDownloads handles POST /api/downloads/help/return: the person came
// back to Ori. Only return mode checks anything.
func (h *HTTPHandler) ReturnToDownloads(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	h.helpRequest(w, r, &body, func(s *downloadHelpService) error {
		s.cameBack()
		return nil
	})
}

package workspace

import (
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/chromefolder"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
)

// SetChromeFolder wires the folder Chrome loads Downloads for Ori from.
func (h *HTTPHandler) SetChromeFolder(folder *chromefolder.Folder) {
	if h != nil {
		h.chromeFolder = folder
	}
}

// PutDownloadsExtension handles POST /api/downloads/browser/folder: it puts
// Downloads for Ori in its one folder on this Mac and shows that folder in
// Finder, selected. Nothing else ever makes the folder. Finder not showing it
// fails nothing: the answer has the path either way, and says which it was.
func (h *HTTPHandler) PutDownloadsExtension(w http.ResponseWriter, r *http.Request) {
	if !h.browserAction(w, r, &struct{}{}) {
		return
	}
	if h.chromeFolder == nil {
		orihttp.ServiceUnavailable(w, "This Ori doesn’t carry Downloads for Ori.")
		return
	}
	path, err := h.chromeFolder.Ensure()
	switch {
	case errors.Is(err, chromefolder.ErrOccupied):
		orihttp.Conflict(w, "Something that isn’t Ori’s folder is at "+path+". Move it away, then try again.")
		return
	case errors.Is(err, chromefolder.ErrNewer):
		orihttp.Conflict(w, "The extension at "+path+" is from a newer Ori and is missing files. Press this in that Ori to repair it.")
		return
	case err != nil:
		logger.Error("Could not write Downloads for Ori", logger.Fields{"error": err.Error()})
		orihttp.ServiceUnavailable(w, "Ori couldn’t save Downloads for Ori on this Mac, so check that the disk has space and Ori can write to its data, then try again.")
		return
	}
	shown := !platform.DesktopOpenDisabled()
	if err := callDesktopOpener(h.revealFile, path); err != nil {
		logger.Warn("Could not show Downloads for Ori in Finder", logger.Fields{"error": err.Error()})
		shown = false
	}
	writeJSON(w, http.StatusOK, map[string]any{"folder": path, "shown": shown})
}

// updateChromeFolder runs once as Ori starts: the copy it carries changes only
// with the program. A failure is logged and leaves the old copy working.
func (h *HTTPHandler) updateChromeFolder() {
	release, err := h.admissionGate.Enter()
	if err != nil {
		return // a reset is under way; the next start does it
	}
	defer release()
	if updated, err := h.chromeFolder.Update(); err != nil {
		logger.Error("Could not update Downloads for Ori", logger.Fields{"error": err.Error()})
	} else if updated {
		logger.Info("Updated Downloads for Ori in its folder")
	}
}

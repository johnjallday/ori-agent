package chathttp

import "strconv"

// FolderWelcome says whether the lead's welcome waits on the folder agent of a
// workspace that was made by feeding a folder. That Commander asks its own first
// question, so the welcome (which would ask a second, unrelated one) is held
// until the folder is set up or kept as it is.
type FolderWelcome string

const (
	// FolderWelcomeNone: not made by feeding a folder; the welcome is unchanged.
	FolderWelcomeNone FolderWelcome = ""
	// FolderWelcomeHold: the Commander is looking, asking, reporting a failure or
	// setting up. No welcome is posted yet.
	FolderWelcomeHold FolderWelcome = "hold"
	// FolderWelcomeAfterSetUp: the folder was set up. The welcome may be posted
	// without its goal question, because the Commander offers a goal itself.
	FolderWelcomeAfterSetUp FolderWelcome = "set_up"
	// FolderWelcomeAfterKept: the folder was kept as it is; the welcome is unchanged.
	FolderWelcomeAfterKept FolderWelcome = "kept"
)

// folderWelcomeReader is the seam to the folder agent. This package, the
// welcome worker and the session store do not import the folder agent: the
// server wires an implementation, as it does for the filing curator's welcome.
type folderWelcomeReader interface {
	FolderWelcome(workspaceID string) FolderWelcome
}

// SetFolderWelcomeReader wires the folder agent's answer. A nil reader (or an
// unwired folder agent) means no workspace is held.
func (h *Handler) SetFolderWelcomeReader(reader folderWelcomeReader) {
	h.folderWelcome = reader
}

// hireLookReader is the seam to the looks a hire started (hire-starts-look):
// the folders, oldest first, and whether one is still under way. The server
// wires it from the folder agent; unwired, no welcome mentions a look.
type hireLookReader interface {
	HireLooks(owner, workspaceID, agent string) (folders []string, looking bool)
}

// SetHireLookReader wires the looks a hire started.
func (h *Handler) SetHireLookReader(reader hireLookReader) {
	h.hireLooks = reader
}

// hireLookLine is the welcome's sentence about the looks the hire that brought
// this lead started (PRD 28, 29), or "" when it started none, so the welcome
// is today's word for word (PRD 30). Ori writes it; no model is asked.
func (h *Handler) hireLookLine(owner, workspaceID, agent string) string {
	if h.hireLooks == nil {
		return ""
	}
	folders, looking := h.hireLooks.HireLooks(owner, workspaceID, agent)
	switch {
	case len(folders) == 0:
		return ""
	case len(folders) == 1 && looking:
		return "I’m looking around " + welcomeText(folders[0], 120) + ". The report will be on the Map when it’s ready."
	case len(folders) == 1:
		return "I looked around " + welcomeText(folders[0], 120) + ". The report is waiting on the Map."
	case looking:
		return "I’m looking around " + strconv.Itoa(len(folders)) + " linked folders, one at a time. The reports will be on the Map when they’re ready."
	default:
		return "I looked around " + strconv.Itoa(len(folders)) + " linked folders. The reports are waiting on the Map."
	}
}

// folderWelcomeFor is the hold on this workspace's welcome.
func (h *Handler) folderWelcomeFor(workspaceID string) FolderWelcome {
	if h.folderWelcome == nil {
		return FolderWelcomeNone
	}
	return h.folderWelcome.FolderWelcome(workspaceID)
}

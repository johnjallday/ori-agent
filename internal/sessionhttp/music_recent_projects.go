package sessionhttp

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Keep runtime capability checks separate from install recommendations and
// reviewed release floors. Neither a newer version nor a familiar name is a
// read grant. A test installation must be the host's exact staged dev source.
func recentPackageOK(p plugin.InstalledPlugin, e reviewedintegration.Entry, minimum, dev string) bool {
	return p.Enabled && p.Name == e.PluginID && p.Format == e.SourceFormat && p.Generation > 0 && p.ComponentFingerprint != "" && !p.InstalledAt.IsZero() && reviewedintegration.AtLeast(p.Version, minimum) && (e.IsPinnedSource(p.Source) || (filepath.IsAbs(dev) && filepath.IsAbs(p.Source) && filepath.Clean(dev) == filepath.Clean(p.Source)))
}
func recentPackageStamp(p plugin.InstalledPlugin) string {
	// The source may be an absolute staging path; only this digest is stored.
	b, _ := json.Marshal([]any{p.Name, p.Version, p.Generation, p.ComponentFingerprint, p.Source, p.InstalledAt.UTC().Format(time.RFC3339Nano)})
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func (h *Handler) ConfigureRecentProjects(db *database.DB, read projectlibrary.RecentReader, gate *resetstate.WorkGate, homeDev, readerDev string) *projectlibrary.RecentProjects {
	resolve := func(scope projectlibrary.Scope, home *workspace.Workspace) projectlibrary.RecentProviders {
		var providers projectlibrary.RecentProviders
		if h.installedPluginLister == nil || home == nil {
			return providers
		}
		state := home.GetAssistantProgramState()
		if state == nil || !state.PluginAvailable {
			return providers
		}
		owner := state.HomeProvider
		if owner == nil && state.GroupTemplate != nil {
			owner = state.GroupTemplate.ProgramHomeOwner
		}
		if owner == nil || owner.PluginID != scope.ProviderID || owner.ProgramID != scope.ProgramID {
			return providers
		}
		installed, err := h.installedPluginLister.List()
		if err != nil || !libraryInstallationMatches(home, state, owner, installed) {
			return providers
		}
		app, ok := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID)
		if !ok {
			return providers
		}
		homeProvider, homeOK := reviewedintegration.HomeProviderFor(app.HomePluginID)
		reader, readerOK := reviewedintegration.ForPlugin(app.ReaderPluginID)
		if !homeOK || homeProvider.ProgramID != scope.ProgramID || !readerOK || reader.ExpectedBlueprintID != app.BlueprintID {
			return providers
		}
		for _, p := range installed {
			switch p.Name {
			case scope.ProviderID:
				if recentPackageOK(p, homeProvider.ReleaseEntry(), app.HomeSince, homeDev) {
					providers.Home = recentPackageStamp(p)
				}
			case reader.PluginID:
				if recentPackageOK(p, reader, app.ReaderSince, readerDev) && plugin.DeclaresProjectRecents(p) {
					providers.Reader = recentPackageStamp(p)
					providers.Plugin = p
				}
			}
		}
		return providers
	}
	h.recentProjects = projectlibrary.NewRecentProjects(db, h.assistantLibraryRoots, resolve, read, gate)
	return h.recentProjects
}

// Use POST even for the inert view so the browser supplies its Origin. All
// actions operate on the authenticated owner's Home, never an ID or file
// named in the body. Forget does not depend on either plugin being present.
func (h *Handler) HomeRecentProjects(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !workspace.ExactLocalOrigin(r) {
		_ = orihttp.RespondForbidden(w, "Recent Projects is available only in this local Home")
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Recent Projects does not accept query parameters")
		return
	}
	var q struct {
		Action string  `json:"action"`
		Epoch  *string `json:"epoch"`
	}
	if !decodeLibraryAction(w, r, &q) {
		return
	}
	switch q.Action {
	case "view":
		if q.Epoch != nil {
			_ = orihttp.RespondBadRequest(w, "A view does not select a grant")
			return
		}
	case "allow", "share", "unshare", "forget", "refresh":
		if q.Epoch == nil || len(*q.Epoch) > 64 {
			_ = orihttp.RespondBadRequest(w, "The displayed permission is required")
			return
		}
	default:
		_ = orihttp.RespondBadRequest(w, "Unknown Recent Projects action")
		return
	}
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var err error
	switch q.Action {
	case "view":
	case "refresh":
		err = h.recentProjects.Refresh(r.Context(), scope, *q.Epoch)
	default:
		err = h.recentProjects.Permission(r.Context(), scope, q.Action, *q.Epoch)
	}
	var view projectlibrary.RecentView
	if err == nil {
		view, err = h.recentProjects.View(r.Context(), scope)
	}
	if err != nil {
		if errors.Is(err, projectlibrary.ErrConflict) {
			_ = orihttp.RespondConflict(w, "Recent Projects changed. Check this Home again.")
		} else {
			_ = orihttp.RespondNotFound(w, "Recent Projects is unavailable for this Home")
		}
		return
	}
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.RecentView
		ProjectApp *projectAppDisplay `json:"project_app,omitempty"`
	}{view, libraryProjectApp(scope)})
}

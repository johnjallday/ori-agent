package sessionhttp

import (
	"context"
	"net/http"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	musicProviderID = "music-project-management"
	musicProgramID  = "music-producer-assistant"
)

// An optional, in-memory handoff from one approved survey. Retain the
// smallest places the survey already saw, never walk the filesystem again.
// Everyday roots also contain their children's counts.
func musicPlaces(survey folderdigest.Survey) []everydayPlace {
	app, ok := folderdigest.ProjectAppForHome(musicProviderID, musicProgramID)
	if !ok || survey.End == folderdigest.SurveyStopped {
		return nil
	}
	var places, parents []everydayPlace
	children := map[string]int{}
	for _, p := range survey.Places {
		if p.Unlisted || p.Identity == "" || (p.State != folderdigest.SurveyRead && p.State != folderdigest.SurveyPartial) {
			continue
		}
		found := newEverydayPlace(p)
		for _, h := range p.Holds {
			if h.Shape == folderdigest.ShapeAudio && h.Format == app.Format && h.Count > 0 {
				found.songs += h.Count
			}
		}
		if found.songs == 0 {
			continue
		}
		if p.Key != "" {
			found.key = p.Key
			parents = append(parents, found)
		} else {
			children[p.In] += found.songs
			places = append(places, found)
		}
	}
	for _, parent := range parents {
		if parent.songs > children[parent.key] {
			places = append(places, parent)
		}
	}
	return places[:min(len(places), everydayFound)]
}

type musicFolderRequest struct {
	Source string `json:"source"`
	Scan   string `json:"scan,omitempty"`
	Choice string `json:"choice,omitempty"`
}

type musicFolder struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Path        string `json:"path"`
	Songs       int    `json:"songs,omitempty"`
	identity    string
	owner, home string
}

func (p musicFolder) PortfolioRoot(_ context.Context, owner, key, home string) (string, string, error) {
	if owner == "" || home == "" || owner != p.owner || home != p.home || p.Key == "" || p.Key != key || p.identity == "" || directoryid.At(p.Path) != p.identity {
		return "", "", projectlibrary.ErrUnavailable
	}
	return p.Path, p.identity, nil
}

func (h *Handler) musicFolders(ctx context.Context, scope projectlibrary.Scope, req musicFolderRequest) ([]musicFolder, bool) {
	owner := scope.OwnerUserID
	rows := []musicFolder{}
	seen := map[string]bool{}
	add := func(label, ref, path, identity string, count int) {
		if identity == "" || seen[identity] || path == "" {
			return
		}
		stamp := directoryid.ListingStamp(owner, scope.HomeID, path, ref, identity)
		if stamp == "" {
			return
		}
		seen[identity] = true
		rows = append(rows, musicFolder{Key: stamp, Name: label, Path: path, Songs: count, identity: identity, owner: owner, home: scope.HomeID})
	}
	switch req.Source {
	case "scan":
		if h.folderManager == nil || req.Scan == "" {
			return nil, false
		}
		hq := h.folderManager.EverydayHQ(ctx, owner)
		scan, ok := h.everydayScans.result(everydayScanKey(owner, hq), req.Scan)
		if !ok || hq == "" || scan.End == "stopped" {
			return nil, false
		}
		for _, place := range scan.music {
			add(filepath.Base(place.path), scan.Token, place.path, place.identity, place.songs)
		}
	case "workspaces":
		if req.Scan != "" || h.workspaceStore == nil {
			return nil, false
		}
		ids, err := h.workspaceStore.List()
		if err != nil {
			return nil, false
		}
		for _, id := range ids {
			ws, err := h.workspaceStore.Get(id)
			if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID != owner || !ws.IsAnchored() || ws.GetStatus() != workspace.StatusActive || id == scope.HomeID {
				continue
			}
			ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
			if err != nil || ref == nil {
				continue
			}
			identity := directoryid.At(ref.Path)
			if saved, ok := ws.SharedData[everydayRootKey]; ok && saved != identity {
				continue
			}
			add(ws.Name, id, ref.Path, identity, 0)
		}
	default:
		return nil, false
	}
	return rows, true
}

// A choice only reviews a root. It cannot grant access, start a scan, change
// the folder's existing workspace or enable a plugin. Native selections use
// the same review and commit endpoints as before.
func (h *Handler) ReviewMusicFolder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if scope.ProviderID != musicProviderID || scope.ProgramID != musicProgramID ||
		h.everydayAllowed == nil || !h.everydayAllowed(r, scope.OwnerUserID) || h.homeExperience(scope, station) == nil ||
		!h.assistantLibraryProviderEvidence(scope, station) || h.assistantLibraryRoots == nil {
		_ = orihttp.RespondForbidden(w, "Open the current Music Production Base locally in Ori.")
		return
	}
	var req musicFolderRequest
	if !decodeLibraryAction(w, r, &req) {
		return
	}
	rows, current := h.musicFolders(r.Context(), scope, req)
	if !current || r.URL.RawQuery != "" {
		_ = orihttp.RespondConflict(w, "These folders are no longer available. Choose a folder again.")
		return
	}
	if req.Choice == "" {
		app, _ := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID)
		_ = orihttp.RespondSuccess(w, map[string]any{"folders": rows, "project_app": app.Name})
		return
	}
	for _, row := range rows {
		if row.Key != req.Choice {
			continue
		}
		token, path, scan, err := h.ReviewPortfolioRoot(r.Context(), scope.OwnerUserID, scope.HomeID, req.Choice, row)
		if err != nil || token == "" || path != row.Path || scan || directoryid.At(path) != row.identity {
			break
		}
		_ = orihttp.RespondSuccess(w, map[string]any{"token": token, "root_path": path, "includes_scan": false})
		return
	}
	_ = orihttp.RespondConflict(w, "That folder changed or cannot be linked. Choose it again.")
}

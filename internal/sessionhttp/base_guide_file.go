package sessionhttp

import (
	"context"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

// Opening setup may discover a file. Read it automatically only to verify a
// previous approval for this exact owner, Base and manager. Never fall back
// to earlier content when a file changes, vanishes or becomes unsafe.
func (h *Handler) loadGuideFile(ctx context.Context, ws *workspace.Workspace, g *baseGuide) {
	tracked := g.approved != ""
	g.FileApproved = tracked
	if tracked {
		g.Guide = nil
	}
	target, data, err := h.workspaceStore.ReadBaseGuideFile(ctx, ws, tracked)
	g.target, g.FilePath = target, target.Path
	switch {
	case err != nil:
		g.FileStatus = "unavailable"
	case !target.Exists && tracked:
		g.FileStatus = "missing"
	case !target.Exists:
		g.FileStatus = "new"
	case !tracked:
		g.FileStatus = "found"
	case target.Digest != g.approved:
		g.FileStatus = "changed"
	default:
		g.Guide = parseGuideMarkdown(data)
		g.FileStatus = "saved"
		if g.Guide == nil {
			g.FileStatus = "unavailable"
		}
	}
}

// An edited or copied file is local data. First show its parsed contents,
// then accept only the exact bytes the owner chose to use for this manager.
func (h *Handler) reviewGuideFile(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, g *baseGuide, a guideAction) {
	if a.Look != nil || a.Organize != nil || a.Preferences != nil || a.Step != 0 || len(a.Titles) != 0 ||
		(a.Action == "preview_guide_file" && a.Review != "") {
		_ = orihttp.RespondBadRequest(w, "Check the file review.")
		return
	}
	if g.FileStatus != "found" && g.FileStatus != "changed" {
		_ = orihttp.RespondConflict(w, guideChanged)
		return
	}
	target, data, err := h.workspaceStore.ReadBaseGuideFile(r.Context(), ws, true)
	if err != nil || !target.Exists || target.FolderID != g.target.FolderID || target.Path != g.target.Path {
		_ = orihttp.RespondConflict(w, guideChanged)
		return
	}
	review := baseProof("base-guide-file", g.Revision, target)
	if a.Action == "approve_guide_file" && a.Review != review {
		_ = orihttp.RespondConflict(w, "BASE.md changed. Reopen it to check the new version.")
		return
	}
	guide := parseGuideMarkdown(data)
	if guide == nil || (ws.Kind == "workspace" && (guide.Name != "Documents" || guide.Scope != "context")) {
		_ = orihttp.RespondBadRequest(w, "BASE.md doesn’t match Ori’s guide format. Keep the headings and one line per description, or rename the file to save a new guide.")
		return
	}
	if a.Action == "preview_guide_file" {
		_ = orihttp.RespondSuccess(w, map[string]any{"guide": guide, "review": review})
		return
	}
	g.target, g.Guide = target, guide
	h.commitBaseGuide(w, r, ws, g, a.Action)
}

func (h *Handler) commitGuideFile(ctx context.Context, ws *workspace.Workspace, g *baseGuide, approve bool) error {
	var data []byte
	if approve {
		g.approved = g.target.Digest
	} else {
		if g.FileStatus != "new" && g.FileStatus != "missing" && g.FileStatus != "saved" {
			return workspace.ErrSourceChanged
		}
		data = g.Guide.markdown()
		g.approved = workspacecontinuity.Digest(data)
	}
	g.publishing = true
	return h.workspaceStore.CommitBaseGuideFile(ctx, ws, g.target, data, func(publish func() error) error {
		return h.saveBaseGuide(ctx, ws, g, publish)
	})
}

package sessionhttp

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"

	"github.com/google/uuid"
)

// Internal only. The public workspace creator has no switch for choosing a
// workspace ID, overriding an owner, or claiming a Quick setup receipt.
type everydayCreateKey struct{}

const firstStepsLinkKey = "first_steps_link_request"

type everydayCreate struct {
	id, owner, hq string
	linkRequest   string
	folder        everydayFolder
}

func everydayID(review string) string {
	return uuid.NewHash(sha256.New(), uuid.NameSpaceURL, []byte("ori:everyday:"+review), 8).String()
}

func (h *Handler) setupEveryday(ctx context.Context, owner, hq string, row *everydayFolder, review, request string) {
	row.Review = ""
	if row.Problem != "" {
		return
	}
	if row.witness(owner, hq) != review {
		problem := "The folder changed. Review its location again before linking."
		if row.found {
			problem = "This folder moved or changed. " + everydayLookAgain
		}
		*row = everydayFolder{Key: row.Key, Problem: problem, Name: row.Name, found: row.found}
		return
	}
	id := everydayID(review)
	if row.WorkspaceID != "" {
		// Includes a lost response, and a parallel ordinary create. Never
		// re-staff or change permissions on either one.
		row.Added = row.WorkspaceID == id && (request == "" || request == row.LinkRequest)
		return
	}
	row.Problem = "Couldn’t finish setup. Retry to check this folder."
	if ctx.Err() != nil || h.folderManager.EverydayHQ(ctx, owner) != hq {
		return
	}
	base := map[string]string{"documents": "Documents", "downloads": "Downloads", "desktop": "Desktop"}[row.Key]
	if row.found {
		base = row.Name
	}
	name := base
	for i := 2; h.WorkspaceNameTaken(ctx, name); i++ {
		if i > 100 {
			return
		}
		name = fmt.Sprintf("%s %d", base, i)
	}
	// Finish one confirmed entry even if the connection drops. Do not start
	// later entries on a cancelled request. A late error (e.g. welcome
	// registration) cannot undo a durable row and sidecar.
	quick := everydayCreate{id: id, owner: owner, hq: hq, folder: *row, linkRequest: request}
	createCtx := context.WithValue(context.WithoutCancel(ctx), everydayCreateKey{}, quick)
	_, createErr := h.createFromTemplate(createCtx, createWorkspaceRequest{Name: name, AnchorPath: row.Path})
	result, ok := h.everydayRow(*row, owner, hq, "")
	if !ok || result.witness(owner, hq) != review || result.WorkspaceID == "" || result.Problem != "" {
		return
	}
	if result.WorkspaceID != id && createErr == nil {
		return
	}
	result.Added = result.WorkspaceID == id && (request == "" || request == result.LinkRequest)
	result.Holds, result.Note = row.Holds, row.Note
	result.Suggested, result.Label, result.Why = row.Suggested, row.Label, row.Why
	*row = result
}

// Re-resolve the row, one of the three or a found one, both at preflight and
// inside the ordinary attach commit lock. The pending primary row must not
// conflict with its own sidecar. Unlike validateAnchorPath this path refuses a
// portable marker without reading it.
func (h *Handler) validateCreationAnchor(ctx context.Context, path, ignoreID string) (string, *anchorPathError) {
	quick, ok := ctx.Value(everydayCreateKey{}).(everydayCreate)
	if !ok {
		op := creationOperationFrom(ctx)
		return h.checkAnchorPath(path, ignoreID, op == nil || op.manager == nil)
	}
	if (ignoreID == "" || ignoreID == quick.id) && h.folderManager.EverydayHQ(ctx, quick.owner) == quick.hq {
		row, ok := h.everydayRow(quick.folder, quick.owner, quick.hq, ignoreID)
		if ok && row.Path == path && row.identity == quick.folder.identity && row.Problem == "" && row.WorkspaceID == "" {
			return path, nil
		}
	}
	return "", anchorError("folder_review_changed", "The folder changed. Review it again.", http.StatusConflict)
}

// A recreated anchor (even for the same physical directory) must not
// inherit an old hiring decision. The review also binds the active HQ.
func vacancyReview(witness, reference string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("vacancy\x00"+witness+"\x00"+reference)))
}

package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// A suggested new folder is made only when the person ticks it in Files, and
// its name is theirs to retype. Both are edits of the server-held draft, like
// a changed choice: each is the proposal's next revision, with no model call,
// so a reload, the chat card and a late answer from the lead all see them. A
// lead's revision keeps the tick of a new folder it still proposes under the
// same name (resolveChoices reuses that entry); a newly proposed one starts
// unticked.

// newFolderNameRefused is a typed name Files will not use: the page shows the
// sentence under the folder's heading and keeps the previous name.
const newFolderNameRefused = "name_refused"

// EditFolderProposalNewFolder ticks, unticks or renames one suggested new
// folder of the draft.
func (h *HTTPHandler) EditFolderProposalNewFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision int     `json:"revision"`
		Name     string  `json:"name"`
		Ticked   *bool   `json:"ticked,omitempty"`
		Rename   *string `json:"rename,omitempty"`
	}
	if err := proposalBody(w, r, &body); err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if (body.Ticked == nil) == (body.Rename == nil) {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Tick or rename one new folder."))
		return
	}
	rec, err := h.proposalFor(r)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	h.proposals.mu.Lock()
	view := rec.snapshot(time.Now())
	if refusal, ok := editableNewFolder(view, body.Revision, body.Name); !ok {
		h.proposals.mu.Unlock()
		if refusal == "" {
			writeMoveRefusal(w, refuse(http.StatusBadRequest, "Choose one of the suggested new folders."))
		} else {
			proposalConflict(w, view, refusal)
		}
		return
	}
	if body.Ticked != nil {
		defer h.proposals.mu.Unlock()
		for i := range rec.view.Folders {
			if rec.view.Folders[i].Name == body.Name {
				rec.view.Folders[i].Ticked = *body.Ticked
			}
		}
		rec.view.Revision++
		rec.updated = time.Now()
		writeJSON(w, http.StatusOK, rec.snapshot(time.Now()))
		return
	}
	base, rel, place := rec.newFolderBase()
	h.proposals.mu.Unlock()

	// The name is checked against the folder on disk outside the store's
	// lock; the draft must still be the one it was checked for.
	name, refusal := h.newFolderNameRefusal(base, rel, place, view, body.Name, *body.Rename)
	h.proposals.mu.Lock()
	defer h.proposals.mu.Unlock()
	current := rec.snapshot(time.Now())
	if again, ok := editableNewFolder(current, body.Revision, body.Name); !ok {
		if again == "" {
			again = "The proposal changed. Review it again."
		}
		proposalConflict(w, current, again)
		return
	}
	if refusal != "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": refusal, "code": newFolderNameRefused, "proposal": current})
		return
	}
	if name == body.Name {
		writeJSON(w, http.StatusOK, current)
		return
	}
	rec.renameNewFolder(body.Name, name)
	rec.view.Revision++
	rec.updated = time.Now()
	writeJSON(w, http.StatusOK, rec.snapshot(time.Now()))
}

// editableNewFolder says the draft can take an edit of the new folder name at
// this revision. A refusal with words is a conflict the views redraw from; an
// empty one names no new folder of the draft.
func editableNewFolder(view folderProposalView, revision int, name string) (string, bool) {
	if !live(view.State) || view.State == proposalAsking || view.State == proposalApplying {
		return "This proposal can’t be changed now.", false
	}
	if revision != view.Revision {
		return "The proposal changed. Review it again.", false
	}
	for _, f := range view.Folders {
		if f.Name == name && !f.Existing {
			return "", true
		}
	}
	return "", false
}

// newFolderBase is where the proposal's new folders would be made, and the
// name the views give that folder. The store lock is held.
func (rec *folderProposalRecord) newFolderBase() (DirectoryReference, string, string) {
	if rec.place != nil {
		return rec.place.ref, "", rec.view.Place
	}
	return rec.ref, rec.parent, rec.view.Place
}

// renameNewFolder gives a new folder its typed name, with its files, its tick
// and the lead's reason. The store lock is held.
func (rec *folderProposalRecord) renameNewFolder(from, to string) {
	for i := range rec.view.Folders {
		if rec.view.Folders[i].Name == from {
			rec.view.Folders[i].Name = to
		}
	}
	for i, c := range rec.view.Choices {
		if c == from {
			rec.view.Choices[i] = to
		}
	}
	if reason, ok := rec.view.Reasons[from]; ok {
		delete(rec.view.Reasons, from)
		rec.view.Reasons[to] = reason
	}
}

// newFolderNameRefusal checks a typed name the way a suggested new folder is
// checked (checkNewFolder), and that nothing in this proposal or at the top of
// the folder already has it. It returns the name to keep, or the sentence
// that says why not.
func (h *HTTPHandler) newFolderNameRefusal(base DirectoryReference, rel, place string, view folderProposalView, from, raw string) (string, string) {
	name := strings.TrimSpace(raw)
	switch {
	case name == "":
		return "", "A new folder needs a name."
	case strings.ContainsAny(name, `/\`):
		return "", "A folder name can’t contain / or \\."
	case !utf8.ValidString(name) || len(name) > 255 || name == "." || name == ".." || strings.IndexFunc(name, unicode.IsControl) >= 0:
		return "", "That name can’t be used for a folder."
	case ContainedEntryExcluded(name):
		return "", "Files doesn’t make hidden folders. Choose a name that doesn’t start with a dot."
	}
	if name == from {
		return name, ""
	}
	for _, f := range view.Folders {
		if f.Name == from || !strings.EqualFold(f.Name, name) {
			continue
		}
		if f.Existing {
			return "", place + " already has a folder called “" + f.Name + "”. Pick it with Change folder…."
		}
		return "", "This proposal already suggests a new folder called “" + f.Name + "”. Pick it with Change folder…."
	}
	unavailable := "Files can’t check " + place + " now. Refresh Files and select again."
	root, _, err := openLinkedRoot(base.Path)
	if err != nil {
		return "", unavailable
	}
	defer func() { _ = root.Close() }()
	dir, release, err := openLinkedFolder(root, rel)
	if err != nil {
		return "", unavailable
	}
	defer release()
	taken, folder, err := entryNamed(dir, name)
	switch {
	case err != nil:
		return "", unavailable
	case taken != "" && folder:
		return "", place + " already has a folder called “" + taken + "”. Choose another name."
	case taken != "":
		return "", place + " already has a file called “" + taken + "”. Choose another name."
	}
	if !h.validMutationFolder(filepath.Join(base.Path, filepath.FromSlash(rel))) {
		return "", "Files can’t make folders in " + place + "."
	}
	return name, ""
}

// entryNamed finds an entry of this name, in any letter case, in dir, and says
// whether it is a folder.
func entryNamed(dir *os.Root, name string) (string, bool, error) {
	f, err := dir.Open(".")
	if err != nil {
		return "", false, err
	}
	defer func() { _ = f.Close() }()
	names, err := f.Readdirnames(-1)
	if err != nil {
		return "", false, err
	}
	for _, existing := range names {
		if strings.EqualFold(existing, name) {
			info, err := dir.Lstat(existing)
			return existing, err == nil && info.IsDir(), nil
		}
	}
	return "", false, nil
}

package folderagent

import (
	"errors"
	"slices"

	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Work on a detached snapshot. Commit the cursor, names, and frozen families
// in one revision-checked update. A changed prefix invalidates the cursor,
// never a previous decision; the owner explicitly starts the next pass.
func (r *Record) nextDocumentsPage(a EverydayLook, view DocumentsSummary) error {
	d, m := r.DocumentsLook, r.Map
	page, next, err := workspace.ListWitnessedRootPage(a.Root, a.Identity, d.Cursor)
	if errors.Is(err, workspace.ErrPageInterrupted) {
		d.Interrupted, d.Partial, d.Gaps = true, true, true
		d.Cursor = workspace.DirectoryCursor{}
		d.Fresh = nil
		return nil
	}
	if err != nil {
		return err
	}
	// Legacy reports didn't store the batch. Resolve it before adding names.
	checked := r.checkedNames()
	seen := make(map[string]string, len(m.Folders)+len(d.Files))
	for _, folder := range m.Folders {
		seen[folder.Path] = folder.BranchWitness
	}
	for name, v := range d.Versions {
		seen[name] = v.Identity
	}
	d.Gaps = d.Gaps || page.Incomplete || d.Cursor.Offset == 0
	d.Fresh = nil
	if d.Versions == nil {
		d.Versions = make(map[string]workspace.SourceVersion)
	}
	for _, e := range page.Entries {
		if !keepObserved(e) {
			d.Gaps = true
			continue
		}
		if identity, ok := seen[e.Name]; ok {
			// Never refresh the witness of an original, even on a new pass.
			if identity != e.Version.Identity {
				d.Gaps = true
			}
			continue
		}
		if len(seen) >= foldermap.MaxFolders {
			page.Truncated = true
			break
		}
		seen[e.Name] = e.Version.Identity
		m.Entries++
		if e.Kind == "folder" {
			m.Folders = append(m.Folders, foldermap.Folder{Path: e.Name, State: foldermap.StateUnopened, BranchWitness: e.Version.Identity})
			m.Folders[0].Subfolders++
			d.Fresh = append(d.Fresh, e.Name)
		} else {
			m.Folders[0].Files++
			d.Files = append(d.Files, ObservedName{Name: e.Name, Modified: e.ModTime.UTC()})
			d.Versions[e.Name] = e.Version
		}
	}
	d.Interrupted = false
	d.Cursor = next
	d.Partial = d.Gaps || page.Truncated
	m.Stopped = ""
	if page.Truncated {
		m.Stopped = foldermap.StopEntries
	}
	if len(checked) > 0 {
		d.Advice.Checked = checked
	} else {
		// A later page cannot enlarge an already decided local family.
		fresh := DocumentsSummary{Folders: d.Fresh}
		fresh.localGroup()
		advice := &DocumentsAdvice{Groups: fresh.Suggestions}
		if d.Advice != nil {
			advice.Problem = d.Advice.Problem
		}
		r.mergeDocumentsAdvice(view, advice)
	}
	return m.Validate()
}

// Merge validated results only. Keep the original reason and title when an
// earlier set reappears; never rewrite a correction or revive a dismissal.
func (r *Record) mergeDocumentsAdvice(view DocumentsSummary, next *DocumentsAdvice) {
	d := r.DocumentsLook
	checked := r.checkedNames()
	if next.Problem != "" && len(checked) > 0 {
		// The previous model answer is still evidence, not a review of the
		// interrupted batch. Offer only local families for its new names.
		batch, reused := r.reviewBatch(checked)
		local := DocumentsSummary{Folders: slices.Sorted(slices.Values(batch.Folders[len(reused):]))}
		local.localGroup()
		next.Observation, next.Question, next.Next = d.Advice.Observation, d.Advice.Question, d.Advice.Next
		next.Limited, next.Groups = true, local.Suggestions
	}
	for _, name := range next.Checked {
		if !slices.Contains(checked, name) {
			checked = append(checked, name)
		}
	}
	next.Checked = checked
	groups := make([]FolderSuggestion, 0, len(view.Suggestions)+len(next.Groups))
	for _, g := range view.Suggestions {
		if g.Manual {
			continue // owner creations live outside model advice
		}
		g.ID, g.Group, g.History = "", nil, nil
		groups = append(groups, g)
	}
	for _, g := range next.Groups {
		if !slices.ContainsFunc(view.Suggestions, func(old FolderSuggestion) bool { return slices.Equal(old.Folders, g.Folders) }) {
			groups = append(groups, g)
		}
	}
	next.Groups = groups
	d.Advice = next
}

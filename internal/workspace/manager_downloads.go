package workspace

import (
	"cmp"
	"context"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

func (a linkedActions) awaitsReview(entry DirectoryEntry, seen map[string]bool) bool {
	return a.SuggestFolders && a.MoveSelection != "" && !seen[entry.downloadID]
}

func (h *HTTPHandler) inboxChatVersion(ref DirectoryReference, root string, entry DirectoryEntry) string {
	return h.signLinked(ref, root, entry.RelativePath, "inbox-chat-version", []any{entry.downloadID, entry.Version}, 0)
}

type managerFile struct {
	Name      string    `json:"name"`
	Modified  time.Time `json:"modified"`
	Size      int64     `json:"size"`
	Selection string    `json:"move_selection,omitempty"`
	Version   string    `json:"chat_version,omitempty"`
}

type copySuggestion struct {
	// Indices into Entries, with the recommended keeper first.
	Rows     []int `json:"rows"`
	Selected []int `json:"selected"`
}

type downloadsReview struct {
	Entries  []managerFile    `json:"entries"`
	Partial  bool             `json:"partial"`
	ReadOnly bool             `json:"read_only"`
	Skipped  int              `json:"skipped"`
	Groups   []copySuggestion `json:"groups,omitempty"`
}

func (m ReviewManager) downloads(ctx context.Context, h *HTTPHandler, id, link, idea string) (downloadsReview, error) {
	out := downloadsReview{Entries: []managerFile{}}
	ref, err := h.linkedFileSource(id, link)
	if err != nil || !downloadsLink(ref) || h.ownDownloads == nil || h.openFile == nil || h.typedFolderPaths == nil {
		return out, ErrSourceMissing
	}
	unlock := lockLinkedMoves(ref)
	defer unlock()
	fresh, err := h.linkedFileSource(id, link)
	if err != nil || fresh != ref || !h.validMutationFolder(ref.Path) || !h.ownDownloads(ref.Path) {
		return out, ErrSourceChanged
	}
	listing, err := ListWitnessedPage(ref.Path, "", m.Root, m.Root)
	if err != nil {
		return out, err
	}
	seen, _, _, err := h.linkedMoves.reviewSnapshot(ref, listing)
	if err != nil {
		return out, err
	}
	out.Partial = listing.Incomplete || listing.Truncated
	out.ReadOnly = !desktopWriteAccess(ref.Path)
	expires := time.Now().Add(linkedSelectionTTL).Unix()
	for _, entry := range listing.Entries {
		if entry.Kind != "file" || entry.downloadID == "" || !entry.mode.IsRegular() {
			continue
		}
		actions := h.linkedActions(ref, m.Root, entry, expires)
		if !actions.awaitsReview(entry, seen) {
			continue
		}
		f := managerFile{Name: entry.Name, Size: entry.Size, Modified: entry.ModTime}
		if idea == "summarize" {
			if !strings.EqualFold(path.Ext(f.Name), ".pdf") {
				continue
			}
			// The chooser can match a file again but has no read capability.
			f.Version = h.inboxChatVersion(ref, m.Root, entry)
		} else if !out.ReadOnly {
			f.Selection = actions.MoveSelection
		}
		out.Entries = append(out.Entries, f)
	}
	if idea == "summarize" {
		slices.SortStableFunc(out.Entries, func(a, b managerFile) int { return b.Modified.Compare(a.Modified) })
		out.Entries = out.Entries[:min(6, len(out.Entries))]
		return out, nil
	}
	if out.ReadOnly {
		return out, nil
	}
	index, skipped := comparisonSet(out.Entries)
	out.Skipped = skipped
	if len(index) == 0 {
		return out, nil
	}
	sources := make([]linkedMoveBodyItem, len(index))
	for i, j := range index {
		f := out.Entries[j]
		sources[i] = linkedMoveBodyItem{Path: f.Name, Selection: f.Selection}
	}
	root, witness, err := openLinkedRoot(ref.Path)
	if err != nil {
		return out, err
	}
	defer func() { _ = root.Close() }()
	if witness != m.Root {
		return out, ErrSourceChanged
	}
	copies, err := h.findDownloadCopies(ctx, ref, root, witness, sources)
	if err != nil {
		return out, err
	}
	out.Skipped += len(copies.Skipped)
	for _, group := range copies.Groups {
		for i, j := range group {
			group[i] = index[j]
		}
		out.Groups = append(out.Groups, suggestCopies(out.Entries, group))
	}
	return out, nil
}

// Never read a singleton or truncate a size bucket to fit the read budget.
func comparisonSet(files []managerFile) ([]int, int) {
	buckets := map[int64][]int{}
	var sizes []int64
	skipped := 0
	for i, f := range files {
		if f.Selection == "" || f.Size <= 0 || f.Size > copyFileLimit {
			skipped++
			continue
		}
		if len(buckets[f.Size]) == 0 {
			sizes = append(sizes, f.Size)
		}
		buckets[f.Size] = append(buckets[f.Size], i)
	}
	var indexes []int
	var remaining int64 = copyScanLimit
	for _, size := range sizes {
		group := buckets[size]
		if len(group) < 2 {
			continue
		}
		cost := size * int64(len(group))
		if len(indexes)+len(group) > maxLinkedMoveItems || cost > remaining {
			skipped += len(group)
			continue
		}
		indexes = append(indexes, group...)
		remaining -= cost
	}
	return indexes, skipped
}

var copySuffix = regexp.MustCompile(`(?:\s*\([1-9]\d{0,2}\)|[ _-]+copy(?:[ _-]*\d+)?)$`)

// Only preselect conventional copy names after byte verification. A renamed
// file can have its own purpose. Prefer the original name, then oldest file.
func suggestCopies(files []managerFile, rows []int) copySuggestion {
	names, bases, originals := map[int]string{}, map[int]string{}, map[string]bool{}
	for _, i := range rows {
		name := strings.ToLower(norm.NFKC.String(files[i].Name))
		ext := path.Ext(name)
		base := copySuffix.ReplaceAllString(strings.TrimSuffix(name, ext), "") + ext
		names[i], bases[i] = name, base
		if base != name {
			originals[base] = true
		}
	}
	rank := func(i int) int {
		if originals[names[i]] {
			return 0
		}
		if names[i] != bases[i] {
			return 2
		}
		return 1
	}
	slices.SortFunc(rows, func(a, b int) int {
		return cmp.Or(cmp.Compare(rank(a), rank(b)), files[a].Modified.Compare(files[b].Modified), strings.Compare(files[a].Name, files[b].Name))
	})
	out := copySuggestion{Rows: rows, Selected: []int{}}
	for _, i := range rows[1:] {
		if names[i] != bases[i] && bases[i] == bases[rows[0]] {
			out.Selected = append(out.Selected, i)
		}
	}
	return out
}

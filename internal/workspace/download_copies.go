package workspace

import (
	"bytes"
	"context"
	"os"

	"github.com/johnjallday/ori-agent/internal/filewatcher"
)

const (
	copyFileLimit = 32 << 20
	copyScanLimit = 128 << 20
)

// Only indexes into this one bounded selection leave the local comparison.
// No contents, fingerprints or names are sent to a model or stored on disk.
type downloadCopies struct {
	Groups  [][]int `json:"groups"`
	Skipped []int   `json:"skipped"`
}

func (h *HTTPHandler) copyCandidate(ref DirectoryReference, root *os.Root, id string, src linkedMoveBodyItem) (linkedMovePlanItem, bool) {
	file, ok := h.checkedInboxFile(ref, root, id, src)
	return file, ok && file.version.Bytes > 0 && file.version.Bytes <= copyFileLimit &&
		!filewatcher.IsPartialDownload(src.Path) && plainDownload(root, src.Path, file.version)
}

func (h *HTTPHandler) findDownloadCopies(ctx context.Context, ref DirectoryReference, root *os.Root, id string, sources []linkedMoveBodyItem) (downloadCopies, error) {
	out := downloadCopies{Groups: [][]int{}, Skipped: []int{}}
	bySize := map[int64][]int{}
	files := make([]linkedMovePlanItem, len(sources))
	var sizes []int64
	for i, src := range sources {
		f, ok := h.copyCandidate(ref, root, id, src)
		if !ok {
			out.Skipped = append(out.Skipped, i)
			continue
		}
		n := f.version.Bytes
		if len(bySize[n]) == 0 {
			sizes = append(sizes, n)
		}
		bySize[n] = append(bySize[n], i)
		files[i] = f
	}
	// Never read unique sizes. Hold just one representative of each
	// different content in the current size bucket. Cap total reads too.
	var remaining int64 = copyScanLimit
	for _, n := range sizes {
		indexes := bySize[n]
		if len(indexes) < 2 {
			continue
		}
		var representatives [][]byte
		var sets [][]int
		for _, i := range indexes {
			if ctx.Err() != nil {
				return downloadCopies{}, errSuggestionStale
			}
			if remaining < n {
				out.Skipped = append(out.Skipped, i)
				continue
			}
			remaining -= n
			f, err := ReadVersionedFile(ref.Path, sources[i].Path, copyFileLimit, id, files[i].version)
			if err != nil {
				out.Skipped = append(out.Skipped, i)
				continue
			}
			j := 0
			for j < len(representatives) && !bytes.Equal(representatives[j], f.Data) {
				j++
			}
			if j == len(representatives) {
				representatives = append(representatives, f.Data)
				sets = append(sets, nil)
			}
			sets[j] = append(sets[j], i)
		}
		for _, set := range sets {
			if len(set) < 2 {
				continue
			}
			for _, i := range set {
				if _, ok := h.checkedInboxFile(ref, root, id, sources[i]); !ok {
					return downloadCopies{}, errSuggestionStale
				}
			}
			out.Groups = append(out.Groups, set)
		}
	}
	return out, nil
}

// A retention choice isn't a "Keep here" operation: it does not mark a
// file reviewed, or train a filing rule. Never allow a keeper to be another
// target in this batch, even via a different spelling on the same volume.
func (h *HTTPHandler) validateCopyBatch(ref DirectoryReference, root *os.Root, id string, items []inboxChoice) error {
	if items[0].CopyOf == nil {
		for _, item := range items {
			if item.CopyOf != nil {
				return errSuggestionStale
			}
		}
		return nil
	}
	targets := map[string]bool{}
	var total int64
	for _, item := range items {
		if item.CopyOf == nil || item.Decision != "trash" {
			return errSuggestionStale
		}
		file, ok := h.copyCandidate(ref, root, id, item.linkedMoveBodyItem)
		if !ok || targets[file.downloadID] {
			return errSuggestionStale
		}
		total += file.version.Bytes
		if total > copyScanLimit {
			return errSuggestionStale
		}
		targets[file.downloadID] = true
	}
	for _, item := range items {
		keeper := *item.CopyOf
		if parent, err := selectionParent([]linkedMoveBodyItem{keeper}); err != nil || parent != "" {
			return errSuggestionStale
		}
		file, ok := h.copyCandidate(ref, root, id, keeper)
		if !ok || targets[file.downloadID] {
			return errSuggestionStale
		}
	}
	return nil
}

func (h *HTTPHandler) stillCopies(ref DirectoryReference, root *os.Root, id string, a, b linkedMoveBodyItem) bool {
	answer, err := h.compareDownloads(ref, root, id, []linkedMoveBodyItem{a, b})
	return err == nil && answer["comparison"] == "identical"
}

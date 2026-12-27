package projectlibrary

import (
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// LibraryHighlights is an owner-only summary of saved listings. No file or
// model is opened for it. Names are hints, never project identity or progress.
type LibraryHighlights struct {
	Untagged  int               `json:"untagged"`
	Suggested int               `json:"suggested"`
	Recent    int               `json:"recent"`
	Similar   int               `json:"similar"`
	Pairs     [][]HighlightSong `json:"pairs,omitempty"`
	Stages    []HighlightSong   `json:"stages,omitempty"`
}

// TagReviewCounts is the size of the Songs list and its suggested subset.
// The existing Untagged count includes passed songs and unsaved suggestions.
type TagReviewCounts struct {
	All       int `json:"all"`
	Suggested int `json:"suggested"`
}

type HighlightSong struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Folder string `json:"folder,omitempty"`
	Stage  string `json:"stage,omitempty"`
}

// Only explicit suffixes, never a bare number (Track 1 and Track 2).
var versionEnding = regexp.MustCompile(`(?i)[ _.-]+(?:v(?:ersion)?[ ._-]*[0-9]+|copy(?:[ _-]*[0-9]+)?|\([0-9]+\))$`)

func titleKey(name string) string {
	return strings.ToLower(strings.TrimSpace(versionEnding.ReplaceAllString(strings.TrimSpace(name), "")))
}

// Index the vocabulary once for the whole listing.
type listingLabels struct {
	views  projectionMaps
	index  readingIndex
	words  []TagUse
	starts map[string][]int
}

func newListingLabels(doc Document, state *workspace.AssistantProgramState, known []TagUse) *listingLabels {
	l := &listingLabels{newProjectionMaps(doc, state), doc.readingIndex(), known, map[string][]int{}}
	for i, tag := range known {
		if words := nameWords(tag.Value); len(words) > 0 {
			l.starts[words[0]] = append(l.starts[words[0]], i)
		}
	}
	return l
}

func (l *listingLabels) match(name, folder string) []string {
	var ids []int
	seen := map[string]bool{}
	for _, word := range append(nameWords(name), nameWords(folder)...) {
		if !seen[word] {
			ids = append(ids, l.starts[word]...)
			seen[word] = true
		}
	}
	if len(ids) == 0 {
		return nil
	}
	slices.Sort(ids)
	uses := make([]TagUse, 0, len(ids))
	for _, i := range ids {
		uses = append(uses, l.words[i])
	}
	return tagsFromName(name, folder, uses)
}

func (l *listingLabels) has(entry Entry) bool {
	for _, o := range entry.Observations {
		root, ok := l.views.roots[o.RootID]
		if ok && root.RevokedAt == nil && !l.views.inactive[o.RootID] &&
			(o.Availability == "available" || o.Availability == "ambiguous") {
			return true
		}
	}
	return false
}

// Match the same group as the tagging round. Include the linked folder's
// display name for songs directly inside it, never its absolute path.
func (l *listingLabels) folder(entry Entry) string {
	views, index := l.views, l.index
	source := uniqueFolderSource(entry, views.roots, views.inactive, "")
	if source == nil {
		return ""
	}
	if group := sourceSection(source, views.roots, index); group != nil {
		return group.Label
	}
	return folderRootLabel(views.roots[source.RootID])
}

// Build the hints in the overview's existing pass. In particular, a verified
// workspace may supply a different title from the project folder.
type highlightBuilder struct {
	labels *listingLabels
	field  string
	stages []projecttemplates.HomeStageLabel
	now    time.Time
	byName map[string][]HighlightSong
	result LibraryHighlights
}

func newHighlightBuilder(doc Document, state *workspace.AssistantProgramState, tags WordsField, stages []projecttemplates.HomeStageLabel, now time.Time) *highlightBuilder {
	uses := doc.TagUses(tags.ID)
	known := listCandidates(uses, drawListFor(tags.ID, tags.TagKinds, doc.TagList, uses))
	return &highlightBuilder{labels: newListingLabels(doc, state, known), field: tags.ID, stages: stages, now: now, byName: map[string][]HighlightSong{}}
}

func (b *highlightBuilder) add(entry Entry, row SearchRow) {
	labels, now, result := b.labels, b.now, &b.result
	if !labels.has(entry) {
		return
	}
	folder := labels.folder(entry)
	if row.LastSavedAt != nil && !row.LastSavedAt.After(now) && !row.LastSavedAt.Before(now.AddDate(0, 0, -7)) {
		result.Recent++
	}
	if len(storedTagValues(entry, b.field)) == 0 {
		result.Untagged++
		if entry.TagsPassedAt == nil && len(labels.match(row.Name, folder)) > 0 {
			result.Suggested++
		}
	}
	song := HighlightSong{ID: entry.ID, Name: row.Name, Folder: folder}
	if key := titleKey(row.Name); key != "" {
		b.byName[key] = append(b.byName[key], song)
	}
	if row.Stage == "unknown" && len(result.Stages) < 5 {
		for _, stage := range b.stages {
			if !holdsWords(nameWords(row.Name), nameWords(stage.Label)) && !strings.EqualFold(folder, stage.Label) {
				continue
			}
			if song.Stage != "" {
				song.Stage = "" // conflicting evidence
				break
			}
			song.Stage = stage.Label
		}
		if song.Stage != "" {
			result.Stages = append(result.Stages, song)
		}
	}
}

func (b *highlightBuilder) finish() *LibraryHighlights {
	result := &b.result
	order := make([]string, 0, len(b.byName))
	for key := range b.byName {
		order = append(order, key)
	}
	slices.Sort(order)
	for _, key := range order {
		if group := b.byName[key]; len(group) > 1 {
			result.Similar++
			if len(result.Pairs) < 5 {
				result.Pairs = append(result.Pairs, group[:min(len(group), 5)])
			}
		}
	}
	return result
}

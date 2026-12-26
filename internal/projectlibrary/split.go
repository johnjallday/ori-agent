package projectlibrary

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// A Base that already lists a folder of side-by-side project folders as one
// row moves to its songs only through the owner's review (side-by-side-songs
// requirements 16 to 25). The scan's review lists, read-only, what the scan
// would split and binds it; the scan applies exactly that, and only when the
// owner confirmed it. Every other scan behaves as before.

// ErrSplitChanged refuses a confirmed split whose folder or row changed since
// its review: nothing is applied and the review is drawn again (23).
var ErrSplitChanged = errors.New("project library folder changed since its review; review again")

// maxSplitChecks bounds the folders one review lists to find splits. A row
// left unchecked stays one row and is found by a later review.
const maxSplitChecks = 512

// ScanSplit is one row the scan would list as its songs, as the owner reviews
// it: "<row>: 1 song becomes N songs.", the songs, and what happens to what is
// written on the row. Continues names the project folder's song that keeps
// the row (a row that held one project folder, 20); otherwise the row is
// replaced, its tags go to every song (19) and Dropped names the rest (21).
type ScanSplit struct {
	EntryID   string      `json:"entry_id"`
	Name      string      `json:"name"`
	Line      string      `json:"line"`
	Songs     []string    `json:"songs"`
	Continues string      `json:"continues,omitempty"`
	Tags      []string    `json:"tags,omitempty"`
	Dropped   []SplitDrop `json:"dropped,omitempty"`
}

// SplitDrop is one thing written on a row that a split drops, named for the
// owner. Field is stable ("extra:<id>" for a field the package declares, whose
// Label the caller replaces with the declared label).
type SplitDrop struct {
	Field string `json:"field"`
	Label string `json:"label"`
}

// splitPlanItem is what a review binds for one row: the row as it was shown
// (ID and both revisions), its folder, and the project folders it becomes.
type splitPlanItem struct {
	EntryID        string         `json:"entry_id"`
	EntryRevision  int64          `json:"entry_revision"`
	FieldsRevision int64          `json:"fields_revision"`
	RelativeFolder string         `json:"relative_folder"`
	FolderIdentity string         `json:"folder_identity"`
	Projects       []splitProject `json:"projects"`
	Continues      string         `json:"continues,omitempty"`
}

// splitProject is one project folder of a split by name, format and identity.
// Its save time is left out: saving a project is no change to the folder.
type splitProject struct {
	Name     string `json:"name"`
	Format   string `json:"format"`
	Identity string `json:"identity"`
}

// splitPlan lists, without writing anything, the rows a scan of this coverage
// would list as their songs: rows with no workspace (6.1 keeps one on the map)
// whose last listing named a project folder and whose folder now holds two or
// more project folders of one app and nothing of another (9).
func (r *Roots) splitPlan(ctx context.Context, scope Scope, doc Document, root Root, covers func(string) bool) []splitPlanItem {
	var plan []splitPlanItem
	checked := 0
	for _, entry := range doc.Entries {
		if entry.Link != nil {
			continue
		}
		observed := observationFor(entry, root.ID)
		if observed == nil || observed.Project != nil ||
			(observed.Availability != "available" && observed.Availability != "ambiguous") ||
			!covers(observed.RelativeFolder) || !slices.ContainsFunc(observed.Alternates, folderdigest.IsProjectBundle) {
			continue
		}
		if checked >= maxSplitChecks {
			break
		}
		// A plan its time ran out on is no plan: the review shows no split
		// rather than one its commit could not list the same way.
		if ctx.Err() != nil {
			return nil
		}
		checked++
		rows, partial, err := r.readDirectoryWithIdentity(ctx, scope, root.ID, observed.RelativeFolder, observed.FileIdentity, scanEntryLimit)
		if err != nil || partial {
			continue
		}
		live, ok := recognizedProject(observed.RelativeFolder, observed.FileIdentity, rows)
		if !ok {
			continue
		}
		projects := live.sideBySideProjects()
		if len(projects) < 2 {
			continue
		}
		item := splitPlanItem{EntryID: entry.ID, EntryRevision: entry.Revision, FieldsRevision: entry.Fields.Revision,
			RelativeFolder: observed.RelativeFolder, FolderIdentity: observed.FileIdentity, Projects: splitProjects(projects)}
		// A row that held one project folder, still there, continues as its song.
		if len(observed.Alternates) == 1 && slices.ContainsFunc(item.Projects, func(p splitProject) bool { return p.Name == observed.Alternates[0] }) {
			item.Continues = observed.Alternates[0]
		}
		plan = append(plan, item)
	}
	if ctx.Err() != nil {
		return nil
	}
	sort.Slice(plan, func(i, j int) bool { return plan[i].EntryID < plan[j].EntryID })
	return plan
}

func splitProjects(projects []CandidateProject) []splitProject {
	out := make([]splitProject, 0, len(projects))
	for _, project := range projects {
		out = append(out, splitProject{Name: project.Name, Format: project.Format, Identity: project.Identity})
	}
	return out
}

// splitDigest binds a plan to its review; "" for no plan.
func splitDigest(plan []splitPlanItem) string {
	if len(plan) == 0 {
		return ""
	}
	encoded, err := json.Marshal(plan)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

// splitReviews are the plan as the owner reads it.
func splitReviews(doc Document, root Root, plan []splitPlanItem, tagsField string) []ScanSplit {
	reviews := make([]ScanSplit, 0, len(plan))
	for _, item := range plan {
		entry := catalogEntry(doc, item.EntryID)
		if entry == nil {
			continue
		}
		name := entry.Fields.DisplayName
		if name == "" {
			if observed := observationFor(*entry, root.ID); observed != nil {
				name = observed.songName(root.Path)
			}
		}
		review := ScanSplit{EntryID: entry.ID, Name: name,
			Line: fmt.Sprintf("%s: 1 song becomes %d songs.", name, len(item.Projects))}
		for _, project := range item.Projects {
			review.Songs = append(review.Songs, projectSongName(project.Name))
		}
		review.Tags = storedTagValues(*entry, tagsField)
		if item.Continues != "" {
			review.Continues = projectSongName(item.Continues)
		} else {
			review.Dropped = droppedOnSplit(doc, *entry, tagsField)
		}
		reviews = append(reviews, review)
	}
	return reviews
}

func projectSongName(name string) string {
	return name[:len(name)-len(filepath.Ext(name))]
}

// droppedOnSplit names everything written on a row that a split drops: every
// field but its tags, its pass in the tagging round, and every record that
// refers to it (requirement 21). The same records go as when a song is
// forgotten (removeEntryRecords).
func droppedOnSplit(doc Document, entry Entry, tagsField string) []SplitDrop {
	var dropped []SplitDrop
	add := func(field, label string) { dropped = append(dropped, SplitDrop{Field: field, Label: label}) }
	fields := entry.Fields
	if fields.DisplayName != "" {
		add("display_name", "the name you typed")
	}
	ids := make([]string, 0, len(fields.Extra))
	for id, lines := range fields.Extra {
		if id != tagsField && len(lines) > 0 {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	for _, id := range ids {
		add("extra:"+id, id)
	}
	for _, field := range []struct {
		set         bool
		field, word string
	}{
		{fields.Purpose != "", "purpose", "purpose"},
		{fields.Stage != "", "stage", "stage"},
		{fields.Status != "", "status", "status"},
		{fields.Priority != nil, "priority", "priority"},
		{fields.NextAction != "", "next_action", "next action"},
		{fields.SessionDate != "", "session_date", "session date"},
		{fields.ReleaseDate != "", "release_date", "release date"},
		{fields.ArchiveReviewState != "", "archive_review_state", "archive review"},
		{len(fields.Milestones) > 0, "milestones", "milestones"},
		{len(fields.Blockers) > 0, "blockers", "blockers"},
		{len(fields.Deliverables) > 0, "deliverables", "deliverables"},
		{entry.TagsPassedAt != nil, "pass", "its pass in the tagging round"},
		{entry.StarredAt != nil, "star", "its star"},
	} {
		if field.set {
			add(field.field, field.word)
		}
	}
	sessions, suggestions, collections := 0, 0, 0
	for _, session := range doc.Sessions {
		if session.EntryID == entry.ID {
			sessions++
		}
	}
	for _, proposal := range doc.Proposals {
		if proposal.EntryID == entry.ID {
			suggestions++
		}
	}
	for _, collection := range doc.Collections {
		if slices.Contains(collection.EntryIDs, entry.ID) {
			collections++
		}
	}
	if sessions > 0 {
		add("sessions", plural(sessions, "session note", "session notes"))
	}
	if suggestions > 0 {
		add("suggestions", plural(suggestions, "waiting suggestion", "waiting suggestions"))
	}
	if collections > 0 {
		add("collections", "its place in "+plural(collections, "collection", "collections"))
	}
	if slices.ContainsFunc(doc.NoteSongs, func(r NoteSong) bool { return r.EntryID == entry.ID }) {
		// The notes stay and keep the song's name; they lead to no song.
		add("note_songs", "its link to your ideas and references")
	}
	if doc.Queue != nil && doc.Queue.Status == "active" && slices.Contains(doc.Queue.IDs[doc.Queue.Index:], entry.ID) {
		add("queue", "its place in the setup queue")
	}
	if len(doc.Arrangements) > 0 {
		add("arrangements", "saved arrangements, which need a new request")
	}
	return dropped
}

func plural(count int, one, many string) string {
	if count == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", count, many)
}

// splitConsent is a confirmed review's plan, applied by the scan it reviewed.
type splitConsent struct {
	items     []splitPlanItem
	tagsField string
	at        time.Time
}

// applySplits turns each confirmed row whose folder this complete listing saw
// into its songs' starting point, before the listing is reconciled: a row
// that held one project folder becomes that project folder's song, keeping
// everything (20); any other row is removed with every record that refers to
// it (21). It returns, per split folder, the tags every new song of that
// folder takes (19). A row or folder that is not what the review showed
// refuses the whole scan (23); a folder this listing did not see is left as
// it is.
func applySplits(doc *Document, root Root, folders []Candidate, consent *splitConsent) (map[string][]string, error) {
	tags := map[string][]string{}
	for _, item := range consent.items {
		var folder *Candidate
		for i := range folders {
			if folders[i].RelativeFolder == item.RelativeFolder && folders[i].FileIdentity == item.FolderIdentity {
				folder = &folders[i]
				break
			}
		}
		if folder == nil {
			continue
		}
		entry := catalogEntry(*doc, item.EntryID)
		if entry == nil || entry.Link != nil || entry.Revision != item.EntryRevision || entry.Fields.Revision != item.FieldsRevision {
			return nil, ErrSplitChanged
		}
		observed := observationFor(*entry, root.ID)
		if observed == nil || observed.Project != nil || observed.RelativeFolder != item.RelativeFolder ||
			observed.FileIdentity != item.FolderIdentity || !slices.Equal(splitProjects(folder.sideBySideProjects()), item.Projects) {
			return nil, ErrSplitChanged
		}
		key := item.RelativeFolder + "\x00" + item.FolderIdentity
		tags[key] = storedTagValues(*entry, consent.tagsField)
		if item.Continues == "" {
			removeEntryRecords(doc, entry.ID, consent.at)
			continue
		}
		for _, project := range item.Projects {
			if project.Name == item.Continues {
				// The row was always about this project folder: it continues as
				// its song, with its ID, fields, pass and history.
				observed.Project = &ObservedProject{Name: project.Name, Identity: project.Identity}
				observed.Alternates = []string{project.Name}
				observed.Facts, observed.OtherFacts, observed.MixedFormats = nil, nil, false
				entry.Revision++
			}
		}
	}
	return tags, nil
}

// carrySplitTags gives every song a split created the tags its row had, word
// for word, as the owner's own (19).
func carrySplitTags(doc *Document, created []int, tags map[string][]string, consent *splitConsent) {
	if consent == nil || consent.tagsField == "" {
		return
	}
	for _, index := range created {
		entry := &doc.Entries[index]
		if len(entry.Observations) != 1 || entry.Observations[0].Project == nil {
			continue
		}
		observed := entry.Observations[0]
		words := tags[observed.RelativeFolder+"\x00"+observed.FileIdentity]
		if len(words) == 0 {
			continue
		}
		entry.Fields.Extra = map[string][]string{consent.tagsField: append([]string(nil), words...)}
		entry.Fields.Revision++
		entry.Fields.Source, entry.Fields.UpdatedAt = "reviewed_user", consent.at
	}
}

// cloneSplitRecords gives a document copy its own records that a split may
// change in place (the queue, collections and arrangements), so a split that
// is refused leaves the stored document untouched. The document is JSON at
// rest, so a JSON copy is exact.
func cloneSplitRecords(doc *Document) error {
	parts := struct {
		Queue        *ActivationQueue         `json:"queue,omitempty"`
		QueueHistory []ActivationQueueOutcome `json:"queue_history,omitempty"`
		Collections  []LogicalCollection      `json:"collections,omitempty"`
		Arrangements []Arrangement            `json:"arrangements,omitempty"`
	}{doc.Queue, doc.QueueHistory, doc.Collections, doc.Arrangements}
	encoded, err := json.Marshal(parts)
	if err != nil {
		return ErrCorrupt
	}
	parts.Queue, parts.QueueHistory, parts.Collections, parts.Arrangements = nil, nil, nil, nil
	if err := json.Unmarshal(encoded, &parts); err != nil {
		return ErrCorrupt
	}
	doc.Queue, doc.QueueHistory, doc.Collections, doc.Arrangements = parts.Queue, parts.QueueHistory, parts.Collections, parts.Arrangements
	doc.Sessions, doc.Proposals = slices.Clone(doc.Sessions), slices.Clone(doc.Proposals)
	return nil
}

// removeEntryRecords removes a song and every record that refers to it: the
// same records Forget removes (its sessions, its suggestions, its place in a
// queue and in collections, and the arrangements made from the catalog, which
// are marked out of date). It writes new slices, never into ones another
// document copy may share.
func removeEntryRecords(doc *Document, entryID string, at time.Time) {
	doc.Entries = slices.DeleteFunc(slices.Clone(doc.Entries), func(entry Entry) bool { return entry.ID == entryID })
	if doc.Queue != nil && doc.Queue.Status != "active" {
		if slices.Contains(doc.Queue.IDs, entryID) {
			archiveTerminalQueue(doc)
		}
	} else {
		redactHandledQueueEntry(doc, entryID, at)
	}
	doc.Sessions = slices.DeleteFunc(slices.Clone(doc.Sessions), func(session StudioSession) bool { return session.EntryID == entryID })
	doc.Proposals = slices.DeleteFunc(slices.Clone(doc.Proposals), func(proposal ManagerProposal) bool { return proposal.EntryID == entryID })
	forgetArrangements(doc, entryID, at)
}

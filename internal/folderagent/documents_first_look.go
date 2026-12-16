package folderagent

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// DocumentsLook lives beside the assigned ticket, not in the Library index.
// Binding is the original reviewed seat, reference, binding and root fingerprint.
// The root and folder witnesses stay in the map, never in the HTTP response.
type DocumentsLook struct {
	Cursor      workspace.DirectoryCursor          `json:"cursor,omitempty"`
	Gaps        bool                               `json:"gaps,omitempty"`
	Interrupted bool                               `json:"interrupted,omitempty"`
	Fresh       []string                           `json:"fresh,omitempty"`
	Advice      *DocumentsAdvice                   `json:"advice,omitempty"`
	Versions    map[string]workspace.SourceVersion `json:"versions,omitempty"`
	Favorites   []string                           `json:"favorites,omitempty"`
	Decisions   []FolderDecision                   `json:"decisions,omitempty"` // legacy single family
	Reviews     map[string][]FolderDecision        `json:"reviews,omitempty"`
	Binding     string                             `json:"binding"`
	Partial     bool                               `json:"partial,omitempty"`
	Files       []ObservedName                     `json:"files,omitempty"`
	Listed      map[string]DocumentsListing        `json:"listed,omitempty"`
}

type ObservedName struct {
	Folder   bool      `json:"folder,omitempty"`
	Name     string    `json:"name"`
	Modified time.Time `json:"modified"`
}

type DocumentsListing struct {
	Names   []ObservedName `json:"names"`
	Partial bool           `json:"partial,omitempty"`
}

type FolderSuggestion struct {
	Group   *FolderDecision  `json:"group,omitempty"`
	History []FolderDecision `json:"history,omitempty"`
	ID      string           `json:"id,omitempty"`
	Local   bool             `json:"local,omitempty"`
	Name    string           `json:"name"`
	Folders []string         `json:"folders"`
	Reason  string           `json:"reason"`
}

type DocumentsSummary struct {
	More            bool                        `json:"more,omitempty"`
	Interrupted     bool                        `json:"interrupted,omitempty"`
	LimitReached    bool                        `json:"limit_reached,omitempty"`
	ReviewCount     int                         `json:"review_count,omitempty"`
	Reused          []string                    `json:"reused,omitempty"`
	NamesListed     int                         `json:"names_listed"`
	NamesChecked    int                         `json:"names_checked"`
	FoldersReviewed int                         `json:"folders_reviewed"`
	Pending         int                         `json:"pending"`
	Ungrouped       []string                    `json:"ungrouped"`
	Suggestions     []FolderSuggestion          `json:"suggestions,omitempty"`
	Suggestion      *FolderSuggestion           `json:"suggestion,omitempty"`
	Favorites       []string                    `json:"favorites,omitempty"`
	ObservedAt      time.Time                   `json:"observed_at"`
	Observation     string                      `json:"observation"`
	Basis           string                      `json:"basis,omitempty"`
	CanAsk          bool                        `json:"can_ask,omitempty"`
	Question        string                      `json:"question,omitempty"`
	Next            []string                    `json:"next,omitempty"`
	GroupName       string                      `json:"group_name,omitempty"`
	Folders         []string                    `json:"folders"`
	Files           []ObservedName              `json:"files"`
	Listed          map[string]DocumentsListing `json:"listed,omitempty"`
	Partial         bool                        `json:"partial,omitempty"`
	Prefix          string                      `json:"prefix,omitempty"`
	Members         []string                    `json:"members,omitempty"`
	Revision        string                      `json:"revision"`
	Group           *FolderDecision             `json:"group,omitempty"`
	History         []FolderDecision            `json:"history,omitempty"`
	Unavailable     []string                    `json:"unavailable,omitempty"`
}

type DocumentsChoice struct {
	SuggestionID string   `json:"suggestion_id,omitempty"`
	Revision     string   `json:"revision"`
	Action       string   `json:"action"`
	Name         string   `json:"name,omitempty"`
	Folders      []string `json:"folders,omitempty"`
}

func (s *Service) currentDocumentsLook(r *Record) (EverydayLook, bool) {
	if r.DocumentsLook == nil || r.AssignedLink != CreatedAnchorLink || r.Linked() || s.deps.EverydayListing == nil {
		return EverydayLook{}, false
	}
	a, ok := s.deps.EverydayListing(r.OwnerUserID, r.WorkspaceID)
	return a, ok && a.Owner == r.OwnerUserID && a.WorkspaceID == r.WorkspaceID && a.Agent == r.AgentName && a.Identity == r.LinkWitness &&
		a.Review() == r.DocumentsLook.Binding && s.KnownRootPolicy(a.Root) == folderlook.RootDocuments && s.currentStationRoot(a.Root, a.Identity)
}

func keepObserved(e workspace.DirectoryEntry) bool {
	return (e.Kind == "file" || e.Kind == "folder") && e.Version.Identity != "" && !e.Version.Placeholder && stationFileName(e.Name) &&
		(e.Kind != "folder" || !folderdigest.IsSkippedFolder(e.Name))
}

// A normal folder walk and the model's look tool both descend into branches.
// The initial ticket lists one bounded page. Expansion is a separate choice.
func (s *Service) listEverydayRoot(r *Record, root string) (*foldermap.Map, error) {
	d := r.DocumentsLook
	var page workspace.DirectoryListing
	var err error
	if d != nil {
		page, d.Cursor, err = workspace.ListWitnessedRootPage(root, r.LinkWitness, workspace.DirectoryCursor{})
	} else {
		page, err = workspace.ListWitnessedPage(root, "", r.LinkWitness, r.LinkWitness)
	}
	if err != nil {
		return nil, err
	}
	partial := page.Incomplete
	var files []workspace.DirectoryEntry
	if d != nil {
		d.Versions = make(map[string]workspace.SourceVersion)
	}
	m := &foldermap.Map{Version: foldermap.MapVersion, Walks: 1, Updated: s.deps.Now().UTC(), Entries: len(page.Entries), Folders: []foldermap.Folder{{State: foldermap.StateWalked, BranchWitness: r.LinkWitness}}}
	for _, e := range page.Entries {
		if !keepObserved(e) {
			partial = true
			continue
		}
		if e.Kind == "folder" {
			m.Folders = append(m.Folders, foldermap.Folder{Path: e.Name, State: foldermap.StateUnopened, BranchWitness: e.Version.Identity})
			m.Folders[0].Subfolders++
		} else {
			m.Folders[0].Files++
			if d != nil {
				d.Files = append(d.Files, ObservedName{Name: e.Name, Modified: e.ModTime.UTC()})
				d.Versions[e.Name] = e.Version
			} else {
				files = append(files, e)
			}
		}
	}
	if d != nil {
		d.Gaps = partial
		d.Partial = partial || page.Truncated
	} else if r.DesktopLook != nil {
		r.DesktopLook.Observation = workspace.SuggestDesktop(files, m.Updated).Observation
		if partial || page.Truncated {
			r.DesktopLook.Observation += " I could only check part of Desktop."
		}
	}
	m.Folders[0].Empty = !partial && !page.Truncated && len(page.Entries) == 0
	if page.Truncated {
		m.Stopped = foldermap.StopEntries
	}
	return m, m.Validate()
}

func (r *Record) documentsFolders() []string {
	var folders []string
	for _, f := range r.Map.Folders {
		if f.Depth() == 1 && f.BranchWitness != "" {
			folders = append(folders, f.Path)
		}
	}
	slices.Sort(folders)
	return folders
}

// The repeated-word fallback also preserves the membership of decisions saved
// before model reviews existed. Never silently reinterpret a correction.
func (out *DocumentsSummary) localGroup() {
	families := make(map[string]*FolderSuggestion)
	for _, name := range out.Folders {
		words := strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
		if len(words) == 0 {
			continue
		}
		word := words[0]
		key := strings.ToLower(word)
		if len([]rune(word)) < 3 || !strings.ContainsFunc(word, unicode.IsLetter) || slices.Contains([]string{"new", "untitled", "copy", "folder", "the"}, key) {
			continue
		}
		if families[key] == nil {
			families[key] = &FolderSuggestion{Local: true}
		}
		family := families[key]
		family.Name = word
		family.Folders = append(family.Folders, name)
	}
	for _, family := range families {
		if len(family.Folders) < 3 {
			continue
		}
		family.Reason = fmt.Sprintf("%d folders start with “%s”. A single shortcut could make them easier to find together.", len(family.Folders), family.Name)
		out.Suggestions = append(out.Suggestions, *family)
	}
	// Preserve the old winner: the first family to reach the largest size.
	slices.SortFunc(out.Suggestions, func(a, b FolderSuggestion) int {
		if len(a.Folders) != len(b.Folders) {
			return len(b.Folders) - len(a.Folders)
		}
		return strings.Compare(a.Folders[len(a.Folders)-1], b.Folders[len(b.Folders)-1])
	})
	if len(out.Suggestions) > 0 {
		first := out.Suggestions[0]
		out.Prefix, out.Members, out.Observation = first.Name, first.Folders, first.Reason
	}
}

func (r *Record) documentsSummary() DocumentsSummary {
	d := r.DocumentsLook
	out := DocumentsSummary{Folders: r.documentsFolders(), Files: d.Files, Partial: d.Partial, Listed: d.Listed, Favorites: d.Favorites, ObservedAt: r.Map.Updated,
		Revision: scopeHash([]any{d.Binding, r.TicketID, r.Revision, r.Map, d})}
	if d.Advice == nil || d.Advice.Observation == "" && len(d.Advice.Groups) == 0 {
		out.localGroup()
	}
	out.applyAdvice(d)
	// Membership, not a model's order, title or explanation, identifies the
	// suggestion. Never return the underlying folder witnesses to the client.
	witness := make(map[string]string, len(out.Folders))
	for _, folder := range r.Map.Folders {
		witness[folder.Path] = folder.BranchWitness
	}
	for i := range out.Suggestions {
		g := &out.Suggestions[i]
		originals := make(map[string]string, len(g.Folders))
		for _, name := range g.Folders {
			originals[name] = witness[name]
		}
		g.ID = scopeHash([]any{"documents-suggestion-v1", d.Binding, r.TicketID, originals})
		g.History = d.Reviews[g.ID]
		if i == 0 && len(d.Decisions) > 0 {
			g.History = d.Decisions
		}
		g.Group = lastDecision(g.History)
	}
	out.NamesListed = len(out.Folders) + len(out.Files)
	checked := r.checkedNames()
	out.NamesChecked = len(checked)
	out.LimitReached = r.Map.Stopped == foldermap.StopEntries && (d.Cursor.Offset >= workspace.DirectoryContinuationLimit || out.NamesListed+1 >= foldermap.MaxFolders)
	out.More = r.Map.Stopped == foldermap.StopEntries && !out.LimitReached
	out.Interrupted = out.More && (d.Interrupted || d.Cursor.Offset == 0)
	if len(checked) < out.NamesListed {
		batch, reused := r.reviewBatch(checked)
		out.ReviewCount = len(batch.Folders) + len(batch.Files)
		out.Reused = reused
		out.CanAsk = out.ReviewCount > len(reused)
	}
	active := out.progress()
	if len(out.Suggestions) > 0 {
		out.selectSuggestion(&out.Suggestions[active])
	} else if len(out.Folders)+len(out.Files) == 0 {
		out.Observation = "I couldn’t see any eligible names at the top of Documents."
	}
	return out
}

// User coverage and Library membership are different sets. In particular a
// skipped or excluded original is reviewed but needs no link. Rebuild both
// from the current decisions so overlap and undo need no counter repairs.
func (out *DocumentsSummary) progress() int {
	reviewed, linked := map[string]bool{}, map[string]bool{}
	active := 0
	for i, g := range out.Suggestions {
		if g.Group == nil {
			if out.Pending == 0 {
				active = i
			}
			out.Pending++
			continue
		}
		for _, name := range g.Folders {
			reviewed[name] = true
		}
		for _, name := range g.Group.Folders {
			reviewed[name] = true
			if g.Group.CollectionID != "" {
				linked[name] = true
			}
		}
	}
	out.FoldersReviewed = len(reviewed)
	for _, name := range out.Folders {
		if !linked[name] {
			out.Ungrouped = append(out.Ungrouped, name)
		}
	}
	return active
}

// Keep the single-editor projection for existing First look clients. Only
// accept an unaddressed mutation when the report has exactly one suggestion.
func (out *DocumentsSummary) target(id string) bool {
	for i := range out.Suggestions {
		g := &out.Suggestions[i]
		if g.ID == id || id == "" && len(out.Suggestions) == 1 {
			out.selectSuggestion(g)
			return true
		}
	}
	return false
}

func (out *DocumentsSummary) selectSuggestion(g *FolderSuggestion) {
	out.Suggestion, out.Group, out.History = g, g.Group, g.History
	out.GroupName, out.Members = g.Name, g.Folders
	if g.Local && len(out.Suggestions) == 1 && !strings.HasPrefix(out.Basis, "Local") {
		out.Basis = "Local suggestion · " + out.Basis
	}
	if len(out.Suggestions) > 1 || g.Local {
		out.Observation = g.Reason
		if g.Local {
			out.Prefix = g.Name
		} else {
			out.Prefix = ""
		}
	}
	if out.Group != nil {
		out.Question, out.Next = "", nil
	}
	switch {
	case out.Group != nil && out.Group.Action == "remove_collection":
		out.Observation = "Collection removed from the Library. The original folders are unchanged."
	case out.Group != nil && out.Group.CollectionID != "":
		out.Observation = fmt.Sprintf("You saved “%s” in Documents Library. The original folders are unchanged.", out.Group.Name)
	case out.Group != nil && out.Group.Action == "keep":
		out.Observation = fmt.Sprintf("You kept %d folders together as “%s” in Ori. Their original locations haven’t changed.", len(out.Group.Folders), out.Group.Name)
	case out.Group != nil:
		out.Observation = "I’ve left the folders separate, as you chose."
		out.Members, out.Prefix, out.GroupName = nil, "", ""
	}
}

func (s *Service) documentsSnapshot(owner, id string) (*Record, EverydayLook, error) {
	r, err := s.deps.Store.Read(id)
	if err != nil || owner == "" || r.OwnerUserID != owner || r.WorkspaceID != id || r.Map == nil || r.TicketID == "" || (r.State != StateReported && r.State != StateKept && !completed(r)) {
		return nil, EverydayLook{}, ErrWrongState
	}
	a, ok := s.currentDocumentsLook(r)
	root, found := r.Map.Folder("")
	if !ok || !found || root.BranchWitness != a.Identity {
		return nil, EverydayLook{}, ErrWrongState
	}
	return r, a, nil
}

func (s *Service) DocumentsFirstLook(owner, id string) (DocumentsSummary, error) {
	r, _, err := s.documentsSnapshot(owner, id)
	if err != nil {
		return DocumentsSummary{}, err
	}
	return r.documentsSummary(), nil
}

func (s *Service) ChooseDocuments(ctx context.Context, owner, id string, q DocumentsChoice) (DocumentsSummary, error) {
	var no DocumentsSummary
	if q.Action == "review_names" {
		if q.Name != "" || len(q.Folders) != 0 || !s.reserveDocumentsAdvice(id) {
			return no, ErrWrongState
		}
		defer s.releaseDocumentsAdvice(id)
	}
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil || ctx.Err() != nil {
		return no, ErrWrongState
	}
	view := r.documentsSummary()
	if view.Revision != q.Revision {
		return no, ErrWrongState
	}
	switch q.Action {
	case "review_names", "list_more", "list", "favorite", "unfavorite":
		if q.SuggestionID != "" {
			return no, ErrWrongState
		}
	default:
		if !view.target(q.SuggestionID) {
			return no, ErrWrongState
		}
	}
	var advice *DocumentsAdvice
	if q.Action == "review_names" {
		if !view.CanAsk {
			return no, ErrWrongState
		}
		advice, err = s.reviewDocumentsNames(ctx, r)
		if err != nil {
			return no, err
		}
	}
	if q.Action == "list_more" {
		if !view.More || q.Name != "" || len(q.Folders) > 0 {
			return no, ErrWrongState
		}
		if err := r.nextDocumentsPage(a, view); err != nil {
			return no, err
		}
	}
	var listed map[string]DocumentsListing
	if q.Action == "list" {
		listed, err = listSelected(r, a, view, q)
		if err != nil {
			return no, err
		}
	}
	updated, err := s.deps.Store.Update(id, func(live *Record) error {
		if live.Revision != r.Revision || live.DocumentsLook == nil || live.Map == nil || live.documentsSummary().Revision != q.Revision || ctx.Err() != nil {
			return ErrWrongState
		}
		if current, ok := s.currentDocumentsLook(live); !ok || current != a {
			return ErrWrongState
		}
		if q.Action == "list_more" {
			for _, name := range r.DocumentsLook.Fresh {
				if !r.currentDocumentsFolder(a, name) {
					return ErrWrongState
				}
			}
			live.Map, live.DocumentsLook = r.Map, r.DocumentsLook
			live.Facts = foldermap.FactsFrom(live.Map)
			return nil
		}
		if q.Action == "review_names" {
			live.mergeDocumentsAdvice(view, advice)
			return nil
		}
		if q.Action == "favorite" || q.Action == "unfavorite" {
			return live.DocumentsLook.changeFavorite(q)
		}
		if q.Action != "list" {
			d := live.DocumentsLook
			if d.Reviews == nil {
				d.Reviews = make(map[string][]FolderDecision)
			}
			if len(d.Decisions) > 0 {
				d.Reviews[view.Suggestions[0].ID], d.Decisions = d.Decisions, nil
			}
			key := view.Suggestion.ID
			history := decisionTrail(d.Reviews[key])
			if err := live.decideGroup(a, view, q, s.deps.Now().UTC(), &history); err != nil {
				return err
			}
			d.Reviews[key] = history
			return nil
		}
		if live.DocumentsLook.Listed == nil {
			live.DocumentsLook.Listed = make(map[string]DocumentsListing)
		}
		for name, row := range listed {
			// An earlier selection may have been replaced while a later one was listing.
			if !live.currentDocumentsFolder(a, name) {
				return ErrWrongState
			}
			live.DocumentsLook.Listed[name] = row
		}
		return nil
	})
	if err != nil {
		return no, err
	}
	next := updated.documentsSummary()
	if q.SuggestionID != "" {
		next.target(q.SuggestionID)
	}
	if q.CollectionAction() {
		// Undo may restore broken links, never a right to use their replacements.
		updated.checkCollectionFolders(a, &next)
	}
	return next, nil
}

func (r *Record) currentDocumentsFolder(a EverydayLook, name string) bool {
	folder, ok := r.Map.Folder(name)
	chain, err := workspace.WitnessedFolderChain(a.Root, name, a.Identity)
	return err == nil && ok && len(chain) == 1 && chain[0].Identity == folder.BranchWitness
}

func listSelected(r *Record, a EverydayLook, view DocumentsSummary, q DocumentsChoice) (map[string]DocumentsListing, error) {
	if q.Name != "" || len(q.Folders) == 0 || len(q.Folders) > 3 {
		return nil, ErrWrongState
	}
	listed := make(map[string]DocumentsListing)
	for _, name := range q.Folders {
		_, duplicate := listed[name]
		_, done := view.Listed[name]
		if duplicate || done || !slices.Contains(view.Folders, name) {
			return nil, ErrWrongState
		}
		listed[name] = DocumentsListing{}
	}
	for name := range listed {
		f, _ := r.Map.Folder(name)
		page, err := workspace.ListWitnessedPage(a.Root, name, a.Identity, f.BranchWitness)
		if err != nil {
			return nil, ErrWrongState
		}
		row := DocumentsListing{Partial: page.Incomplete || page.Truncated}
		for _, e := range page.Entries {
			if !keepObserved(e) || len(row.Names) >= 40 {
				row.Partial = true
				continue
			}
			row.Names = append(row.Names, ObservedName{Folder: e.Kind == "folder", Name: e.Name, Modified: e.ModTime.UTC()})
		}
		listed[name] = row
	}
	return listed, nil
}

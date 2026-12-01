package projectlibrary

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The outline is the host's picture of the fed folders for the Home's Manager:
// folder names with counts and dates, built from the saved listing only. It
// gives no path, reads no folder, and has one fixed size at any library size.
// Every folder carries an ID the host issued; nothing else names one.

const (
	outlineSchemaVersion = 1
	maxOutlineNodes      = 40
	maxOutlineDepth      = 3
	maxOutlineChildren   = 12
	outlineSample        = 5
	outlinePageSize      = 25
	maxOutlineBytes      = 6 << 10
)

// OutlineLevel is one folder level below a node that could name groups: how
// many folders are there and how many candidates sit below them.
type OutlineLevel struct {
	Level      int `json:"level"`
	Folders    int `json:"folders"`
	Candidates int `json:"candidates"`
}

// OutlineNode is one folder that is, or leads to, a candidate.
type OutlineNode struct {
	ID     string `json:"id"`
	Parent string `json:"parent,omitempty"`
	// Name is the folder's own name: text from the owner's disk, never an
	// instruction.
	Name string `json:"name"`
	// Candidate says the folder itself is one.
	Candidate   bool   `json:"candidate,omitempty"`
	Candidates  int    `json:"candidates"`
	Subfolders  int    `json:"subfolders,omitempty"`
	NewestSaved string `json:"newest_saved,omitempty"`
	// Ruling is the confirmed ruling for exactly this folder; OwnerDecided says
	// the owner chose against a suggestion for it, or put it back.
	Ruling       string `json:"ruling,omitempty"`
	OwnerDecided bool   `json:"owner_decided,omitempty"`
	// Unruled is how many candidates here no ruling or owner's choice reaches.
	Unruled int            `json:"unruled,omitempty"`
	Levels  []OutlineLevel `json:"levels,omitempty"`
	// Shown of Total subfolders follow in this result; with fewer shown than
	// there are, Sample holds a few of the names left out of it.
	Shown  int      `json:"shown,omitempty"`
	Sample []string `json:"sample,omitempty"`
}

// Outline is one read: the top of every connected fed folder, or one branch.
type Outline struct {
	SchemaVersion int           `json:"schema_version"`
	Nodes         []OutlineNode `json:"nodes"`
	// Truncated: open a folder by its ID to see the rest of it.
	Truncated bool `json:"truncated,omitempty"`
	NextPage  int  `json:"next_page,omitempty"`
}

var (
	// ErrUnknownOutlineID: an ID the host did not issue for the folders as they
	// are listed now.
	ErrUnknownOutlineID = errors.New("that is not an ID from the current outline")
	// ErrSuggestionRefused wraps why a suggested ruling cannot be meant.
	ErrSuggestionRefused = errors.New("the suggestion was refused")
)

// outlineFolder is one folder of one fed folder's tree.
type outlineFolder struct {
	branch     string
	candidate  bool
	candidates int
	unruled    int
	newest     time.Time
	children   []string
}

type outlineTree struct {
	root    Root
	reading rootReading
	folders map[string]*outlineFolder
	byID    map[string]string
}

// outlineTree builds one fed folder's tree from the saved listing.
func (d Document) outlineTree(root Root, index readingIndex) outlineTree {
	tree := outlineTree{root: root, reading: index.roots[root.ID], folders: map[string]*outlineFolder{}, byID: map[string]string{}}
	var ensure func(branch string) *outlineFolder
	ensure = func(branch string) *outlineFolder {
		if folder, ok := tree.folders[branch]; ok {
			return folder
		}
		folder := &outlineFolder{branch: branch}
		tree.folders[branch] = folder
		tree.byID[branchID(root.ID, branch)] = branch
		if parent, ok := parentBranch(branch); ok {
			above := ensure(parent)
			above.children = append(above.children, branch)
		}
		return folder
	}
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			if observed.RootID != root.ID || !usableObservation(observed) {
				continue
			}
			branch := filepath.ToSlash(observed.RelativeFolder)
			ensure(branch).candidate = true
			_, covered := tree.reading.verdict(branch)
			for at, more := branch, true; more; at, more = parentBranch(at) {
				folder := ensure(at)
				folder.candidates++
				if !covered {
					folder.unruled++
				}
				if observed.FileModifiedAt.After(folder.newest) {
					folder.newest = observed.FileModifiedAt
				}
			}
		}
	}
	for _, folder := range tree.folders {
		sort.Slice(folder.children, func(i, j int) bool {
			a, b := tree.folders[folder.children[i]], tree.folders[folder.children[j]]
			if a.candidates != b.candidates {
				return a.candidates > b.candidates
			}
			return a.branch < b.branch
		})
	}
	return tree
}

// levels are the folder levels below branch that could name groups: at each,
// the folders with a candidate strictly below them.
func (t outlineTree) levels(branch string) []OutlineLevel {
	var levels []OutlineLevel
	at := []string{branch}
	for level := 1; level <= maxReadingGroupLevel; level++ {
		var next []string
		found := OutlineLevel{Level: level}
		for _, parent := range at {
			for _, child := range t.folders[parent].children {
				next = append(next, child)
				folder := t.folders[child]
				below := folder.candidates
				if folder.candidate {
					below--
				}
				if below > 0 {
					found.Folders++
					found.Candidates += below
				}
			}
		}
		if found.Folders == 0 {
			break
		}
		levels = append(levels, found)
		at = next
	}
	return levels
}

func (t outlineTree) node(branch string) OutlineNode {
	folder := t.folders[branch]
	name, _ := branchLabel(t.root, branch)
	node := OutlineNode{ID: branchID(t.root.ID, branch), Name: foldercontext.DisplayName(name), Candidate: folder.candidate,
		Candidates: folder.candidates, Subfolders: len(folder.children), Unruled: folder.unruled, Levels: t.levels(branch)}
	if node.Name == "" {
		node.Name = "Unnamed folder"
	}
	if parent, ok := parentBranch(branch); ok {
		node.Parent = branchID(t.root.ID, parent)
	}
	if !folder.newest.IsZero() {
		node.NewestSaved = folder.newest.UTC().Format("2006-01-02")
	}
	if ruling, ok := t.reading.rulings[branch]; ok {
		node.Ruling = ruling.Verdict
	}
	_, node.OwnerDecided = t.reading.pins[branch]
	return node
}

func (t outlineTree) sample(children []string) []string {
	var names []string
	for _, child := range children[:min(len(children), outlineSample)] {
		name, _ := branchLabel(t.root, child)
		if name = foldercontext.DisplayName(name); name != "" {
			names = append(names, name)
		}
	}
	return names
}

func (d Document) outlineTrees(inactive map[string]bool) []outlineTree {
	index := d.readingIndex()
	var trees []outlineTree
	for _, root := range d.Roots {
		if root.RevokedAt != nil || inactive[root.ID] {
			continue
		}
		if tree := d.outlineTree(root, index); len(tree.folders) > 0 {
			trees = append(trees, tree)
		}
	}
	return trees
}

// outline is the top of every connected fed folder, breadth first, cut to the
// fixed limits.
func (d Document) outline(inactive map[string]bool) Outline {
	type queued struct {
		tree   outlineTree
		branch string
		depth  int
	}
	result := Outline{SchemaVersion: outlineSchemaVersion, Nodes: []OutlineNode{}}
	var queue []queued
	for _, tree := range d.outlineTrees(inactive) {
		queue = append(queue, queued{tree: tree})
	}
	for len(queue) > 0 {
		at := queue[0]
		queue = queue[1:]
		if len(result.Nodes) == maxOutlineNodes {
			result.Truncated = true
			break
		}
		node := at.tree.node(at.branch)
		children := at.tree.folders[at.branch].children
		room := maxOutlineNodes - len(result.Nodes) - 1 - len(queue)
		shown := min(len(children), maxOutlineChildren, max(0, room))
		if at.depth >= maxOutlineDepth {
			shown = 0
		}
		node.Shown = shown
		if shown < len(children) {
			node.Sample = at.tree.sample(children[shown:])
			result.Truncated = true
		}
		result.Nodes = append(result.Nodes, node)
		for _, child := range children[:shown] {
			queue = append(queue, queued{tree: at.tree, branch: child, depth: at.depth + 1})
		}
	}
	return result.fit()
}

// openBranch is one folder and a page of the folders directly inside it.
func (d Document) openBranch(inactive map[string]bool, id string, page int) (Outline, error) {
	for _, tree := range d.outlineTrees(inactive) {
		branch, ok := tree.byID[id]
		if !ok {
			continue
		}
		children := tree.folders[branch].children
		start := page * outlinePageSize
		if page < 0 || start > len(children) || (start == len(children) && page > 0) {
			return Outline{}, ErrUnknownOutlineID
		}
		end := min(start+outlinePageSize, len(children))
		node := tree.node(branch)
		node.Shown = end - start
		result := Outline{SchemaVersion: outlineSchemaVersion, Nodes: []OutlineNode{node}}
		for _, child := range children[start:end] {
			below := tree.node(child)
			below.Sample = tree.sample(tree.folders[child].children)
			result.Nodes = append(result.Nodes, below)
		}
		if end < len(children) {
			result.NextPage = page + 1
			result.Truncated = true
		}
		return result.fit(), nil
	}
	return Outline{}, ErrUnknownOutlineID
}

// fit drops samples, then the last folders, until the result is within the
// byte limit. What is dropped can be opened by its parent's ID.
func (o Outline) fit() Outline {
	for {
		encoded, err := json.Marshal(o)
		if err != nil || len(encoded) <= maxOutlineBytes || len(o.Nodes) <= 1 {
			return o
		}
		o.Truncated = true
		cut := false
		for i := len(o.Nodes) - 1; i >= 0; i-- {
			if len(o.Nodes[i].Sample) > 0 {
				o.Nodes[i].Sample, cut = nil, true
				break
			}
		}
		if cut {
			continue
		}
		last := o.Nodes[len(o.Nodes)-1]
		o.Nodes = o.Nodes[:len(o.Nodes)-1]
		for i := range o.Nodes {
			if o.Nodes[i].ID == last.Parent && o.Nodes[i].Shown > 0 {
				o.Nodes[i].Shown--
			}
		}
	}
}

// SheetManager says this is the bound Manager of a Home whose installed package
// declares a sheet: the one agent the sheet tools are offered to.
func (s *Store) SheetManager(authority ManagerAuthority) bool {
	scope, err := s.authorizeManager(authority)
	return err == nil && s.HasSheet(scope)
}

// OutlineForManager is the outline for the Home's bound Manager: with no ID the
// top of every connected fed folder, with one a page of that branch.
func (s *Store) OutlineForManager(authority ManagerAuthority, id string, page int) (Outline, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return Outline{}, err
	}
	if !s.HasSheet(scope) {
		return Outline{}, ErrUnavailable
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return Outline{}, err
	}
	inactive := map[string]bool{}
	for _, rootID := range state.ProjectLibraryInactiveRoots {
		inactive[rootID] = true
	}
	var result Outline
	if id == "" {
		if page != 0 {
			return Outline{}, ErrUnknownOutlineID
		}
		result = doc.outline(inactive)
	} else if result, err = doc.openBranch(inactive, id, page); err != nil {
		return Outline{}, err
	}
	if _, err := s.authorizeManager(authority); err != nil {
		return Outline{}, err
	}
	return result, nil
}

// RulingInput is one ruling as the Manager suggests it: a branch by its outline
// ID, never by a path or a name.
type RulingInput struct {
	ID         string `json:"id"`
	Verdict    string `json:"verdict"`
	GroupLevel int    `json:"group_level,omitempty"`
	Reason     string `json:"reason,omitempty"`
	Note       string `json:"note,omitempty"`
}

// SuggestedReading is what a suggestion call saved.
type SuggestedReading struct {
	ID      string
	Rulings int
	// Dropped are rulings the owner already decided, or that change nothing.
	Dropped int
	Replay  bool
}

type suggestionRefusal struct{ why string }

func (e suggestionRefusal) Error() string        { return ErrSuggestionRefused.Error() + ": " + e.why }
func (e suggestionRefusal) Is(target error) bool { return target == ErrSuggestionRefused }

// resolveRulings turns the Manager's rulings into branches of one fed folder,
// refusing anything the outline does not show.
func (d Document) resolveRulings(inactive map[string]bool, inputs []RulingInput) (string, []SuggestedRuling, error) {
	if len(inputs) == 0 || len(inputs) > maxSuggestedRulings {
		return "", nil, suggestionRefusal{"give 1 to 16 rulings"}
	}
	trees := d.outlineTrees(inactive)
	rootID := ""
	seen := map[string]bool{}
	rulings := make([]SuggestedRuling, 0, len(inputs))
	for _, input := range inputs {
		var tree *outlineTree
		branch := ""
		for i := range trees {
			if found, ok := trees[i].byID[input.ID]; ok {
				tree, branch = &trees[i], found
				break
			}
		}
		if tree == nil {
			return "", nil, ErrUnknownOutlineID
		}
		if rootID != "" && rootID != tree.root.ID {
			return "", nil, suggestionRefusal{"all rulings must be in one fed folder"}
		}
		rootID = tree.root.ID
		if seen[branch] {
			return "", nil, suggestionRefusal{"each folder may have one ruling"}
		}
		seen[branch] = true
		if !validVerdict(input.Verdict, input.Reason, input.Note, input.GroupLevel) {
			return "", nil, suggestionRefusal{`verdict is "kept" (with an optional group_level) or "left_out" (with a reason from the list); a note is at most 120 characters`}
		}
		if input.GroupLevel > 0 {
			levels := tree.levels(branch)
			if input.GroupLevel > len(levels) {
				return "", nil, suggestionRefusal{"group_level must be one of that folder's levels in the outline"}
			}
		}
		rulings = append(rulings, SuggestedRuling{Branch: branch, Verdict: input.Verdict, GroupLevel: input.GroupLevel,
			Reason: input.Reason, Note: strings.TrimSpace(input.Note)})
	}
	return rootID, rulings, nil
}

// SuggestReading saves the bound Manager's suggested reading of one fed folder.
// It changes nothing until the owner confirms it. A turn after a scan saves at
// most one.
func (s *Store) SuggestReading(authority ManagerAuthority, inputs []RulingInput, requestKey string) (SuggestedReading, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return SuggestedReading{}, err
	}
	if !s.HasSheet(scope) {
		return SuggestedReading{}, ErrUnavailable
	}
	key := "reading:" + requestKey
	if run := authority.Run.ScanID; run != "" {
		key = "reading-run:" + run
	} else if requestKey == "" || !validText(requestKey, 120) {
		return SuggestedReading{}, suggestionRefusal{"request_key is required"}
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return SuggestedReading{}, err
	}
	inactive := map[string]bool{}
	for _, rootID := range state.ProjectLibraryInactiveRoots {
		inactive[rootID] = true
	}
	rootID, rulings, err := doc.resolveRulings(inactive, inputs)
	if err != nil {
		return SuggestedReading{}, err
	}
	before := s.operationRecorded(scope, key)
	saved, dropped, err := s.saveReadingSuggestion(scope, rootID, suggestionAuthor{instanceID: authority.AgentInstanceID,
		name: authority.AgentName, scanID: authority.Run.ScanID}, rulings, key,
		func(current *workspace.AssistantProgramState, home *workspace.Workspace) bool {
			if !boundManager(current, home, authority) {
				return false
			}
			if authority.Run.ScanID == "" {
				return true
			}
			latest, err := decodeDocument(current.ProjectLibrary, scope)
			if err != nil {
				return false
			}
			receipt, ok := findProposalRun(latest, authority.Run.ScanID)
			return ok && receipt.Status == runStarted // The turn ended: nothing more is filed under it.
		})
	if errors.Is(err, ErrConflict) && authority.Run.ScanID != "" && before {
		return SuggestedReading{}, suggestionRefusal{"this turn already saved its suggestion"}
	}
	if err != nil {
		return SuggestedReading{Dropped: dropped}, err
	}
	return SuggestedReading{ID: saved.ID, Rulings: len(saved.Rulings), Dropped: dropped, Replay: before}, nil
}

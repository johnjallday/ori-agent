package projectconnection

import (
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// MapGroupOption is an owner-only placement choice, never a folder grant. Its
// key binds the identity and display name; a rename needs a fresh choice.
type MapGroupOption struct {
	Location string `json:"location,omitempty"` // disambiguates equal display names
	Key      string `json:"key"`
	Label    string `json:"label"`
	Match    bool   `json:"match,omitempty"`
	New      bool   `json:"new,omitempty"`
	Section  string `json:"section,omitempty"`
	Promote  bool   `json:"promote,omitempty"`
	id       string
	// The first confirmed song may already have created this exact group for
	// the rest of its batch. Never allow the reverse (reuse becoming create).
	createdKey  string
	promotedKey string
}

func (o MapGroupOption) AcceptsChoice(key string) bool {
	return key != "" && (key == o.Key || key == o.createdKey || key == o.promotedKey)
}

// CreationChoice is the earlier create intent a reused source group satisfies.
func (o MapGroupOption) CreationChoice() string { return o.createdKey }

const mapSectionKey = "library_map_section"

// LibraryMapPlacement is implemented by the pinned library resolver only. A
// general project connection cannot create groups by supplying a request ID.
type LibraryMapPlacement interface {
	MapPlacement() (homeID, choice, section, label string)
}

// MapGroupOptions offers only destinations in this owner's Home. The section
// and label are supplied by the library's server-side source projection.
func MapGroupOptions(store FolderOwnerStore, homeID, owner, songFolder, section, label string) ([]MapGroupOption, error) {
	ids, err := store.List()
	if err != nil {
		return nil, err
	}
	var all []*workspace.Workspace
	sectionID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("ori.library.map-group\x00"+homeID+"\x00"+section)).String()
	reserved := false
	byID := map[string]*workspace.Workspace{}
	for _, id := range ids {
		w, e := store.Get(id)
		if e != nil || w == nil || w.ID != id {
			return nil, ErrUnavailable
		}
		reserved = reserved || id == sectionID
		if w.OwnerUserID == owner {
			byID[id] = w
			all = append(all, w)
		}
	}
	lookup := workspace.LookupInWorkspaceMap(byID)
	home := byID[homeID]
	if home == nil || home.OwnerUserID != owner || home.Kind != "group" || home.Status == workspace.StatusTrashed || home.Status == workspace.StatusMissing {
		return nil, ErrChanged
	}
	covering := workspace.CoveringFolderWorkspace(all, lookup, homeID, songFolder)
	var options []MapGroupOption
	matched := false
	for _, w := range all {
		// Offer only ordinary groups in this Home. Never match names or resurrect a
		// group moved away, trashed, or replaced by an unrelated record.
		match := covering != nil && covering.ID == w.ID
		if match && w.Kind != "group" {
			// Legacy anchored folder workspaces are promoted by the existing
			// placement flow. Disclose that destination rather than hiding it.
			options = append(options, MapGroupOption{Key: digestStrings("promote", homeID, w.ID, w.Name, w.ParentID), Label: w.Name, Match: true, Promote: true, Section: section, id: w.ID})
			matched = true
			continue
		}
		if w.Kind != "group" || !workspace.ParentInsideStation(lookup, "", w.ID, homeID) || w.ID == homeID {
			continue
		}
		sourceMatch := section != "" && w.ID == sectionID && w.ParentID == homeID && w.SharedData[mapSectionKey] == section
		key := digestStrings("existing", homeID, w.ID, w.Name, w.ParentID)
		createdKey := ""
		if sourceMatch {
			createdKey = digestStrings("section", homeID, section, w.Name)
			match = covering == nil || match
		}
		var promotedKey string
		if covering != nil && covering.ID == w.ID {
			promotedKey = digestStrings("promote", homeID, w.ID, w.Name, w.ParentID)
		}
		options = append(options, MapGroupOption{Key: key, Label: w.Name, Match: match, Section: section, id: w.ID, createdKey: createdKey, promotedKey: promotedKey})
		matched = matched || match
	}
	if !matched && covering == nil && section != "" && !reserved && validDisplayName(label) && filepath.Base(label) == label && label != "." && label != ".." && !strings.ContainsAny(label, `/\`) {
		options = append(options, MapGroupOption{Key: digestStrings("section", homeID, section, label), Label: label, Match: true, New: true, Section: section, id: sectionID})
	}
	counts := map[string]int{}
	for _, g := range options {
		counts[g.Label]++
	}
	for i, g := range options {
		if w := byID[g.id]; counts[g.Label] > 1 && w != nil {
			options[i].Location = w.FolderSlug
		}
	}
	sort.Slice(options, func(i, j int) bool {
		a, b := options[i], options[j]
		if a.Match != b.Match {
			return a.Match
		}
		if a.Label != b.Label {
			return a.Label < b.Label
		}
		return a.Key < b.Key
	})
	return options[:min(50, len(options))], nil
}

func (s *Service) reviewedMapGroup(scope Scope, homeID, songFolder string) (*MapGroupOption, bool, error) {
	src, ok := s.selections.(LibraryMapPlacement)
	if !ok {
		return nil, false, nil
	}
	home, key, section, label := src.MapPlacement()
	if key == "" {
		return nil, false, nil
	}
	if home == "" || home != homeID {
		return nil, false, ErrChanged
	}
	if key == "home" {
		return nil, true, nil
	}
	options, err := MapGroupOptions(s.store, homeID, scope.OwnerUserID, songFolder, section, label)
	if err != nil {
		return nil, false, err
	}
	for _, o := range options {
		if o.AcceptsChoice(key) {
			return &o, true, nil
		}
	}
	return nil, false, ErrChanged
}

// ReviewedSongMover is available only on the canonical synced workspace store.
type ReviewedSongMover interface {
	MoveReviewedHomeSong(workspace.ReviewedSongMove) ([]workspace.MovedWorkspace, error)
}

func (s *Service) MoveSongIntoGroup(w workspace.ReviewedSongMove, folder, section, label, key string, mover ReviewedSongMover) ([]workspace.MovedWorkspace, error) {
	connectionCommitMu.Lock()
	defer connectionCommitMu.Unlock()
	if mover == nil {
		return nil, ErrUnavailable
	}
	options, err := MapGroupOptions(s.store, w.Home, w.Owner, folder, section, label)
	if err != nil {
		return nil, err
	}
	for _, g := range options {
		if g.Match && !g.Promote && g.Key == key {
			w.Group, err = s.ensureMapGroup(Scope{OwnerUserID: w.Owner}, w.Home, g)
			if err != nil {
				return nil, err
			}
			w.GroupName = g.Label
			return mover.MoveReviewedHomeSong(w)
		}
	}
	return nil, ErrChanged
}

func (s *Service) ensureMapGroup(scope Scope, homeID string, o MapGroupOption) (string, error) {
	if o.Promote {
		if _, err := workspace.PromoteWorkspaceToGroup(s.store, o.id); err != nil {
			return "", err
		}
	}
	if !o.New {
		return o.id, nil
	}
	unlock := s.store.Lock(o.id)
	defer unlock()
	ids, err := s.store.List()
	if err != nil {
		return "", err
	}
	if slices.Contains(ids, o.id) {
		return "", ErrChanged
	}
	group := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: o.Label})
	group.ID, group.OwnerUserID, group.ParentID, group.Kind = o.id, scope.OwnerUserID, homeID, "group"
	// Equal folder names in separate sources are distinct groups, even in
	// stores with a global slug namespace.
	group.FolderSlug = "map-group-" + o.id
	group.SharedData = map[string]any{mapSectionKey: o.Section}
	if err := s.store.Save(group); err != nil {
		return "", err
	}
	s.recordCreatedWorkspace(group.ID)
	return group.ID, nil
}

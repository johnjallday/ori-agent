package workspace

import (
	"errors"
	"os"
	"slices"
	"time"
)

// When Ori offers help with a new download.
const (
	HelpOnArrival = "arrival" // as new files arrive
	// HelpOnBrowser offers help only for what a paired Chrome reports it just
	// finished (download_browser.go). Nothing watches or lists Downloads.
	HelpOnBrowser = "browser"
	HelpOnReturn  = "return" // when the person comes back to Ori
	HelpOnRequest = "manual" // only when the person asks
)

func validDownloadHelp(mode string) bool {
	return mode == HelpOnArrival || mode == HelpOnBrowser || mode == HelpOnReturn || mode == HelpOnRequest
}

const maxLeftDownloads = 2048

// downloadHelp is kept in Ori's private move document beside the files a
// person reviewed, under the same link key, and never in the synced workspace
// folder. One Downloads can be linked to several workspaces and still has one
// choice and one notice, so every live link holds the same answer: unlinking
// one of them loses nothing, and unlinking the last one forgets it.
type downloadHelp struct {
	LinkCreated int64     `json:"link_created"`
	Mode        string    `json:"mode,omitempty"`
	ChosenAt    time.Time `json:"chosen_at,omitzero"`
	// Left are the identities of arrivals the person left in Downloads: no
	// name, no path. Leaving a file decides nothing about it. It stays new in
	// the Inbox and teaches Suggest folders nothing.
	Left []string `json:"left,omitempty"`
}

func (d downloadHelp) matches(ref DirectoryReference) bool {
	return d.LinkCreated == ref.CreatedAt.UnixNano()
}

// helpState is what the live links of one Downloads remember together.
type helpState struct {
	mode string // "" until the person chose
	left map[string]bool
	// uneven: a link that joined since does not hold the shared answer yet.
	uneven bool
}

func (s *LinkedMoveStore) downloadHelp(refs []DirectoryReference) (helpState, error) {
	state := helpState{left: map[string]bool{}}
	if s == nil {
		return state, errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return state, err
	}
	var chosen time.Time
	for _, ref := range refs {
		help, ok := doc.Help[linkedMoveKey(ref.WorkspaceID, ref.ID)]
		if !ok || !help.matches(ref) {
			continue
		}
		if validDownloadHelp(help.Mode) && !help.ChosenAt.Before(chosen) {
			state.mode, chosen = help.Mode, help.ChosenAt
		}
		for _, id := range help.Left {
			state.left[id] = true
		}
	}
	for _, ref := range refs {
		help, ok := doc.Help[linkedMoveKey(ref.WorkspaceID, ref.ID)]
		if !ok || !help.matches(ref) {
			help = downloadHelp{}
		}
		state.uneven = state.uneven || help.Mode != state.mode || len(help.Left) != len(state.left)
	}
	return state, nil
}

// shareDownloadHelp gives every live link the answer they hold together, so a
// later unlink of any one of them loses nothing.
func (s *LinkedMoveStore) shareDownloadHelp(refs []DirectoryReference) error {
	return s.editDownloadHelp(refs, func(*downloadHelp) {})
}

// editDownloadHelp changes what every live link of one Downloads remembers, in
// one write. A link that joined since gets the shared answer too.
func (s *LinkedMoveStore) editDownloadHelp(refs []DirectoryReference, edit func(*downloadHelp)) error {
	if s == nil || len(refs) == 0 {
		return errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return errInboxStore
	}
	var shared downloadHelp
	for _, ref := range refs {
		help, ok := doc.Help[linkedMoveKey(ref.WorkspaceID, ref.ID)]
		if !ok || !help.matches(ref) {
			continue
		}
		if help.Mode != "" && !help.ChosenAt.Before(shared.ChosenAt) {
			shared.Mode, shared.ChosenAt = help.Mode, help.ChosenAt
		}
		for _, id := range help.Left {
			if !slices.Contains(shared.Left, id) {
				shared.Left = append(shared.Left, id)
			}
		}
	}
	edit(&shared)
	if extra := len(shared.Left) - maxLeftDownloads; extra > 0 {
		shared.Left = shared.Left[extra:]
	}
	if doc.Help == nil {
		doc.Help = map[string]downloadHelp{}
	}
	for _, ref := range refs {
		shared.LinkCreated = ref.CreatedAt.UnixNano()
		doc.Help[linkedMoveKey(ref.WorkspaceID, ref.ID)] = shared
	}
	if s.save(doc) != nil {
		return errInboxStore
	}
	return nil
}

func (s *LinkedMoveStore) chooseDownloadHelp(refs []DirectoryReference, mode string) error {
	return s.editDownloadHelp(refs, func(help *downloadHelp) {
		help.Mode, help.ChosenAt = mode, s.now().UTC()
	})
}

// leaveDownloads remembers arrivals the person left where they are.
func (s *LinkedMoveStore) leaveDownloads(refs []DirectoryReference, ids []string) error {
	return s.editDownloadHelp(refs, func(help *downloadHelp) {
		help.Left = slices.DeleteFunc(help.Left, func(id string) bool { return slices.Contains(ids, id) })
		help.Left = append(help.Left, ids...)
	})
}

// handledDownloads are the files already decided in any of these links' Inbox,
// as reviewSnapshot reads them, without pruning anything.
func (s *LinkedMoveStore) handledDownloads(refs []DirectoryReference, rootID string) (map[string]bool, error) {
	if s == nil {
		return nil, errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil, err
	}
	handled := map[string]bool{}
	for _, ref := range refs {
		key := linkedMoveKey(ref.WorkspaceID, ref.ID)
		if record := doc.Records[key]; !record.matches(ref) || record.RootIdentity != rootID || doc.Reviews[key].Moves == 0 {
			continue
		}
		for _, file := range doc.Reviews[key].Files {
			handled[file.Identity] = true
		}
	}
	return handled, nil
}

// chromePairing reads the pairing with Chrome, nil when there is none.
func (s *LinkedMoveStore) chromePairing() (*chromePairing, error) {
	if s == nil {
		return nil, errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil, err
	}
	return doc.Chrome, nil
}

// setChromePairing replaces the pairing with Chrome; nil forgets it.
func (s *LinkedMoveStore) setChromePairing(pairing *chromePairing) error {
	if s == nil {
		return errInboxStore
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return err
	}
	if doc.Chrome == nil && pairing == nil {
		return nil
	}
	doc.Chrome = pairing
	return s.save(doc)
}

// ResetDownloadHelp forgets every choice, every file left in Downloads, every
// saved suggestion and the pairing with Chrome, and keeps the move records:
// Undo of a file already moved is not Ori's to erase.
func (s *LinkedMoveStore) ResetDownloadHelp() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := os.Lstat(s.path); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	doc, err := s.load()
	if err != nil {
		return err
	}
	if len(doc.Help) == 0 && len(doc.Suggestions) == 0 && doc.Chrome == nil {
		return nil
	}
	doc.Help, doc.Suggestions, doc.Chrome = nil, nil, nil
	return s.save(doc)
}

// SavedSuggestions counts the suggestions saved in every link, for the reset
// preview. A missing document holds none.
func (s *LinkedMoveStore) SavedSuggestions() (int, error) {
	if s == nil {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := os.Lstat(s.path); errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	doc, err := s.load()
	if err != nil {
		return 0, err
	}
	n := 0
	for _, saved := range doc.Suggestions {
		n += len(saved.Saved)
	}
	return n, nil
}

// PersistencePath is the private document the records live in.
func (s *LinkedMoveStore) PersistencePath() string {
	if s == nil {
		return ""
	}
	return s.path
}

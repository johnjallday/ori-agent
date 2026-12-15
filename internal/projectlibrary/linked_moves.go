package projectlibrary

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// LinkedMoves is the Home side of a move Files makes inside one of its linked
// folders (home-songs-move C1 to C3, C12, C13, C15, C17). It implements
// workspace.LinkedMoveSongs.
//
// The move is Ori's own, so the Home's record follows it in the step that made
// it, with no review: for every song whose folder sat inside a moved folder,
// Ori lists that one folder at its new place (names and identities only, as a
// scan lists it) and applies the scan's own relink rule to just those folders.
// The rule is unchanged: the same folder identity, the same format, a project
// file name in common, the old place gone, one source for one candidate.
// Anything else merges nothing; the song is marked unavailable at its old
// place and named. No file is read inside, no model runs, nothing else in the
// Home changes.
type LinkedMoves struct {
	store *Store
	now   func() time.Time
}

// NewLinkedMoves answers for the Homes in store.
func NewLinkedMoves(store *Store) *LinkedMoves {
	return &LinkedMoves{store: store, now: time.Now}
}

// moveSongReadLimit bounds the one folder listing a moved song gets.
const moveSongReadLimit = 4096

// homeFor is the Home the owning workspace belongs to: the workspace itself or
// its nearest parent with a song list. A move elsewhere takes no song along.
func (m *LinkedMoves) homeFor(owner string) (*workspace.Workspace, Scope, bool) {
	if m == nil || m.store == nil || m.store.workspaces == nil {
		return nil, Scope{}, false
	}
	id := owner
	for depth := 0; id != "" && depth < 32; depth++ {
		ws, err := m.store.workspaces.Get(id)
		if err != nil || ws == nil || ws.Status == workspace.StatusTrashed || ws.Status == workspace.StatusMissing {
			return nil, Scope{}, false
		}
		if ws.GetAssistantProjectLink() == nil {
			if scope, ok := HomeScope(ws); ok {
				return ws, scope, true
			}
		}
		id = ws.ParentID
	}
	return nil, Scope{}, false
}

// linkPath is the link's folder in the spelling roots are saved in: macOS
// lists a temporary or private folder under /var and saves it under
// /private/var. The link itself still exists after a move inside it.
func linkPath(ref workspace.DirectoryReference) string {
	if resolved, err := filepath.EvalSymlinks(ref.Path); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(ref.Path)
}

// relativeIn is abs relative to root ("" for the root itself), and whether it
// lies inside root.
func relativeIn(root, abs string) (string, bool) {
	rel, err := filepath.Rel(root, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", false
	}
	if rel == "." {
		return "", true
	}
	return rel, true
}

// under says folder is base or inside it.
func under(folder, base string) bool {
	return base == "" || folder == base || strings.HasPrefix(folder, base+string(filepath.Separator))
}

// moved is where a folder inside from is after from moved to to.
func moved(folder, from, to string) string {
	if folder == from {
		return to
	}
	return filepath.Join(to, strings.TrimPrefix(folder, from+string(filepath.Separator)))
}

func moveSongName(entry Entry, observed Observation, root Root) string {
	if entry.Fields.DisplayName != "" {
		return entry.Fields.DisplayName
	}
	return observed.songName(root.Path)
}

// usableRoots are the Home's connected, active roots.
func usableRoots(doc Document, state *workspace.AssistantProgramState) []Root {
	inactive := map[string]bool{}
	if state != nil {
		for _, id := range state.ProjectLibraryInactiveRoots {
			inactive[id] = true
		}
	}
	var roots []Root
	for _, root := range doc.Roots {
		if root.RevokedAt == nil && !inactive[root.ID] {
			roots = append(roots, root)
		}
	}
	return roots
}

// ReviewLinkedMove says which songs a move takes and whether every workspace
// whose link sits inside is a set-up song of this Home it can carry. It writes
// nothing.
func (m *LinkedMoves) ReviewLinkedMove(req workspace.LinkedMoveRequest) workspace.LinkedMoveReview {
	review := workspace.LinkedMoveReview{Carried: map[string]workspace.LinkedMoveCarry{}}
	home, scope, ok := m.homeFor(req.Owner)
	if !ok {
		return review
	}
	review.Home = home.Name
	doc, state, err := m.store.readSnapshot(scope)
	if err != nil {
		if !errors.Is(err, ErrNotInitialized) && len(req.Occupants) > 0 {
			review.Refusal = "Ori could not read " + home.Name + "’s list, so it cannot carry what this folder holds. Nothing was moved."
		}
		return review
	}
	writable := m.store.providerWritable(scope, home)
	index := doc.readingIndex()
	roots := usableRoots(doc, state)
	base := linkPath(req.Link)
	type songKey struct {
		item  int
		entry string
	}
	listed := map[songKey]bool{}
	for i, item := range req.Items {
		if !item.Folder {
			continue
		}
		fromAbs := filepath.Join(base, filepath.FromSlash(item.From))
		toAbs := filepath.Join(base, filepath.FromSlash(item.To))
		for _, root := range roots {
			from, inFrom := relativeIn(root.Path, fromAbs)
			if !inFrom || from == "" {
				continue
			}
			to, inTo := relativeIn(root.Path, toAbs)
			for _, entry := range doc.Entries {
				for _, observed := range entry.Observations {
					if observed.RootID != root.ID || !under(observed.RelativeFolder, from) || listed[songKey{i, entry.ID}] {
						continue
					}
					listed[songKey{i, entry.ID}] = true
					song := workspace.LinkedMoveSong{Item: i, Name: moveSongName(entry, observed, root), SetUp: entry.Link != nil}
					if entry.Link == nil && inTo && !index.leftOut(entry) {
						after := entry
						after.Observations = append([]Observation(nil), entry.Observations...)
						for j := range after.Observations {
							if after.Observations[j].RootID == root.ID {
								after.Observations[j].RelativeFolder = moved(after.Observations[j].RelativeFolder, from, to)
							}
						}
						song.LeavesList = index.leftOut(after)
					}
					review.Songs = append(review.Songs, song)
				}
			}
		}
	}
	var setUp string
	for wsID := range req.Occupants {
		_, ref, locator, _, err := m.store.exactLinkedChild(scope, state, wsID)
		if err != nil {
			continue // not a set-up song of this Home: the move is refused
		}
		var entry *Entry
		for i := range doc.Entries {
			if doc.Entries[i].Link != nil && doc.Entries[i].Link.WorkspaceID == wsID {
				entry = &doc.Entries[i]
				break
			}
		}
		if entry == nil {
			continue
		}
		name := entry.Fields.DisplayName
		if name == "" {
			name = filepath.Base(ref.Path)
			if locator.IsReference() { // the work folder is the project folder itself
				name = strings.TrimSuffix(name, filepath.Ext(name))
			}
		}
		stamp := ref.AttachedFileStamp
		if stamp == "" {
			stamp = committedAttachmentStamp(doc, state, entry.ID, *ref, locator.RelativePath)
		}
		review.Carried[wsID] = workspace.LinkedMoveCarry{Song: name, RefID: ref.ID, File: locator.RelativePath, Stamp: stamp}
		setUp = name
		// A set-up song is a song the move takes even when its record names
		// another place: its workspace follows, and the confirmation says so.
		item := -1
		for i, it := range req.Items {
			if it.Folder && (underAbs(ref.Path, filepath.Join(req.Link.Path, filepath.FromSlash(it.From))) ||
				underAbs(canonicalPath(ref.Path), filepath.Join(base, filepath.FromSlash(it.From)))) {
				item = i
				break
			}
		}
		if item >= 0 && !listed[songKey{item, entry.ID}] {
			listed[songKey{item, entry.ID}] = true
			review.Songs = append(review.Songs, workspace.LinkedMoveSong{Item: item, Name: name, SetUp: true})
		}
	}
	if !writable {
		review.Unrecorded = len(review.Songs) > 0
		if setUp != "" {
			review.Refusal = "“" + setUp + "” is set up, and " + home.Name + " cannot record moves right now, so its folder cannot move. Nothing was moved."
		}
	}
	return review
}

func underAbs(path, base string) bool {
	_, ok := relativeIn(base, path)
	return ok
}

func canonicalPath(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(path)
}

// moveSong is one song the follow looks for at its new place.
type moveSong struct {
	entryID string
	rootID  string
	from    string // the observation's folder before the move
	to      string // where it should be now
	name    string
}

// FollowLinkedMove makes the Home's record follow one moved item, in one
// fenced write. A song it cannot match exactly is marked unavailable at its old
// place and named.
func (m *LinkedMoves) FollowLinkedMove(req workspace.LinkedMoveRequest, item workspace.LinkedMoveItem) workspace.LinkedMoveFollowed {
	_, scope, ok := m.homeFor(req.Owner)
	if !ok || !item.Folder {
		return workspace.LinkedMoveFollowed{}
	}
	base := linkPath(req.Link)
	fromAbs := filepath.Join(base, filepath.FromSlash(item.From))
	toAbs := filepath.Join(base, filepath.FromSlash(item.To))
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		doc, state, err := m.store.readSnapshot(scope)
		if err != nil {
			return workspace.LinkedMoveFollowed{Err: err}
		}
		// Each moved song's one folder is listed outside the Home's lock.
		var songs []moveSong
		candidates := map[string][]Candidate{}
		for _, root := range usableRoots(doc, state) {
			from, inFrom := relativeIn(root.Path, fromAbs)
			to, inTo := relativeIn(root.Path, toAbs)
			if !inFrom || from == "" {
				continue
			}
			seen := map[string]bool{}
			for _, entry := range doc.Entries {
				for _, observed := range entry.Observations {
					if observed.RootID != root.ID || !under(observed.RelativeFolder, from) {
						continue
					}
					next := ""
					if inTo {
						next = moved(observed.RelativeFolder, from, to)
					}
					songs = append(songs, moveSong{entryID: entry.ID, rootID: root.ID, from: observed.RelativeFolder,
						to: next, name: moveSongName(entry, observed, root)})
					// A song that left this root has no place in it to be found
					// at: it is marked not available here, never shown where it
					// is not.
					if !inTo || seen[next] || !validRelative(next) {
						continue
					}
					rows, _, readErr := readPinnedDirectory(context.Background(), root, next, observed.FileIdentity, moveSongReadLimit)
					if readErr != nil {
						continue
					}
					// An app's own backup folder that moved with its song folder is
					// no song at its new place either: not followed, so it stays
					// marked not available at its old one.
					if backup, checkErr := backupFolderAt(next, rows, func(parent string) ([]DirectoryRow, error) {
						parentRows, _, err := readPinnedDirectory(context.Background(), root, parent, "", moveSongReadLimit)
						return parentRows, err
					}); backup || checkErr != nil {
						continue
					}
					if candidate, found := recognizedProject(next, observed.FileIdentity, rows); found {
						seen[next] = true
						candidates[root.ID] = append(candidates[root.ID], candidate)
					}
				}
			}
		}
		if len(songs) == 0 {
			return workspace.LinkedMoveFollowed{}
		}
		payload, _ := json.Marshal(struct {
			From, To   string
			Candidates map[string][]Candidate
		}{item.From, item.To, candidates})
		sum := sha256.Sum256(payload)
		keySum := sha256.Sum256([]byte(item.From + "\x00" + item.To))
		key := "linked-move:" + req.MoveID + ":" + hex.EncodeToString(keySum[:8])
		var followed workspace.LinkedMoveFollowed
		// No receipt: the key is unique to this move and item, so it could never
		// be replayed, and receipts are never evicted. The revision fences it.
		_, _, err = m.store.mutate(scope, doc.Revision, operation{key: key, action: "linked_move_follow",
			digest: hex.EncodeToString(sum[:]), unrecorded: true},
			func(current *Document) (string, error) {
				now := m.now().UTC()
				// A picture's move: the Home's choices follow the folder in this
				// same write (home-songs-folders 3.0).
				note, from, to, picture := foldersChoicesFor(*current, req.Link, item)
				was := map[string]bool{}
				if picture {
					was = current.leftOutByID()
				}
				followed = applyLinkedMove(current, songs, candidates, now)
				if !picture {
					return key, nil
				}
				if item.Undo {
					if err := current.undoFoldersChoices(note, was, now); err != nil {
						return "", err
					}
					return key, nil
				}
				done, err := current.followFoldersChoices(note, from, to, was, now)
				if err != nil {
					return "", err
				}
				followed.Home, _ = json.Marshal(done)
				return key, nil
			})
		if err == nil {
			return followed
		}
		lastErr = err
		if !errors.Is(err, ErrConflict) {
			break
		}
	}
	return workspace.LinkedMoveFollowed{Err: lastErr}
}

// applyLinkedMove applies the relink rule to the moved songs' folders at their
// new places. It changes only those songs.
func applyLinkedMove(doc *Document, songs []moveSong, candidates map[string][]Candidate, now time.Time) workspace.LinkedMoveFollowed {
	var result workspace.LinkedMoveFollowed
	for i := range doc.Roots {
		root := doc.Roots[i]
		if len(candidates[root.ID]) == 0 || root.RevokedAt != nil {
			continue
		}
		// A moved folder's project folders that are songs of their own move as
		// those songs, each by its own identity (side-by-side-songs 31).
		found := songCandidates(*doc, root, candidates[root.ID])
		// Partial, so the rule never takes "this scan did not see it" as gone:
		// only a prior whose place no longer holds its folder is a source.
		observed := Discovery{RootID: root.ID, RootRevision: root.Revision, StartedAt: now, PartialReason: "linked_move", Candidates: found}
		keys := map[string]bool{}
		for _, candidate := range found {
			keys[candidate.observation(root, Scan{}, observed).placeKey()] = true
		}
		plan := planRelinks(*doc, Scan{}, observed, root, keys)
		for index, source := range plan.byCandidate {
			candidate := found[index]
			entry := &doc.Entries[source.entry]
			prior := entry.Observations[source.observation]
			observation := candidate.observation(root, Scan{ID: prior.ScanID}, observed)
			observation.ScannedAt, observation.LastCheckedAt = prior.ScannedAt, now
			keepFacts(&observation, prior, candidate)
			entry.Observations[source.observation] = observation
			entry.Revision++
			result.Followed++
		}
	}
	// A song still recorded at its old place did not match: nothing is merged,
	// and it is marked unavailable there so it never shows where it is not.
	for _, song := range songs {
		for i := range doc.Entries {
			entry := &doc.Entries[i]
			if entry.ID != song.entryID {
				continue
			}
			for j := range entry.Observations {
				observed := &entry.Observations[j]
				if observed.RootID != song.rootID || observed.RelativeFolder != song.from {
					continue
				}
				// A song that was already away stays as it was, unnamed.
				if observed.Availability != "unavailable" {
					observed.Availability = "unavailable"
					observed.LastCheckedAt = now
					entry.Revision++
					result.Unmatched = append(result.Unmatched, song.name)
				}
			}
		}
	}
	return result
}

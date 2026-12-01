package projectlibrary

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/text/unicode/norm"
)

// Paths exist only in this call's comparison set. A matched location is NOT
// file-open authority. The owner's desktop button resolves its own witness.
type recentFile struct{ id, path string }
type recentSet struct {
	files          []recentFile
	rows           map[string]RecentRow
	digest, reason string
}

func recentHash(parts ...string) string {
	b, _ := json.Marshal(parts)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func (s recentSet) wire() (string, []string, error) {
	key := make([]byte, 16)
	if _, err := rand.Read(key); err != nil {
		return "", nil, err
	}
	keys := make([]string, len(s.files))
	for i, file := range s.files {
		m := hmac.New(sha256.New, key)
		_, _ = m.Write([]byte(file.path))
		keys[i] = hex.EncodeToString(m.Sum(nil))
	}
	return hex.EncodeToString(key), keys, nil
}

type recentLocation struct {
	root                             Root
	rel, folder, name, file, witness string
}

// Only an exact alternate spelling resolving to the same pinned directory
// and regular file qualifies. Never follow aliases or guess by case/title.
func (l recentLocation) spellings() ([]string, bool) {
	raw := filepath.Join(l.root.Path, l.rel, l.name)
	result := []string{raw}
	for _, form := range []norm.Form{norm.NFC, norm.NFD} {
		alt := form.String(raw)
		if slices.Contains(result, alt) {
			continue
		}
		root := l.root
		root.Path = form.String(root.Path)
		id := recentFileIdentity(root, form.String(l.rel), l.folder, form.String(l.name))
		if id == "" {
			continue
		}
		if id != l.file || len(result) == 2 {
			return nil, false
		}
		result = append(result, alt)
	}
	return result, true
}

// withRecentSet holds the shared root-revocation fence through use of this
// snapshot (including the final CAS), but NEVER across a plugin call. It
// visits only distinct already-granted roots and exact observed names.
func (r *Roots) withRecentSet(ctx context.Context, scope Scope, app folderdigest.ProjectApp, use func(recentSet) error) error {
	gate := rootAccessGate(scope)
	gate.RLock()
	defer gate.RUnlock()
	set := recentSet{rows: map[string]RecentRow{}}
	fail := func(why string) error { return use(recentSet{reason: why}) }
	if r == nil || r.library == nil || r.library.providerEvidence == nil {
		return fail("provider_unavailable")
	}
	home, err := r.library.workspaces.Get(scope.HomeID)
	if err != nil || !r.library.providerWritable(scope, home) {
		return fail("provider_unavailable")
	}
	doc, state, err := r.library.readSnapshot(scope)
	if errors.Is(err, ErrNotInitialized) {
		return fail("no_candidates")
	}
	if err != nil {
		return fail("incomplete")
	}
	roots := map[string]Root{}
	for _, root := range doc.Roots {
		if root.RevokedAt != nil || slices.Contains(state.ProjectLibraryInactiveRoots, root.ID) {
			continue
		}
		_, id, err := r.pickedRoot(root.Path)
		if err == nil && id == root.FileIdentity {
			roots[root.ID] = root
		}
	}
	byPath := map[string]string{}
	byIdentity := map[string]string{}
	byEntry := map[string]string{}
	ambiguous := map[string]bool{}
	var witnesses []string
	entries := doc.KeptEntries()
	for i := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		e := &entries[i]
		if !validText(e.ID, 160) {
			return fail("incomplete")
		}
		locs, wsID := r.recentLocations(scope, app, doc, state, e, roots)
		for _, l := range locs {
			spellings, ok := l.spellings()
			if !ok || (byEntry[e.ID] != "" && byEntry[e.ID] != l.file) {
				ambiguous[e.ID] = true
			}
			if other := byIdentity[l.file]; other != "" && other != e.ID {
				ambiguous[other], ambiguous[e.ID] = true, true
			}
			byIdentity[l.file], byEntry[e.ID] = e.ID, l.file
			for _, p := range spellings {
				prior, exists := byPath[p]
				if exists && prior != e.ID {
					ambiguous[prior], ambiguous[e.ID] = true, true
				}
				if set.reason == "" {
					witnesses = append(witnesses, recentHash(e.ID, p, l.witness, l.file))
				}
				if exists {
					continue
				}
				byPath[p] = e.ID
				if len(byPath) > 256 {
					set.reason = "over_limit" // No call, even for the first 256. Keep validating dated rows for display.
				} else {
					set.files = append(set.files, recentFile{e.ID, p})
				}
			}
			name := e.Fields.DisplayName
			if name == "" {
				name = filepath.Base(filepath.Join(l.root.Path, l.rel))
			}
			set.rows[e.ID] = RecentRow{ID: e.ID, Name: name, WorkspaceID: wsID, Next: e.Fields.NextAction}
		}
	}
	if len(ambiguous) > 0 {
		set.reason = "ambiguous_candidates"
		for id := range ambiguous {
			delete(set.rows, id)
		}
	} else if len(set.files) == 0 {
		return fail("no_candidates")
	}
	sort.Slice(set.files, func(i, j int) bool { return set.files[i].path < set.files[j].path })
	sort.Strings(witnesses)
	set.digest = recentHash(witnesses...)
	// Join owner-authored notes at projection time. They are not copied into
	// the machine record or into the Manager's recent-project projection.
	latest := map[string]StudioSession{}
	for _, s := range doc.Sessions {
		if _, ok := set.rows[s.EntryID]; !ok || s.State != "accepted" {
			continue
		}
		p, ok := latest[s.EntryID]
		if !ok || s.UpdatedAt.After(p.UpdatedAt) || (s.UpdatedAt.Equal(p.UpdatedAt) && s.ID < p.ID) {
			latest[s.EntryID] = s
		}
	}
	for id, s := range latest {
		row := set.rows[id]
		row.Note = s.Recap
		if row.Next == "" {
			row.Next = s.Next
		}
		set.rows[id] = row
	}
	return use(set)
}

func (r *Roots) recentLocations(scope Scope, app folderdigest.ProjectApp, doc Document, state *workspace.AssistantProgramState, e *Entry, roots map[string]Root) ([]recentLocation, string) {
	var source browserSource
	var stamp, linkWitness, wsID string
	if e.Link != nil {
		var err error
		source, err = r.library.linkedReference(scope, state, e)
		if err != nil || !app.AcceptsFile(source.Locator.RelativePath) {
			return nil, ""
		}
		ref := source.Reference
		name := source.Locator.RelativePath
		stamp = ref.AttachedFileStamp
		if stamp == "" {
			stamp = committedAttachmentStamp(doc, state, e.ID, ref, name)
		}
		if stamp == "" {
			return nil, ""
		}
		linkWitness = recentHash(e.Link.LinkID, stringInt(e.Link.Revision), stamp)
		wsID = ref.WorkspaceID
		if len(e.Observations) == 0 { // A link-only record needs the independently reviewed attachment, never its title.
			canonical, err := filepath.EvalSymlinks(ref.Path)
			if err != nil || canonical != ref.Path {
				return nil, ""
			}
			info, err := os.Lstat(ref.Path) // #nosec G304 G703 -- stored reciprocal child reference, checked against its attached folder and file witness below.
			if err != nil || !info.IsDir() {
				return nil, ""
			}
			folder, err := directoryIdentity(info)
			if err != nil {
				return nil, ""
			}
			root := Root{Path: ref.Path, FileIdentity: folder}
			file := recentFileIdentity(root, "", folder, name)
			if file == "" || projectconnection.AttachedFileStamp(ref, name, folder, file) != stamp {
				return nil, ""
			}
			return []recentLocation{{root, "", folder, name, file, linkWitness}}, wsID
		}
	}
	var locs []recentLocation
	for _, o := range e.Observations {
		root, ok := roots[o.RootID]
		if !ok || o.Format != app.Format || (o.Availability != "available" && o.Availability != "ambiguous") {
			continue
		}
		var name string
		if e.Link != nil {
			name = source.Locator.RelativePath
			if filepath.Join(root.Path, o.RelativeFolder) != source.Reference.Path || !slices.Contains(o.Alternates, name) {
				continue
			}
		} else {
			if o.Availability != "available" || len(o.Alternates) != 1 {
				continue
			}
			name = o.Alternates[0]
		}
		if !app.AcceptsFile(name) {
			continue
		}
		file := recentFileIdentity(root, o.RelativeFolder, o.FileIdentity, name)
		if file == "" || (e.Link != nil && projectconnection.AttachedFileStamp(source.Reference, name, o.FileIdentity, file) != stamp) {
			continue
		}
		w := recentHash(root.ID, stringInt(root.Revision), root.FileIdentity, o.FileIdentity, linkWitness)
		locs = append(locs, recentLocation{root, o.RelativeFolder, o.FileIdentity, name, file, w})
	}
	return locs, wsID
}

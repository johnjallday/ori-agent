package projectlibrary

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// reconcileResult is what one reconciliation did beyond the entries it
// wrote: relink conflicts it refused to guess at, and relinked entries that
// carry a workspace link (the caller logs those; nothing here touches the
// linked workspace).
type reconcileResult struct {
	RelinkConflicts int
	MovedLinked     []string
}

// reconcileCandidates mutates only the caller's scratch document. Callers
// publish it only after the entire result and current grant pass validation.
// Metadata fields and historical observations are never reconstructed from
// filesystem names or silently moved onto a same-named replacement: a moved
// folder keeps its record only through a relink match (relinkSources), which
// needs the same folder identity, the same format and a shared project-file
// name, and never a guess between several.
func reconcileCandidates(doc *Document, scan Scan, observed Discovery, root Root, store workspace.Store, scope Scope) (reconcileResult, error) {
	return reconcileCandidatesSplitting(doc, scan, observed, root, store, scope, nil)
}

// reconcileCandidatesSplitting is reconcileCandidates with the owner's
// confirmed split, if any (side-by-side-songs 16 to 25): applied first, in this
// same scratch document, and only by a complete listing. A refused split
// returns ErrSplitChanged and the caller keeps nothing.
func reconcileCandidatesSplitting(doc *Document, scan Scan, observed Discovery, root Root, store workspace.Store, scope Scope, consent *splitConsent) (reconcileResult, error) {
	var result reconcileResult
	if doc == nil || store == nil || observed.RootID != scan.RootID || observed.Scope != scan.Scope ||
		observed.StartedAt.IsZero() || len(observed.Candidates) > maxEntries {
		return result, ErrCorrupt
	}
	seen := map[string]bool{}
	for _, candidate := range observed.Candidates {
		if !validRelative(candidate.RelativeFolder) || candidate.FileIdentity == "" ||
			!validText(candidate.FileIdentity, 160) ||
			(scan.Scope != "" && candidate.RelativeFolder != scan.Scope &&
				!strings.HasPrefix(candidate.RelativeFolder, scan.Scope+string(filepath.Separator))) ||
			!folderdigest.KnownProjectFormat(candidate.Format) ||
			seen[candidate.RelativeFolder] || len(candidate.Alternates) > 64 {
			return result, ErrCorrupt
		}
		seen[candidate.RelativeFolder] = true
		name := filepath.Base(candidate.RelativeFolder)
		if candidate.RelativeFolder == "" {
			name = filepath.Base(root.Path)
		}
		if name == "" || !validText(name, 160) {
			return result, ErrLimit // never truncate/guess a different project name
		}
		for _, alternate := range candidate.Alternates {
			if alternate == "" || filepath.Base(alternate) != alternate || !validText(alternate, 240) {
				return result, ErrCorrupt
			}
		}
		if candidate.Project != nil || len(candidate.Projects) > 64 {
			return result, ErrCorrupt
		}
		seenProjects := map[string]bool{}
		for _, project := range candidate.Projects {
			if project.Name == "" || filepath.Base(project.Name) != project.Name || !validText(project.Name, 240) ||
				!folderdigest.IsProjectBundle(project.Name) || seenProjects[project.Name] ||
				project.Identity == "" || !validText(project.Identity, 160) {
				return result, ErrCorrupt
			}
			if _, bundle, ok := folderdigest.ProjectFormatFileType(project.Format); !ok || !bundle {
				return result, ErrCorrupt
			}
			seenProjects[project.Name] = true
		}
		// A candidate that moved or was replaced after the scan cannot become
		// an association even if its former name still appears in the result.
		if !directoryMatches(root, candidate.RelativeFolder, candidate.FileIdentity) {
			return result, ErrUnavailable
		}
	}
	// A confirmed split turns its rows into their songs' starting point first.
	// A partial listing splits nothing (25): the rows stay as they are.
	var splitTags map[string][]string
	if consent != nil && observed.PartialReason == "" {
		var err error
		if splitTags, err = applySplits(doc, root, observed.Candidates, consent); err != nil {
			return result, err
		}
	}
	// The songs this listing found: a folder is one song, except where its
	// project folders are songs of their own (side-by-side-songs). That shape
	// is the Base's record's to decide, never the walk's.
	observed.Candidates = songCandidates(*doc, root, observed.Candidates)
	if len(observed.Candidates) > maxEntries {
		return result, ErrLimit
	}
	// Read Home membership once, not for every discovered folder. The exact
	// child link is still rechecked when a link-only entry could be adopted.
	var linkedState *workspace.AssistantProgramState
	for _, entry := range doc.Entries {
		if entry.Link == nil || len(entry.Observations) != 0 {
			continue
		}
		home, err := store.Get(scope.HomeID)
		if err != nil || home == nil {
			return result, ErrConflict
		}
		linkedState = home.GetAssistantProgramState()
		key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID,
			PluginID: scope.ProviderID, ProgramID: scope.ProgramID}
		if linkedState == nil || linkedState.Key.Normalize() != key.Normalize() {
			return result, ErrConflict
		}
		break
	}
	// Every song this scan saw, before any entry is written: a relink may only
	// take a prior observation this scan did not see again.
	observedKeys := map[string]bool{}
	for _, candidate := range observed.Candidates {
		observedKeys[candidate.observation(root, scan, observed).placeKey()] = true
	}
	relinks := planRelinks(*doc, scan, observed, root, observedKeys)
	result.RelinkConflicts = relinks.conflicts
	var created []int
	for index, candidate := range observed.Candidates {
		observation := candidate.observation(root, scan, observed)
		entryIndex, observationIndex, err := findExactObservation(*doc, observation)
		if err != nil {
			return result, err
		}
		if entryIndex >= 0 {
			prior := doc.Entries[entryIndex].Observations[observationIndex]
			if doc.Entries[entryIndex].Link == nil && prior.Project == nil && len(candidate.sideBySideProjects()) > 0 &&
				slices.ContainsFunc(prior.Alternates, folderdigest.IsProjectBundle) {
				// A row that listed a project folder and whose folder now holds
				// several side by side keeps the project files it listed until its
				// review splits it (side-by-side-songs 20, 22): a row that held one
				// project folder is still known as that project's row when the
				// review comes. Everything else is the listing's, as for any song.
				observation.Format, observation.Alternates = prior.Format, prior.Alternates
			} else {
				// Facts stay only while the file that dates the song is the very
				// file they were read from; otherwise the fact pass reads it again.
				keepFacts(&observation, prior, candidate)
			}
			doc.Entries[entryIndex].Observations[observationIndex] = observation
			doc.Entries[entryIndex].Revision++
			continue
		}
		entryIndex, err = findOverlappingObservation(*doc, root, observation)
		if err != nil {
			return result, err
		}
		if entryIndex < 0 {
			entryIndex, err = findExactLinkedEntry(*doc, root, candidate, store, scope, linkedState)
			if err != nil {
				return result, err
			}
		}
		if entryIndex >= 0 {
			if len(doc.Entries[entryIndex].Observations) >= maxRoots {
				return result, ErrLimit
			}
			doc.Entries[entryIndex].Observations = append(doc.Entries[entryIndex].Observations, observation)
			doc.Entries[entryIndex].Revision++
			continue
		}
		if source, ok := relinks.byCandidate[index]; ok {
			// The song moved: its entry keeps its ID, fields, link and history;
			// only the observation follows the folder (FR8). Writing it in place
			// also keeps the unavailable pass below from marking it.
			entry := &doc.Entries[source.entry]
			prior := entry.Observations[source.observation]
			keepFacts(&observation, prior, candidate)
			observation.MovedFrom = &MovedFrom{RootID: prior.RootID, RelativeFolder: prior.RelativeFolder, ScanID: scan.ID}
			entry.Observations[source.observation] = observation
			entry.Revision++
			if entry.Link != nil {
				result.MovedLinked = append(result.MovedLinked, entry.ID)
			}
			continue
		}
		if len(doc.Entries) >= maxEntries {
			return result, ErrLimit
		}
		doc.Entries = append(doc.Entries, Entry{ID: newID(), Revision: 1,
			Observations: []Observation{observation}})
		created = append(created, len(doc.Entries)-1)
	}
	carrySplitTags(doc, created, splitTags, consent)
	// A partial scan has not covered every prior observation. Even an empty
	// partial result may not erase or mark any unvisited project as missing.
	if observed.PartialReason != "" {
		return result, nil
	}
	for i := range doc.Entries {
		for j := range doc.Entries[i].Observations {
			prior := &doc.Entries[i].Observations[j]
			if prior.RootID != root.ID || !scan.covers(prior.RelativeFolder) || observedKeys[prior.placeKey()] {
				continue
			}
			if prior.Availability != "unavailable" {
				prior.Availability = "unavailable"
				prior.LastCheckedAt = observed.StartedAt
				doc.Entries[i].Revision++
			}
		}
	}
	return result, nil
}

// observation is what one listed song records: where it was listed, its
// format and files, and when.
func (c Candidate) observation(root Root, scan Scan, observed Discovery) Observation {
	observation := Observation{RootID: root.ID, RelativeFolder: c.RelativeFolder,
		FileIdentity: c.FileIdentity, Format: c.Format,
		Alternates: append([]string(nil), c.Alternates...),
		ScanID:     scan.ID, ScannedAt: observed.StartedAt, LastCheckedAt: observed.StartedAt,
		FileModifiedAt: c.FileModifiedAt.UTC(), Availability: "available"}
	if c.Project != nil {
		project := *c.Project
		observation.Project = &project
		return observation
	}
	if c.Ambiguous {
		observation.Availability, observation.MixedFormats = "ambiguous", true
	}
	return observation
}

// songCandidates turns a listing's folder candidates into the songs it found.
// A folder is one song, as before, unless its project folders are songs of
// their own (side-by-side-songs requirements 1 and 6):
//   - a folder the Base already lists as one song stays one song: one on the
//     map keeps its shape (6.1), and one that is not is replaced only through
//     its own review, never by a scan alone (22);
//   - otherwise its project folders are songs of their own when two or more
//     of one app sit side by side, when the Base already lists a project
//     folder there as its own song (the last one left stays so, 6.2), or when
//     one of them is a song of its own that moved here.
//
// Files beside the project folders belong to no song (8); a project file of
// another app saved beside songs of their own does not turn them back into
// one folder song.
func songCandidates(doc Document, root Root, folders []Candidate) []Candidate {
	folderSong, projectSongs, knownProjects := map[string]bool{}, map[string]bool{}, map[string]bool{}
	// Folder songs by folder identity: one moved or renamed is still the row the
	// Base holds, carried by today's relink rule, never split by a scan.
	folderRows := map[string][]Observation{}
	for _, entry := range doc.Entries {
		for _, observed := range entry.Observations {
			if observed.Project != nil {
				knownProjects[observed.Format+"\x00"+observed.Project.Identity] = true
			} else {
				folderRows[observed.FileIdentity] = append(folderRows[observed.FileIdentity], observed)
			}
			if observed.RootID != root.ID {
				continue
			}
			folder := observed.RelativeFolder + "\x00" + observed.FileIdentity
			if observed.Project != nil {
				projectSongs[folder] = true
			} else {
				folderSong[folder] = true
			}
		}
	}
	songs := make([]Candidate, 0, len(folders))
	for _, candidate := range folders {
		folder := candidate.RelativeFolder + "\x00" + candidate.FileIdentity
		moved := slices.ContainsFunc(folderRows[candidate.FileIdentity], func(prior Observation) bool {
			return prior.Format == candidate.Format && sharesName(prior.Alternates, candidate.Alternates)
		})
		split := false
		if len(candidate.Projects) > 0 && !folderSong[folder] && !moved {
			split = len(candidate.sideBySideProjects()) > 0 || projectSongs[folder]
			for _, project := range candidate.Projects {
				split = split || knownProjects[project.Format+"\x00"+project.Identity]
			}
		}
		if !split {
			songs = append(songs, candidate)
			continue
		}
		for _, project := range candidate.Projects {
			songs = append(songs, candidate.projectCandidate(project))
		}
	}
	return songs
}

// keepFacts carries a prior observation's facts over to the one a listing just
// made of the same folder, file by file: each stays only while its file is the
// very file it was read from. A file that now dates the song takes the numbers
// held for it as another file, and the reverse; names stay with the file they
// were read from only while it dates the song, since no other file keeps them.
func keepFacts(observation *Observation, prior Observation, candidate Candidate) {
	dated := candidate.DatedFile
	if dated != nil && !factsFile(candidate.Format, dated.File) {
		dated = nil
	}
	if dated != nil {
		switch {
		case prior.Facts != nil && prior.Facts.ReadFrom.sameFile(*dated):
			observation.Facts = prior.Facts.clone()
		default:
			// Read before as one of the song's other files: the numbers are this
			// file's, and its names are read when a consent covers them.
			for _, other := range prior.OtherFacts {
				if other.ReadFrom.sameFile(*dated) {
					observation.Facts = &ObservedFacts{SongFacts: other.SongFacts, NotRead: other.NotRead, ReadFrom: other.ReadFrom}
					break
				}
			}
		}
	}
	for _, file := range candidate.Files {
		if len(observation.OtherFacts) >= maxOtherFileFacts {
			break
		}
		if (dated != nil && file.File == dated.File) || !factsFile(candidate.Format, file.File) {
			continue
		}
		if prior.Facts != nil && prior.Facts.ReadFrom.sameFile(file) {
			observation.OtherFacts = append(observation.OtherFacts,
				FileFacts{SongFacts: prior.Facts.SongFacts, NotRead: prior.Facts.NotRead, ReadFrom: prior.Facts.ReadFrom})
			continue
		}
		for _, other := range prior.OtherFacts {
			if other.ReadFrom.sameFile(file) {
				observation.OtherFacts = append(observation.OtherFacts, other)
				break
			}
		}
	}
}

type observationRef struct{ entry, observation int }

// relinkPlan maps a candidate (by index in the scan result) to the one prior
// observation it moved from, and counts candidates left alone because more
// than one prior, or a prior claimed by more than one candidate, qualified.
type relinkPlan struct {
	byCandidate map[int]observationRef
	conflicts   int
}

// planRelinks decides every relink of one scan before any entry is written,
// so the outcome does not depend on candidate order. A candidate that the
// exact match, the overlapping-root match or the exact-link adoption claims
// never reaches its relink, as before.
func planRelinks(doc Document, scan Scan, observed Discovery, root Root, observedKeys map[string]bool) relinkPlan {
	plan := relinkPlan{byCandidate: map[int]observationRef{}}
	sources := map[int][]observationRef{}
	claims := map[observationRef][]int{}
	for index, candidate := range observed.Candidates {
		probe := Observation{RootID: root.ID, RelativeFolder: candidate.RelativeFolder, FileIdentity: candidate.FileIdentity,
			Project: candidate.Project}
		if entryIndex, _, err := findExactObservation(doc, probe); err != nil || entryIndex >= 0 {
			continue
		}
		for _, ref := range relinkSources(doc, scan, observed, root, candidate, observedKeys) {
			sources[index] = append(sources[index], ref)
			claims[ref] = append(claims[ref], index)
		}
	}
	for index, refs := range sources {
		if len(refs) == 1 && len(claims[refs[0]]) == 1 {
			plan.byCandidate[index] = refs[0]
			continue
		}
		plan.conflicts++
	}
	return plan
}

// relinkSources lists the prior observations a candidate may have moved from
// (FR7, FR13). All of these must hold:
//   - the same folder identity, the same format and at least one project-file
//     name in common: identity numbers are reused after a delete (Linux), and
//     people reuse names, so neither is enough alone;
//   - a different place (root or folder) under a root that is still connected:
//     a disconnected root is never a relink source;
//   - the prior is gone from its place: already unavailable, about to be
//     marked unavailable by this complete scan, or no longer that folder on
//     disk;
//   - a move into another root needs an entry with no observation there yet
//     (one observation per root).
func relinkSources(doc Document, scan Scan, observed Discovery, root Root, candidate Candidate, observedKeys map[string]bool) []observationRef {
	var refs []observationRef
	complete := observed.PartialReason == ""
	for i, entry := range doc.Entries {
		for j, prior := range entry.Observations {
			// A side-by-side song is its project folder: it moves only as that
			// project folder (its identity), and a folder song only as a folder.
			if (prior.Project == nil) != (candidate.Project == nil) {
				continue
			}
			if candidate.Project != nil {
				if prior.Project.Identity != candidate.Project.Identity || prior.Format != candidate.Format ||
					prior.Project.Name != candidate.Project.Name ||
					(prior.RootID == root.ID && prior.RelativeFolder == candidate.RelativeFolder) {
					continue
				}
			} else if prior.FileIdentity != candidate.FileIdentity || prior.Format != candidate.Format ||
				!sharesName(prior.Alternates, candidate.Alternates) ||
				(prior.RootID == root.ID && prior.RelativeFolder == candidate.RelativeFolder) {
				continue
			}
			source, connected := connectedRoot(doc, prior.RootID)
			if !connected {
				continue
			}
			if prior.RootID != root.ID && observationFor(entry, root.ID) != nil {
				continue
			}
			gone := prior.Availability == "unavailable" ||
				(prior.RootID == root.ID && complete && scan.covers(prior.RelativeFolder) &&
					!observedKeys[prior.placeKey()]) ||
				!directoryMatches(source, prior.RelativeFolder, prior.FileIdentity) ||
				(prior.Project != nil && !projectFolderMatches(source, prior.RelativeFolder, prior.FileIdentity, *prior.Project))
			if gone {
				refs = append(refs, observationRef{entry: i, observation: j})
			}
		}
	}
	return refs
}

func sharesName(a, b []string) bool {
	for _, left := range a {
		for _, right := range b {
			if left == right {
				return true
			}
		}
	}
	return false
}

func connectedRoot(doc Document, rootID string) (Root, bool) {
	for _, root := range doc.Roots {
		if root.ID == rootID {
			return root, root.RevokedAt == nil
		}
	}
	return Root{}, false
}

func scanCoversFolder(scanScope, relative string) bool {
	if scanScope == "" {
		return relative == "" || !strings.ContainsRune(relative, filepath.Separator)
	}
	if relative == scanScope {
		return true
	}
	prefix := scanScope + string(filepath.Separator)
	if !strings.HasPrefix(relative, prefix) {
		return false
	}
	return !strings.ContainsRune(strings.TrimPrefix(relative, prefix), filepath.Separator)
}

func findExactObservation(doc Document, candidate Observation) (int, int, error) {
	foundEntry, foundObservation := -1, -1
	key := candidate.placeKey()
	for i, entry := range doc.Entries {
		for j, prior := range entry.Observations {
			if prior.placeKey() == key {
				if foundEntry >= 0 {
					return -1, -1, ErrConflict
				}
				foundEntry, foundObservation = i, j
			}
		}
	}
	return foundEntry, foundObservation, nil
}

func findOverlappingObservation(doc Document, root Root, candidate Observation) (int, error) {
	newPath := filepath.Join(root.Path, candidate.RelativeFolder)
	found := -1
	for i, entry := range doc.Entries {
		for _, prior := range entry.Observations {
			if prior.RootID == root.ID || prior.FileIdentity != candidate.FileIdentity ||
				(prior.Availability != "available" && prior.Availability != "ambiguous") ||
				(prior.Project == nil) != (candidate.Project == nil) ||
				(prior.Project != nil && *prior.Project != *candidate.Project) {
				continue
			}
			for _, otherRoot := range doc.Roots {
				if otherRoot.ID == prior.RootID && otherRoot.RevokedAt == nil &&
					filepath.Join(otherRoot.Path, prior.RelativeFolder) == newPath &&
					directoryMatches(otherRoot, prior.RelativeFolder, candidate.FileIdentity) {
					if found >= 0 && found != i {
						return -1, ErrConflict
					}
					found = i
				}
			}
		}
	}
	return found, nil
}

func findExactLinkedEntry(doc Document, root Root, candidate Candidate, store workspace.Store,
	scope Scope, state *workspace.AssistantProgramState) (int, error) {
	if state == nil {
		return -1, nil
	}
	selectedPath := filepath.Join(root.Path, candidate.RelativeFolder)
	if candidate.Project != nil {
		selectedPath = filepath.Join(selectedPath, candidate.Project.Name)
	}
	found := -1
	key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID, PluginID: scope.ProviderID, ProgramID: scope.ProgramID}
	for i, entry := range doc.Entries {
		if entry.Link == nil || len(entry.Observations) != 0 {
			continue
		}
		listed := false
		for _, id := range state.LinkedProjectIDs {
			listed = listed || id == entry.Link.WorkspaceID
		}
		if !listed || entry.Link.LinkID != workspace.AssistantProjectLinkID(scope.HomeID, entry.Link.WorkspaceID) {
			return -1, ErrConflict
		}
		child, err := store.Get(entry.Link.WorkspaceID)
		if err != nil || child == nil || child.Status == workspace.StatusTrashed || child.Status == workspace.StatusMissing ||
			(workspace.AssistantProgramKey{OwnerUserID: child.OwnerUserID}).Normalize().OwnerUserID != scope.OwnerUserID {
			return -1, ErrConflict
		}
		link := child.GetAssistantProjectLink()
		if link == nil || link.ID != entry.Link.LinkID || link.StationWorkspaceID != scope.HomeID ||
			link.Key.Normalize() != key.Normalize() || link.StateRevision != entry.Link.Revision {
			return -1, ErrConflict
		}
		locator, err := workspace.GetProjectEntryLocator(child.SharedData)
		if err != nil {
			return -1, ErrConflict
		}
		if locator == nil || locator.Kind != workspace.ProjectEntryDirectoryReference {
			continue
		}
		reference, err := child.GetDirectoryReference(locator.DirectoryReferenceID)
		if err != nil || reference == nil {
			return -1, ErrConflict
		}
		canonical, err := filepath.EvalSymlinks(reference.Path)
		if err != nil || filepath.Clean(canonical) != selectedPath {
			continue
		}
		// A side-by-side song's workspace holds its project folder itself.
		selected, folderEntry := locator.RelativePath, false
		if candidate.Project != nil {
			selected, folderEntry = candidate.Project.Name, true
		}
		entrySelected := locator.IsReference() == (candidate.Project != nil)
		if entrySelected {
			entrySelected = false
			for _, alternative := range candidate.Alternates {
				entrySelected = entrySelected || alternative == selected
			}
		}
		selectedMarker, markerOK := folderdigest.MatchMarker(selected, folderEntry)
		if !entrySelected || !markerOK || selectedMarker.ProjectFormat != candidate.Format ||
			!directoryMatches(root, candidate.RelativeFolder, candidate.FileIdentity) ||
			(candidate.Project != nil && !projectFolderMatches(root, candidate.RelativeFolder, candidate.FileIdentity, *candidate.Project)) {
			return -1, ErrConflict
		}
		if found >= 0 {
			return -1, ErrConflict
		}
		found = i
	}
	return found, nil
}

// cloneEntries is the isolation boundary between fallible reconciliation and
// a completed Home transaction: a rejected candidate must not leave partial
// observational changes on a failure receipt.
func cloneEntries(entries []Entry) ([]Entry, error) {
	encoded, err := json.Marshal(entries)
	if err != nil {
		return nil, ErrCorrupt
	}
	var cloned []Entry
	if err := json.Unmarshal(encoded, &cloned); err != nil {
		return nil, ErrCorrupt
	}
	return cloned, nil
}

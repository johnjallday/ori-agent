package projectlibrary

import (
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// LibraryDigest is the deterministic, model-free result of the most recent
// complete or partial scan. It is data, not a proposal: it grants nothing
// and a newer completed scan replaces it. It holds opaque IDs and counts
// only; the shelf derives a display name from the owner-only roots list.
type LibraryDigest struct {
	ScanID            string    `json:"scan_id"`
	RootID            string    `json:"root_id"`
	ScannedAt         time.Time `json:"scanned_at"`
	Coverage          string    `json:"coverage"`
	Projects          int       `json:"projects"`
	New               int       `json:"new"`
	Updated           int       `json:"updated"`
	Unavailable       int       `json:"unavailable"`
	UnsupportedFormat int       `json:"unsupported_format"`
	Activatable       int       `json:"activatable"`
	// Connected counts songs found by this scan that already have an exact
	// project link; they are neither "can be set up" nor "unsupported". A digest
	// stored before this field existed reads as zero, which stays valid.
	Connected int `json:"connected,omitempty"`
	// NeedsFileChoice is the part of Activatable whose folder holds several
	// candidate project files, so setup requires an explicit file choice. It is
	// never a guess about which file is authoritative.
	NeedsFileChoice int `json:"needs_file_choice,omitempty"`
	// SetupNote explains why Activatable and UnsupportedFormat are zero
	// without implying the entries are unusable.
	SetupNote string `json:"setup_note,omitempty"`
	// Moved counts songs this scan found at a new folder and relinked to
	// their existing record (library-upkeep FR8); they are part of Projects,
	// never New or Updated. RelinkConflicts counts folders that matched more
	// than one prior record (or one record matched by several folders), so
	// nothing was relinked for them. Older digests read both as zero.
	Moved           int `json:"moved,omitempty"`
	RelinkConflicts int `json:"relink_conflicts,omitempty"`
	// LeftOut counts the candidates this scan found that the Home's readings
	// left out then. They are in none of the other counts.
	LeftOut int `json:"left_out,omitempty"`
}

// NewSongs are the songs the digest's scan created, kept beside the digest on
// a Base whose package declares a tags field (lead-brings-up-tags): the lead's
// suggestions list says how many of them still have no tags, and the tagging
// round can start with them. Opaque entry IDs only, never a name or a path;
// never presented and never in a prompt. A newer scan replaces it with the
// digest (nil when that scan created none). Like the fields added since #981,
// an older Ori refuses a library that holds it.
type NewSongs struct {
	ScanID  string   `json:"scan_id"`
	Entries []string `json:"entries"`
}

func (n *NewSongs) valid(digest *LibraryDigest) bool {
	if n == nil {
		return true
	}
	if digest == nil || n.ScanID != digest.ScanID || len(n.Entries) == 0 || len(n.Entries) != digest.New {
		return false
	}
	seen := make(map[string]bool, len(n.Entries))
	for _, id := range n.Entries {
		if id == "" || !validText(id, 160) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

// Setup notes. They name a missing piece of host evidence, never a remedy
// the digest could perform.
const (
	setupNoteUnchecked               = "setup_check_unavailable"
	setupNoteHomeProviderUnavailable = "home_provider_unavailable"
	setupNoteProjectProviderMissing  = "project_provider_unavailable"
	setupNoteProviderAmbiguous       = "provider_ambiguous"
)

func (d LibraryDigest) valid(scans []Scan) bool {
	if d.ScanID == "" || !validText(d.ScanID, 160) || d.RootID == "" || !validText(d.RootID, 160) ||
		d.ScannedAt.IsZero() || (d.Coverage != "complete" && d.Coverage != "partial") {
		return false
	}
	for _, count := range []int{d.Projects, d.New, d.Updated, d.Unavailable, d.UnsupportedFormat, d.Activatable,
		d.Connected, d.NeedsFileChoice, d.Moved, d.RelinkConflicts, d.LeftOut} {
		if count < 0 || count > maxEntries {
			return false
		}
	}
	if d.New > d.Projects || d.Updated > d.Projects || d.Connected+d.Activatable+d.UnsupportedFormat > d.Projects ||
		d.NeedsFileChoice > d.Activatable || d.Moved > d.Projects || d.New+d.Updated+d.Moved > d.Projects {
		return false
	}
	switch d.SetupNote {
	case "":
	case setupNoteUnchecked, setupNoteHomeProviderUnavailable, setupNoteProjectProviderMissing, setupNoteProviderAmbiguous:
		if d.Activatable != 0 || d.UnsupportedFormat != 0 {
			return false
		}
	default:
		return false
	}
	for _, scan := range scans {
		if scan.ID == d.ScanID {
			return scan.RootID == d.RootID && scan.Status == d.Coverage
		}
	}
	return false
}

// setupEvidence is the persisted-state half of activation eligibility: the
// file types the Base's compatible installed teams attach, with how many teams
// open each, or why none applies. It reads no folder, project file or folder
// owner, so a setup review must still repeat every check before anything is
// created.
type setupEvidence struct {
	fileTypes map[string]int // ".ext", lower case -> how many teams open it
	note      string
}

// songFit is how one song's project files meet the Base's teams.
type songFit int

const (
	fitNone songFit = iota // no team opens them: an unsupported format
	fitOne                 // exactly one team does: the song can go on the map
	// fitHeld is neither: two teams open them, or several project folders of
	// one app sit side by side (plain-song-team R10, R41).
	fitHeld
)

func (s *Store) setupEvidence(scope Scope, state *workspace.AssistantProgramState, installed []plugin.InstalledPlugin, listErr error) setupEvidence {
	if s == nil || s.installed == nil || state == nil {
		return setupEvidence{note: setupNoteUnchecked}
	}
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	if errors.Is(listErr, ErrUnavailable) {
		return setupEvidence{note: setupNoteUnchecked}
	}
	if listErr != nil || owner == nil || !plugin.IndependentHomeProviderEvidenceAvailable(installed, owner) {
		return setupEvidence{note: setupNoteHomeProviderUnavailable}
	}
	teams := compatibleProjectTeams(installed, owner, scope)
	if len(teams) == 0 {
		return setupEvidence{note: setupNoteProjectProviderMissing}
	}
	fileTypes := map[string]int{}
	for _, team := range teams {
		for _, ext := range team.blueprint.Template.ProjectConnection.AttachExisting.EntryExtensions {
			fileTypes[strings.ToLower(ext)]++
		}
	}
	// Each song is counted by its own team. Only when every file type any team
	// opens is claimed twice does the Base as a whole need review, as it did
	// whenever two teams fitted before songs were picked by file type.
	for _, teamsOpening := range fileTypes {
		if teamsOpening == 1 {
			return setupEvidence{fileTypes: fileTypes}
		}
	}
	return setupEvidence{note: setupNoteProviderAmbiguous}
}

// fit is how one song's project files (one format's, by discovery) meet the
// Base's teams.
func (e setupEvidence) fit(alternates []string) songFit {
	fit := fitNone
	for _, name := range alternates {
		ext := strings.ToLower(filepath.Ext(name))
		switch teams := e.fileTypes[ext]; {
		case teams == 0:
		case teams > 1:
			fit = fitHeld
		case folderdigest.IsProjectBundle(name) && sameFileTypeCount(alternates, ext) > 1:
			fit = fitHeld
		default:
			return fitOne
		}
	}
	return fit
}

func (e setupEvidence) supports(alternates []string) bool {
	return e.fit(alternates) == fitOne
}

func sameFileTypeCount(names []string, ext string) int {
	count := 0
	for _, name := range names {
		if strings.EqualFold(filepath.Ext(name), ext) {
			count++
		}
	}
	return count
}

// buildLibraryDigest compares the catalog before and after one scan's
// reconciliation. Every input is already persisted or about to be, in the
// same Home update; nothing here touches the filesystem.
func buildLibraryDigest(before, after []Entry, scan Scan, finishedAt time.Time, coverage string, evidence setupEvidence, readings readingIndex) LibraryDigest {
	digest, _ := buildLibraryDigestWithNew(before, after, scan, finishedAt, coverage, evidence, readings)
	return digest
}

// buildLibraryDigestWithNew is buildLibraryDigest with the IDs of the songs
// the scan created (those its New counts), in catalog order.
func buildLibraryDigestWithNew(before, after []Entry, scan Scan, finishedAt time.Time, coverage string, evidence setupEvidence, readings readingIndex) (LibraryDigest, []string) {
	var created []string
	digest := LibraryDigest{ScanID: scan.ID, RootID: scan.RootID, ScannedAt: finishedAt,
		Coverage: coverage, SetupNote: evidence.note}
	prior := make(map[string]Entry, len(before))
	for _, entry := range before {
		prior[entry.ID] = entry
	}
	for _, entry := range after {
		current := observationFor(entry, scan.RootID)
		if current == nil {
			continue
		}
		if readings.leftOut(entry) {
			if current.ScanID == scan.ID {
				digest.LeftOut++
			}
			continue
		}
		previousEntry, existed := prior[entry.ID]
		var previous *Observation
		if existed {
			previous = observationFor(previousEntry, scan.RootID)
		}
		if current.ScanID != scan.ID {
			if current.Availability == "unavailable" && previous != nil && previous.Availability != "unavailable" {
				digest.Unavailable++
			}
			continue
		}
		digest.Projects++
		switch {
		case !existed:
			digest.New++
			created = append(created, entry.ID)
		case current.MovedFrom != nil && current.MovedFrom.ScanID == scan.ID:
			digest.Moved++
		case previous == nil || observationChanged(*previous, *current):
			digest.Updated++
		}
		if entry.Link != nil {
			digest.Connected++
			continue
		}
		if evidence.note != "" ||
			(current.Availability != "available" && current.Availability != "ambiguous") {
			continue
		}
		switch evidence.fit(current.Alternates) {
		case fitOne:
			digest.Activatable++
			if current.Availability == "ambiguous" {
				digest.NeedsFileChoice++
			}
		case fitNone:
			digest.UnsupportedFormat++
		}
	}
	return digest, created
}

func observationFor(entry Entry, rootID string) *Observation {
	for i := range entry.Observations {
		if entry.Observations[i].RootID == rootID {
			return &entry.Observations[i]
		}
	}
	return nil
}

func observationChanged(before, after Observation) bool {
	return before.FileIdentity != after.FileIdentity || before.Format != after.Format ||
		before.Availability != after.Availability || !slices.Equal(before.Alternates, after.Alternates)
}

// publishScanCompleted runs only after the fenced Home write that recorded
// the digest succeeded. It never runs for a replayed commit or on a read.
func (s *Store) publishScanCompleted(scope Scope, digest LibraryDigest) {
	if s == nil || s.events == nil {
		return
	}
	payload := workspace.LibraryScanCompleted{HomeID: scope.HomeID, ScanID: digest.ScanID,
		RootID: digest.RootID, Coverage: digest.Coverage, Projects: digest.Projects, New: digest.New,
		Updated: digest.Updated, Unavailable: digest.Unavailable,
		UnsupportedFormat: digest.UnsupportedFormat, Activatable: digest.Activatable, Moved: digest.Moved}
	s.events.Publish(payload.Event("project_library"))
	logger.Info("Project library scan completed", logger.Fields{"home_id": scope.HomeID,
		"scan_id": digest.ScanID, "coverage": digest.Coverage, "projects": digest.Projects})
}

// LibrarySummary is the bounded owner-Home projection behind the map
// badge, the Action Center card and the shelf's digest line. Building it
// never scans, reads a folder or mutates the Home.
type LibrarySummary struct {
	Initialized bool  `json:"initialized"`
	Revision    int64 `json:"revision,omitempty"`
	// Kept is how many projects the Home keeps: every entry its readings do not
	// leave out (Document.KeptEntries), the set Files marks and an unfiltered
	// search counts. The Home's Songs button shows it.
	Kept int `json:"kept"`
	// Listed is the subset still visible in a linked folder, as on Overview.
	Listed         int            `json:"listed"`
	Digest         *LibraryDigest `json:"digest"`
	ReadyProposals int            `json:"ready_proposals"`
	// ProposalRun is the Manager review receipt for the digest's scan, if any:
	// the shelf shows its skipped reason or its source.
	ProposalRun *ProposalRun `json:"proposal_run,omitempty"`
	// LastCompleteScanAt is when the newest complete scan of a connected root
	// finished. The shelf's freshness line and the map badge's age read it; a
	// partial, failed or cancelled scan never moves it. Nil means no root has
	// a complete scan yet.
	LastCompleteScanAt *time.Time `json:"last_complete_scan_at,omitempty"`
	// ToSetUp counts the shelf's projects the installed tools could set up
	// now, across every connected root; NeedsFileChoice is the part of it
	// whose folder holds several project files. The digest says what the last
	// scan found with the tools installed at that moment; these say what the
	// projects sheet offers today, so the map's chip and badge agree with it
	// after a second folder joins the Home or tools are installed later. Nil
	// when the installed tools could not be checked.
	ToSetUp         *int `json:"to_set_up,omitempty"`
	NeedsFileChoice *int `json:"needs_file_choice,omitempty"`
	// Reading says whether the Home has anything to show in its readings; the
	// page reads them only then. Nil: none.
	Reading *ReadingSummary `json:"reading,omitempty"`
	// NewUntagged is how many of the songs the digest's scan created still have
	// no tags and were not passed in a tagging round (lead-brings-up-tags): the
	// lead's suggestions list, the map badge and the Action Center card say so.
	// Drawn on every read, never stored; a count, never a name. Zero on a Base
	// without a tags field, a read-only one, or one whose package is off.
	NewUntagged int `json:"new_untagged,omitempty"`
}

// newSongsToTag are the songs the current digest's scan created that the Home
// keeps, with no tags in fieldID and no pass (lead-brings-up-tags): the ones the
// lead's suggestions list counts and a round opened from it puts first. None
// without a tags field, new songs, or a digest whose root is still connected.
func (d Document) newSongsToTag(state *workspace.AssistantProgramState, fieldID string) map[string]bool {
	if fieldID == "" || d.NewSongs == nil || d.Digest == nil || d.NewSongs.ScanID != d.Digest.ScanID ||
		!digestRootActive(d, state, d.Digest.RootID) {
		return nil
	}
	wanted := make(map[string]bool, len(d.NewSongs.Entries))
	for _, id := range d.NewSongs.Entries {
		wanted[id] = true
	}
	found := map[string]bool{}
	for _, entry := range d.KeptEntries() {
		if wanted[entry.ID] && entry.TagsPassedAt == nil && len(storedTagValues(entry, fieldID)) == 0 {
			found[entry.ID] = true
		}
	}
	return found
}

// ReadingSummary is the Home's readings as counts.
type ReadingSummary struct {
	// Waiting is how many linked folders have a review waiting for the owner.
	Waiting int `json:"waiting"`
	LeftOut int `json:"left_out"`
	// Uncovered is how many listed candidates no reading or choice reaches,
	// on a Home whose package declares a sheet: the list offers a read for
	// them. Asked is the owner's last asked read.
	Uncovered int           `json:"uncovered,omitempty"`
	Asked     *ReadingAsked `json:"asked,omitempty"`
}

// lastCompleteScanAt is the finish time of the newest complete scan whose root
// is still connected. A scan of a smaller folder counts: it completed.
func lastCompleteScanAt(doc Document, state *workspace.AssistantProgramState) *time.Time {
	var newest *time.Time
	for _, scan := range doc.Scans {
		if scan.Status != "complete" || scan.FinishedAt == nil || !digestRootActive(doc, state, scan.RootID) {
			continue
		}
		if newest == nil || scan.FinishedAt.After(*newest) {
			finished := *scan.FinishedAt
			newest = &finished
		}
	}
	return newest
}

// Summary returns zeros for an uninitialized Home. A digest whose root was
// disconnected since the scan is no longer current and is left out.
func (s *Store) Summary(scope Scope) (LibrarySummary, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		if errors.Is(err, ErrNotInitialized) {
			return LibrarySummary{}, nil
		}
		return LibrarySummary{}, err
	}
	summary := LibrarySummary{Initialized: true, Revision: doc.Revision, LastCompleteScanAt: lastCompleteScanAt(doc, state)}
	roots, _, inactive := libraryPlaces(doc, state)
	for _, entry := range doc.KeptEntries() {
		summary.Kept++
		if entry.onLiveRoot(roots, inactive) {
			summary.Listed++
		}
	}
	summary.Reading = doc.readingSummary()
	if s.HasSheet(scope) {
		if uncovered, asked := doc.uncoveredNow(state), s.lastAsked(doc); uncovered > 0 || asked != nil {
			if summary.Reading == nil {
				summary.Reading = &ReadingSummary{}
			}
			summary.Reading.Uncovered, summary.Reading.Asked = uncovered, asked
		}
	}
	if doc.Digest != nil && digestRootActive(doc, state, doc.Digest.RootID) {
		current := digestWithLinks(doc, digestWithReadings(doc, *doc.Digest))
		summary.Digest = &current
		if run, ok := findProposalRun(doc, current.ScanID); ok {
			presented := s.presentRun(run)
			summary.ProposalRun = &presented
		}
		if field := s.TagsField(scope); field != "" && doc.NewSongs != nil && s.writable(scope) {
			summary.NewUntagged = len(doc.newSongsToTag(state, field))
		}
	}
	for _, row := range s.managerProposalRows(scope, doc, state) {
		if row.Status == "ready" {
			summary.ReadyProposals++
		}
	}
	if s.installed != nil {
		installed, listErr := s.installed.List()
		if evidence := s.setupEvidence(scope, state, installed, listErr); evidence.note != setupNoteUnchecked {
			tally := countShelfSetup(doc, state, evidence, nil)
			summary.ToSetUp, summary.NeedsFileChoice = &tally.ready, &tally.choice
		}
	}
	return summary, nil
}

type shelfSetupTally struct {
	ready, choice, remainder int
	byRoot                   map[string]int
}

// countShelfSetup counts, from the stored entries alone, the projects without a
// link whose observation on a connected root is available (or ambiguous, a
// file choice) in a format the evidence's tools attach. It reads no folder;
// the sheet's per-project review repeats every check before anything is made.
func countShelfSetup(doc Document, state *workspace.AssistantProgramState, evidence setupEvidence, fedRoots map[string]string) shelfSetupTally {
	tally := shelfSetupTally{byRoot: map[string]int{}}
	if evidence.note != "" {
		return tally
	}
	for _, entry := range doc.KeptEntries() {
		if entry.Link != nil {
			continue
		}
		eligible, ambiguous, rootID := false, false, ""
		for _, obs := range entry.Observations {
			if !digestRootActive(doc, state, obs.RootID) ||
				(obs.Availability != "available" && obs.Availability != "ambiguous") || !evidence.supports(obs.Alternates) {
				continue
			}
			if !eligible {
				ambiguous = obs.Availability == "ambiguous"
			}
			eligible = true
			// Prefer the deepest fed root that actually observed this entry.
			if path := fedRoots[obs.RootID]; path != "" && (len(path) > len(fedRoots[rootID]) || (len(path) == len(fedRoots[rootID]) && obs.RootID < rootID)) {
				rootID = obs.RootID
			}
		}
		if eligible {
			tally.ready++
			if ambiguous {
				tally.choice++
			}
			if rootID != "" {
				tally.byRoot[rootID]++
			} else {
				tally.remainder++
			}
		}
	}
	return tally
}

// digestWithReadings presents a stored digest against the Home's readings as
// they are now: what was left out or put back since the scan leaves or rejoins
// its counts. The stored digest is never changed. What kind of find each such
// candidate was is not stored, so the parts are only kept within the new total.
func digestWithReadings(doc Document, digest LibraryDigest) LibraryDigest {
	index := doc.readingIndex()
	leftOut := 0
	if index.roots != nil {
		for _, entry := range doc.Entries {
			if current := observationFor(entry, digest.RootID); current != nil && current.ScanID == digest.ScanID && index.leftOut(entry) {
				leftOut++
			}
		}
	}
	if leftOut == digest.LeftOut {
		return digest
	}
	digest.Projects = min(max(0, digest.Projects-(leftOut-digest.LeftOut)), maxEntries)
	digest.LeftOut = leftOut
	digest.New = min(digest.New, digest.Projects)
	digest.Moved = min(digest.Moved, digest.Projects-digest.New)
	digest.Updated = min(digest.Updated, digest.Projects-digest.New-digest.Moved)
	digest.Connected = min(digest.Connected, digest.Projects)
	digest.Activatable = min(digest.Activatable, digest.Projects-digest.Connected)
	digest.UnsupportedFormat = min(digest.UnsupportedFormat, digest.Projects-digest.Connected-digest.Activatable)
	digest.NeedsFileChoice = min(digest.NeedsFileChoice, digest.Activatable)
	return digest
}

// digestWithLinks presents a stored digest against the Home's current links. A
// project set up since the scan is connected now, not activatable, so the map
// badge and the dashboard digest say what is left to do rather than what the
// scan saw (map-library-setup FR-18). The stored digest is never changed; a
// digest with no new links comes back as it is.
func digestWithLinks(doc Document, digest LibraryDigest) LibraryDigest {
	connected := 0
	for _, entry := range doc.Entries {
		if entry.Link == nil {
			continue
		}
		current := observationFor(entry, digest.RootID)
		if current == nil || current.ScanID != digest.ScanID {
			continue
		}
		connected++
	}
	delta := connected - digest.Connected
	if delta <= 0 {
		return digest
	}
	digest.Connected = connected
	digest.Activatable = max(0, digest.Activatable-delta)
	digest.NeedsFileChoice = min(digest.NeedsFileChoice, digest.Activatable)
	return digest
}

func digestRootActive(doc Document, state *workspace.AssistantProgramState, rootID string) bool {
	if state != nil && slices.Contains(state.ProjectLibraryInactiveRoots, rootID) {
		return false
	}
	for _, root := range doc.Roots {
		if root.ID == rootID {
			return root.RevokedAt == nil
		}
	}
	return false
}

package projectlibrary

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ScanReview authorizes exactly one bounded, metadata-only root scan. A new
// explicit review is required even when the same root was scanned before.
type ScanReview struct {
	Token               string `json:"token"`
	RootID              string `json:"root_id"`
	RootPath            string `json:"root_path"` // Authenticated human review only.
	Scope               string `json:"scope"`
	ScopeID             string `json:"scope_id,omitempty"`
	RelativeFolder      string `json:"relative_folder,omitempty"`
	MaxEntries          int    `json:"max_entries"`
	IncludesScan        bool   `json:"includes_scan"`
	InterruptsPriorScan bool   `json:"interrupts_prior_scan"`
	// ReadsSongFacts says the Home's song-details switch is on, so the scan also
	// reads each project's tempo, length and track count and, when the consent
	// covers them, its track names, markers and regions; Scope says which.
	ReadsSongFacts bool      `json:"reads_song_facts,omitempty"`
	ExpiresAt      time.Time `json:"expires_at"`
	Revision       int64     `json:"revision"`
	// Splits are the rows this scan would list as their songs, for the owner
	// to confirm first (side-by-side-songs 17, 18). The scan applies them only
	// when its commit says the owner confirmed this review.
	Splits []ScanSplit `json:"splits,omitempty"`
}

// What a scan review says the scan reads. It follows the Home's consent: the
// numbers only (the older folder card's), or the numbers and the names typed into
// each project (the folder agent's offer to learn the songs, and the switch).
const (
	ScanScopeNamesOnly   = "selected folder and immediate child names/project markers (no file contents)"
	ScanScopeSongDetails = "selected folder and immediate child names/project markers, and each project's tempo, length and track count (no other file contents)"
	ScanScopeSongNames   = "selected folder and immediate child names/project markers, and each project's tempo, length, track count, track names, markers and regions (no other file contents)"
)

func scanReadScope(consent *workspace.SongDetailsConsent) string {
	if consent.CoversNames() {
		return ScanScopeSongNames
	}
	if consent.Active() {
		return ScanScopeSongDetails
	}
	return ScanScopeNamesOnly
}

// TreeScanDisclosure describes the same review before the owner presses Find songs.
// Reading it is inert. Only the fresh review token can authorize a scan.
func TreeScanDisclosure(consent *workspace.SongDetailsConsent) (string, int) {
	return strings.Replace(scanReadScope(consent), "selected folder and immediate child", "selected folder and subfolders (up to "+strconv.Itoa(treeDepthLimit)+" levels; skips hidden folders, backups and links):", 1), scanEntryLimit
}

// ScanScopeKnown says a review's disclosed scope is one of the three the host
// words, and agrees with whether the scan reads song details.
func ScanScopeKnown(scope string, readsSongFacts bool) bool {
	if !readsSongFacts {
		return scope == ScanScopeNamesOnly
	}
	return scope == ScanScopeSongDetails || scope == ScanScopeSongNames
}

func scanDigest(scope Scope, root Root, expected int64, selected *ScanScope, tree bool) string {
	action := "scan_root:" + strconv.FormatInt(expected, 10)
	if tree {
		action += ":tree-v1"
	}
	if selected != nil {
		action += ":scope:" + selected.ID + ":" + selected.RelativeFolder + ":" + selected.FileIdentity
	}
	return rootDigest(scope, action, root.ID, root.FileIdentity, root.Revision)
}

func findScanScope(doc Document, rootID, scopeID string, rootRevision int64) (*ScanScope, bool) {
	if scopeID == "" {
		return nil, true
	}
	for _, scan := range doc.Scans {
		if scan.RootID != rootID || scan.RootRevision != rootRevision ||
			(scan.Status != "complete" && scan.Status != "partial") {
			continue
		}
		for _, known := range scan.KnownScopes {
			if known.ID == scopeID {
				copy := known
				return &copy, true
			}
		}
	}
	return nil, false
}

// ScanScopePage exposes only verified, previously observed folder names to an
// authenticated Home UI. It neither reads the filesystem nor grants a scan;
// every choice still requires a fresh reviewed scope ID at commit time.
type ScanScopeChoice struct {
	ID             string `json:"id"`
	RelativeFolder string `json:"relative_folder"`
}

type ScanScopePage struct {
	RootID     string            `json:"root_id"`
	Revision   int64             `json:"revision"`
	Total      int               `json:"total"`
	Rows       []ScanScopeChoice `json:"rows"`
	NextOffset int               `json:"next_offset"`
}

// ListScanScopes returns a revision-bound page of the latest known identity
// for each relative folder. Earlier observations stay in history but must not
// appear as a second choice when a later scan saw a replacement at that name.
func (r *Roots) ListScanScopes(scope Scope, rootID string, expected int64, offset int) (ScanScopePage, error) {
	if r == nil || r.library == nil || rootID == "" || offset < 0 || offset > maxScans*maxKnownScopes {
		return ScanScopePage{}, ErrLimit
	}
	doc, state, err := r.library.readSnapshot(scope)
	if err != nil {
		return ScanScopePage{}, err
	}
	if expected != doc.Revision {
		return ScanScopePage{}, ErrConflict
	}
	var root *Root
	for i := range doc.Roots {
		if doc.Roots[i].ID == rootID && doc.Roots[i].RevokedAt == nil {
			root = &doc.Roots[i]
			break
		}
	}
	if root == nil {
		return ScanScopePage{}, ErrUnavailable
	}
	for _, inactive := range state.ProjectLibraryInactiveRoots {
		if inactive == rootID {
			return ScanScopePage{}, ErrUnavailable
		}
	}
	seen := make(map[string]bool)
	choices := make([]ScanScopeChoice, 0)
	for i := len(doc.Scans) - 1; i >= 0; i-- {
		scan := doc.Scans[i]
		if scan.RootID != rootID || scan.RootRevision != root.Revision ||
			(scan.Status != "complete" && scan.Status != "partial") {
			continue
		}
		for _, known := range scan.KnownScopes {
			if !seen[known.RelativeFolder] {
				seen[known.RelativeFolder] = true
				choices = append(choices, ScanScopeChoice{ID: known.ID, RelativeFolder: known.RelativeFolder})
			}
		}
	}
	sort.Slice(choices, func(i, j int) bool { return choices[i].RelativeFolder < choices[j].RelativeFolder })
	page := ScanScopePage{RootID: rootID, Revision: doc.Revision, Total: len(choices), Rows: []ScanScopeChoice{}}
	if offset < len(choices) {
		end := offset + 20
		if end > len(choices) {
			end = len(choices)
		}
		page.Rows = append(page.Rows, choices[offset:end]...)
		if end < len(choices) {
			page.NextOffset = end
		}
	}
	return page, nil
}

func (r *Roots) ReviewScan(scope Scope, rootID string, expected int64) (ScanReview, error) {
	return r.reviewScan(scope, rootID, "", expected, false)
}

// ReviewTreeScan discloses a bounded, one-time listing of nested folders.
func (r *Roots) ReviewTreeScan(scope Scope, rootID string, expected int64) (ScanReview, error) {
	return r.reviewScan(scope, rootID, "", expected, true)
}

// ReviewScopedScan accepts only a durable server-issued scope ID from a prior
// explicitly reviewed scan, never a browser-supplied relative path.
func (r *Roots) ReviewScopedScan(scope Scope, rootID, scopeID string, expected int64) (ScanReview, error) {
	if scopeID == "" {
		return ScanReview{}, ErrConflict
	}
	return r.reviewScan(scope, rootID, scopeID, expected, false)
}

func (r *Roots) reviewScan(scope Scope, rootID, scopeID string, expected int64, tree bool) (ScanReview, error) {
	doc, err := r.writable(scope)
	if err != nil {
		return ScanReview{}, err
	}
	root, err := r.VerifyConnectedRoot(scope, rootID)
	if err != nil {
		return ScanReview{}, err
	}
	selected, found := findScanScope(doc, rootID, scopeID, root.Revision)
	if doc.Revision != expected || !found {
		return ScanReview{}, ErrConflict
	}
	interrupts := false
	for _, prior := range doc.Scans {
		interrupts = interrupts || (prior.RootID == rootID && prior.Status == "running")
	}
	providerRevision, err := r.currentProviderRevision(scope)
	if err != nil {
		return ScanReview{}, err
	}
	at := r.library.now().UTC()
	action := "scan_root"
	relative := ""
	if tree {
		action = "scan_tree"
	}
	if selected != nil {
		action = "scan_scope"
		relative = selected.RelativeFolder
	}
	// Rows the scan would list as their songs, read without writing anything,
	// so the owner sees them before anything is applied.
	plan := r.reviewSplitPlan(scope, doc, root, selected, tree)
	review := ReviewReceipt{Token: newID(), Action: action, Digest: scanDigest(scope, root, expected, selected, tree),
		Revision: expected + 1, ProviderRevision: providerRevision, ExpiresAt: at.Add(10 * time.Minute),
		SplitDigest: splitDigest(plan)}
	_, _, err = r.library.mutateWithPolicy(scope, expected,
		operation{key: review.Token, action: "review_scan", digest: review.Digest},
		func(state *workspace.AssistantProgramState) bool {
			return state.PluginAvailable && state.StateRevision == providerRevision
		}, func(current *Document) (string, error) {
			if len(current.Reviews) >= maxReviews {
				return "", ErrLimit
			}
			current.Reviews = append(current.Reviews, review)
			return review.Token, nil
		})
	if err != nil {
		return ScanReview{}, err
	}
	disclosed := ScanReview{Token: review.Token, RootID: rootID, RootPath: root.Path, ScopeID: scopeID,
		RelativeFolder: relative, Scope: ScanScopeNamesOnly,
		MaxEntries: scanEntryLimit, IncludesScan: true, InterruptsPriorScan: interrupts,
		ExpiresAt: review.ExpiresAt, Revision: review.Revision}
	_, state, err := r.library.readSnapshot(scope)
	if err != nil {
		return ScanReview{}, err
	}
	consent := state.GetSongDetailsConsent()
	disclosed.Scope, disclosed.ReadsSongFacts = scanReadScope(consent), consent.Active()
	if tree {
		disclosed.Scope, disclosed.MaxEntries = TreeScanDisclosure(consent)
	}
	if len(plan) > 0 {
		disclosed.Splits = splitReviews(doc, root, plan, r.library.TagsField(scope))
	}
	return disclosed, nil
}

// reviewSplitPlan is splitPlan for the coverage a scan of this kind will have.
func (r *Roots) reviewSplitPlan(scope Scope, doc Document, root Root, selected *ScanScope, tree bool) []splitPlanItem {
	probe := Scan{IncludeSubfolders: tree}
	if selected != nil {
		probe.Scope = selected.RelativeFolder
	}
	ctx, cancel := context.WithTimeout(context.Background(), r.budget())
	defer cancel()
	return r.splitPlan(ctx, scope, doc, root, probe.covers)
}

// CommitScan first records running+receipt in one Home update, then scans
// outside the workspace lock. A crash at either side of the scan leaves a
// visible running record, never a falsely complete inventory. A retry of the
// same operation key returns that record without silently scanning again.
func (r *Roots) CommitScan(ctx context.Context, scope Scope, rootID, token, key string) (Scan, bool, error) {
	return r.commitScan(ctx, scope, rootID, "", token, key, false, false)
}

func (r *Roots) CommitTreeScan(ctx context.Context, scope Scope, rootID, token, key string) (Scan, bool, error) {
	return r.commitScan(ctx, scope, rootID, "", token, key, true, false)
}

func (r *Roots) CommitScopedScan(ctx context.Context, scope Scope, rootID, scopeID, token, key string) (Scan, bool, error) {
	if scopeID == "" {
		return Scan{}, false, ErrConflict
	}
	return r.commitScan(ctx, scope, rootID, scopeID, token, key, false, false)
}

// CommitReviewedScan is the owner's commit of a scan review of either kind.
// applySplits says the owner confirmed the rows the review showed would become
// their songs: only then does the scan apply them, and only as reviewed.
// Without it a scan leaves such a row one row, as every scan a caller runs on
// its own does.
func (r *Roots) CommitReviewedScan(ctx context.Context, scope Scope, rootID, scopeID string, tree bool, token, key string, applySplits bool) (Scan, bool, error) {
	if tree && scopeID != "" {
		return Scan{}, false, ErrConflict
	}
	return r.commitScan(ctx, scope, rootID, scopeID, token, key, tree, applySplits)
}

func (r *Roots) commitScan(ctx context.Context, scope Scope, rootID, scopeID, token, key string, tree, applySplits bool) (Scan, bool, error) {
	doc, err := r.writable(scope)
	if err != nil {
		return Scan{}, false, err
	}
	action := "scan_root"
	if tree {
		action = "scan_tree"
	}
	if scopeID != "" {
		action = "scan_scope"
	}
	review, ok := findReview(doc, token, action)
	if !ok || key == "" || !validText(key, 160) {
		return Scan{}, false, ErrConflict
	}
	for _, op := range doc.Operations {
		if op.Key != key {
			continue
		}
		if op.Action != "scan_start" || op.Digest != review.Digest {
			return Scan{}, false, ErrConflict
		}
		for _, prior := range doc.Scans {
			if prior.ID == op.ConsequenceID && prior.RootID == rootID && prior.ScopeID == scopeID {
				return prior, true, nil
			}
		}
		return Scan{}, false, ErrCorrupt
	}
	if err := ctx.Err(); err != nil {
		return Scan{}, false, err
	}
	root, err := r.VerifyConnectedRoot(scope, rootID)
	if err != nil {
		return Scan{}, false, err
	}
	selected, found := findScanScope(doc, rootID, scopeID, root.Revision)
	if !found || review.ConsumedAt != nil ||
		!review.ExpiresAt.After(r.library.now().UTC()) || review.Revision != doc.Revision ||
		review.Digest != scanDigest(scope, root, review.Revision-1, selected, tree) {
		return Scan{}, false, ErrConflict
	}
	if selected != nil {
		if _, _, checkErr := r.readDirectoryWithIdentity(ctx, scope, rootID,
			selected.RelativeFolder, selected.FileIdentity, 1); checkErr != nil {
			return Scan{}, false, ErrUnavailable
		}
	}
	providerRevision, err := r.currentProviderRevision(scope)
	if err != nil || providerRevision != review.ProviderRevision {
		return Scan{}, false, ErrConflict
	}
	// A confirmed split applies exactly what its review showed: the rows and
	// folders are listed again now, and any change draws the review again.
	var consent *splitConsent
	if applySplits {
		if review.SplitDigest == "" {
			return Scan{}, false, ErrConflict
		}
		live := r.reviewSplitPlan(scope, doc, root, selected, tree)
		if splitDigest(live) != review.SplitDigest {
			return Scan{}, false, ErrSplitChanged
		}
		consent = &splitConsent{items: live, tagsField: r.library.TagsField(scope)}
	}
	scan := Scan{ID: newID(), IncludeSubfolders: tree, RootID: rootID, RootRevision: root.Revision,
		RootDigest:       rootDigest(scope, "scan_source", root.Path, root.FileIdentity, root.Revision),
		ProviderRevision: providerRevision, Status: "running", StartedAt: r.library.now().UTC()}
	if selected != nil {
		scan.Scope, scan.ScopeID, scan.ScopeIdentity = selected.RelativeFolder, selected.ID, selected.FileIdentity
	}
	op, replay, err := r.library.mutateWithPolicy(scope, doc.Revision,
		operation{key: key, action: "scan_start", digest: review.Digest},
		func(state *workspace.AssistantProgramState) bool {
			return state.PluginAvailable && state.StateRevision == providerRevision
		}, func(current *Document) (string, error) {
			if len(current.Scans) >= maxScans {
				return "", ErrLimit
			}
			if selected != nil {
				liveScope, found := findScanScope(*current, rootID, scopeID, root.Revision)
				if !found || liveScope == nil || *liveScope != *selected {
					return "", ErrConflict
				}
			}
			active := false
			for _, previous := range current.Scans {
				active = active || (previous.RootID == rootID && previous.Status == "running")
			}
			for i := range current.Reviews {
				item := &current.Reviews[i]
				if item.Token == token && item.Action == action && item.Digest == review.Digest &&
					item.Revision == current.Revision && item.ConsumedAt == nil && item.ExpiresAt.After(r.library.now().UTC()) {
					if !currentRootMatches(current, root) {
						return "", ErrConflict
					}
					if _, liveID, checkErr := r.pickedRoot(root.Path); checkErr != nil || liveID != root.FileIdentity {
						return "", ErrUnavailable
					}
					now := r.library.now().UTC()
					item.ConsumedAt = &now
					if active {
						for j := range current.Scans {
							if current.Scans[j].RootID == rootID && current.Scans[j].Status == "running" {
								current.Scans[j].Status = "interrupted"
								current.Scans[j].FinishedAt = &now
								current.Scans[j].PartialReason = "superseded_by_new_review"
							}
						}
					}
					current.Scans = append(current.Scans, scan)
					return scan.ID, nil
				}
			}
			return "", ErrConflict
		})
	if err != nil {
		return Scan{}, false, err
	}
	if replay {
		for _, prior := range doc.Scans {
			if prior.ID == op.ConsequenceID {
				return prior, true, nil
			}
		}
		return Scan{}, false, ErrConflict
	}
	var observed Discovery
	var scanErr error
	if tree {
		observed, scanErr = r.discoverTree(ctx, scope, root)
	} else if selected == nil {
		observed, scanErr = r.Discover(ctx, scope, rootID)
	} else {
		observed, scanErr = r.discoverAt(ctx, scope, root, selected.RelativeFolder, selected.FileIdentity)
	}
	status := "complete"
	reason := observed.PartialReason
	if scanErr != nil {
		status = "failed"
		reason = "root_unavailable"
		if errors.Is(scanErr, context.Canceled) || errors.Is(scanErr, context.DeadlineExceeded) {
			status, reason = "cancelled", "cancelled"
		}
	} else if reason != "" {
		status = "partial"
	}
	finished, completed, finishErr := r.recordScanFinish(scope, scan, observed, status, reason, consent)
	if finishErr != nil {
		// A failed finalization leaves a durable running/interrupted record;
		// never claim the client-visible result was persisted.
		return Scan{}, false, finishErr
	}
	if completed != nil {
		// The listing is saved, and nothing inside a file was read: that is a
		// fill's, which the Home's Manager or its owner asks for.
		r.announceScan(ctx, scope, *completed)
	}
	return finished, false, nil
}

func currentRootMatches(doc *Document, root Root) bool {
	for _, current := range doc.Roots {
		if current.ID == root.ID && current.RevokedAt == nil && current.Revision == root.Revision &&
			current.Path == root.Path && current.FileIdentity == root.FileIdentity {
			return true
		}
	}
	return false
}

// finishScan records a scan's outcome and publishes it when it completed.
func (r *Roots) finishScan(scope Scope, started Scan, observed Discovery, status, reason string) (Scan, error) {
	finished, completed, err := r.recordScanFinish(scope, started, observed, status, reason, nil)
	if err == nil && completed != nil {
		r.library.publishScanCompleted(scope, *completed)
	}
	return finished, err
}

// recordScanFinish is the fenced write that finishes a scan. It returns the
// digest to publish when this call recorded a complete or partial scan, and
// nil for a replay or any other outcome; it publishes nothing itself. With a
// confirmed split it applies that split in this same write, or nothing.
func (r *Roots) recordScanFinish(scope Scope, started Scan, observed Discovery, status, reason string, consent *splitConsent) (Scan, *LibraryDigest, error) {
	if status != "complete" && status != "partial" && status != "failed" && status != "cancelled" {
		return Scan{}, nil, ErrConflict
	}
	if status == "complete" || status == "partial" {
		if observed.RootID != started.RootID || observed.RootRevision != started.RootRevision ||
			observed.Scope != started.Scope || observed.EntriesSeen > scanEntryLimit || observed.EntriesSeen < 0 {
			return Scan{}, nil, ErrCorrupt
		}
	}
	payload, err := json.Marshal(observed)
	if err != nil {
		return Scan{}, nil, ErrCorrupt
	}
	digest := sha256.Sum256(payload)
	encodedDigest := hex.EncodeToString(digest[:])
	doc, err := r.library.Read(scope)
	if err != nil {
		return Scan{}, nil, err
	}
	// The digest's setup count needs the host's installed list. Read it
	// before taking the Home lock; the blueprint match itself is evaluated
	// against the Home state inside the update.
	var installed []plugin.InstalledPlugin
	var listErr error
	if r.library.installed != nil && (status == "complete" || status == "partial") {
		installed, listErr = r.library.installed.List()
	}
	// Whether the Base declares a tags field, read before the Home lock too:
	// only then does the digest keep its new songs' IDs.
	keepNew := (status == "complete" || status == "partial") && r.library.TagsField(scope) != ""
	// Finalizing a failed/interrupted scan must remain possible after provider
	// loss; check installed evidence inside the Home update before publishing
	// candidates, not against a snapshot captured ahead of the update.
	var finished Scan
	var completed *LibraryDigest
	var providerUnchanged bool
	var evidence setupEvidence
	var outcome reconcileResult
	_, replay, err := r.library.mutateWithHomePolicy(scope, doc.Revision,
		operation{key: started.ID + ":finish", action: "scan_finish", digest: encodedDigest},
		func(state *workspace.AssistantProgramState, home *workspace.Workspace) bool {
			providerUnchanged = state.StateRevision == started.ProviderRevision && r.library.providerWritable(scope, home)
			evidence = r.library.setupEvidence(scope, state, installed, listErr)
			return true // Record failure/cancellation even after provider loss.
		}, func(current *Document) (string, error) {
			completed = nil
			outcome = reconcileResult{}
			var before []Entry
			var scan *Scan
			for i := range current.Scans {
				if current.Scans[i].ID == started.ID && current.Scans[i].RootID == started.RootID &&
					current.Scans[i].Status == "running" {
					scan = &current.Scans[i]
					break
				}
			}
			var source *Root
			for i := range current.Roots {
				if current.Roots[i].ID == started.RootID {
					source = &current.Roots[i]
					break
				}
			}
			if scan == nil {
				// A newer explicitly reviewed scan may have marked this one
				// interrupted; late results must never overwrite its outcome.
				return "", ErrConflict
			}
			if status == "complete" || status == "partial" {
				switch {
				case source == nil || source.RevokedAt != nil || source.Revision != started.RootRevision ||
					rootDigest(scope, "scan_source", source.Path, source.FileIdentity, source.Revision) != started.RootDigest:
					status, reason = "failed", "root_changed_during_scan"
				case !providerUnchanged:
					status, reason = "failed", "provider_changed_during_scan"
				default:
					if !directoryMatches(*source, started.Scope, started.ScopeIdentity) {
						status, reason = "failed", "scope_unavailable_during_scan"
					} else {
						prepared := *scan
						if appendKnownScopes(&prepared, observed) {
							scan.SkippedOther++
							if status == "complete" {
								status, reason = "partial", "scope_limit_or_invalid"
							}
						}
						entries, cloneErr := cloneEntries(current.Entries)
						preparedDoc := *current
						if cloneErr == nil && consent != nil {
							// A split also writes the records that refer to a row:
							// they are prepared apart too, and kept only on success.
							cloneErr = cloneSplitRecords(&preparedDoc)
						}
						if cloneErr != nil {
							status, reason = "failed", "catalog_evidence_invalid_or_limit"
						} else {
							preparedDoc.Entries = entries
							covered := observed
							if status == "partial" {
								covered.PartialReason = reason
							}
							var splits *splitConsent
							if consent != nil {
								at := *consent
								at.at = r.library.now().UTC()
								splits = &at
							}
							reconciled, reconcileErr := reconcileCandidatesSplitting(&preparedDoc, started, covered, *source,
								r.library.workspaces, scope, splits)
							switch {
							case errors.Is(reconcileErr, ErrSplitChanged):
								status, reason = "failed", "split_changed"
							case reconcileErr != nil:
								status, reason = "failed", "catalog_evidence_invalid_or_limit"
							default:
								before = current.Entries
								current.Entries = preparedDoc.Entries
								if consent != nil {
									current.Sessions, current.Proposals = preparedDoc.Sessions, preparedDoc.Proposals
									current.Queue, current.QueueHistory = preparedDoc.Queue, preparedDoc.QueueHistory
									current.Collections, current.Arrangements = preparedDoc.Collections, preparedDoc.Arrangements
								}
								scan.KnownScopes = prepared.KnownScopes
								outcome = reconciled
							}
						}
					}
				}
			}
			now := r.library.now().UTC()
			scan.Status, scan.FinishedAt = status, &now
			scan.EntriesSeen, scan.SkippedLinks = observed.EntriesSeen, observed.SkippedLinks
			scan.SkippedOther += observed.SkippedOther
			scan.PartialReason, scan.ResultDigest = reason, encodedDigest
			finished = *scan
			if status == "complete" || status == "partial" {
				// Written in this same fenced update, so the digest can never
				// describe results the Home did not also record.
				digest, created := buildLibraryDigestWithNew(before, current.Entries, *scan, now, status, evidence, current.readingIndex())
				digest.RelinkConflicts = min(outcome.RelinkConflicts, maxEntries)
				current.Digest = &digest
				// The new songs go with the digest they belong to: a newer scan
				// replaces them, or clears them when it created none.
				current.NewSongs = nil
				if keepNew && len(created) > 0 {
					current.NewSongs = &NewSongs{ScanID: digest.ScanID, Entries: created}
				}
				completed = &digest
			}
			return scan.ID, nil
		})
	if err != nil || replay {
		return finished, nil, err
	}
	if completed != nil {
		r.noteMovedLinkedSongs(scope, outcome.MovedLinked)
	}
	return finished, completed, nil
}

// noteMovedLinkedSongs rechecks each relinked song that is connected to a
// workspace (FR9). The library entry already follows the folder and keeps its
// link; the linked workspace is never changed by a scan (FR13), so a workspace
// that still records the old folder is logged here, and its own folder review
// handles it. A failed recheck never fails the scan. No paths are logged.
func (r *Roots) noteMovedLinkedSongs(scope Scope, entryIDs []string) {
	if len(entryIDs) == 0 {
		return
	}
	doc, state, err := r.library.readSnapshot(scope)
	if err != nil {
		logger.Info("Moved linked songs not rechecked", logger.Fields{"home_id": scope.HomeID, "songs": len(entryIDs)})
		return
	}
	for _, id := range entryIDs {
		for _, entry := range doc.Entries {
			if entry.ID != id || entry.Link == nil {
				continue
			}
			if _, _, _, _, checkErr := r.library.exactLinkedChild(scope, state, entry.Link.WorkspaceID); checkErr != nil {
				logger.Info("Moved song's workspace link needs review", logger.Fields{"home_id": scope.HomeID,
					"entry_id": entry.ID, "workspace_id": entry.Link.WorkspaceID})
				continue
			}
			logger.Info("Moved song keeps its workspace link", logger.Fields{"home_id": scope.HomeID,
				"entry_id": entry.ID, "workspace_id": entry.Link.WorkspaceID})
		}
	}
}

func appendKnownScopes(scan *Scan, observed Discovery) (skipped bool) {
	seen := make(map[string]bool, len(observed.KnownScopes))
	for _, scope := range observed.KnownScopes {
		if !validRelative(scope.RelativeFolder) || scope.RelativeFolder == "" || scope.FileIdentity == "" ||
			(scan.Scope != "" && !strings.HasPrefix(scope.RelativeFolder, scan.Scope+string(filepath.Separator))) ||
			seen[scope.RelativeFolder] || len(scan.KnownScopes) >= maxKnownScopes {
			skipped = true
			continue
		}
		seen[scope.RelativeFolder] = true
		scan.KnownScopes = append(scan.KnownScopes, ScanScope{
			ID: newID(), RelativeFolder: scope.RelativeFolder, FileIdentity: scope.FileIdentity})
	}
	return skipped
}

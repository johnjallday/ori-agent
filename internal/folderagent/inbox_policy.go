package folderagent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// RootIdentity is ephemeral host context. Binding is a digest, never a path.
// No identity flag in a saved report authorizes mutations.
type RootIdentity struct {
	Policy  folderlook.RootPolicy
	Binding string
}

// ResolveRootIdentity compares directories using filesystem identity (including
// symlink aliases and the actual volume's case rules). It never scans contents.
func ResolveRootIdentity(root string, known func(string) (string, error)) RootIdentity {
	unknown := RootIdentity{Policy: folderlook.RootUnresolved}
	if !filepath.IsAbs(root) {
		return unknown
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return unknown
	}
	r, err := os.Stat(root) // #nosec G304 G703 -- trusted workspace anchor, not an HTTP path
	if err != nil || !r.IsDir() {
		return unknown
	}
	policy := folderlook.RootOrdinary
	parts := []string{"folder-root-policy-v2", root}
	for _, candidate := range []struct {
		id     string
		policy folderlook.RootPolicy
	}{{"downloads", folderlook.RootDownloads}, {"desktop", folderlook.RootDesktop}, {"documents", folderlook.RootDocuments}} {
		parts = append(parts, candidate.id)
		path := ""
		if known != nil {
			path, err = known(candidate.id)
		}
		if known == nil || err != nil || !filepath.IsAbs(path) {
			parts = append(parts, "absent")
			continue
		}
		path, err = filepath.EvalSymlinks(path)
		if err != nil {
			parts = append(parts, "absent")
			continue
		}
		d, err := os.Stat(path) // #nosec G304 G703 -- server-known folder resolver
		if err != nil || !d.IsDir() {
			parts = append(parts, "absent")
			continue
		}
		parts = append(parts, path)
		if policy == folderlook.RootOrdinary && os.SameFile(r, d) {
			policy = candidate.policy
		}
	}
	parts = append(parts, string(policy))
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return RootIdentity{Policy: policy, Binding: hex.EncodeToString(sum[:])}
}

// KnownRootPolicy resolves all the station hints in a single live identity
// check, never from a folder name or a saved report.
func (s *Service) KnownRootPolicy(path string) folderlook.RootPolicy {
	if s == nil {
		return folderlook.RootUnresolved
	}
	return ResolveRootIdentity(path, s.deps.KnownFolderRoot).Policy
}

func (s *Service) IsDesktop(path string) bool {
	return s.KnownRootPolicy(path) == folderlook.RootDesktop
}

// IsDownloads is a presentation hint for an existing reference. Files still
// rechecks the current owner, link and physical folder on every local read.
func (s *Service) IsDownloads(path string) bool {
	return s.KnownRootPolicy(path) == folderlook.RootDownloads
}

func completed(rec *Record) bool {
	return rec.State == StateSetUp && rec.Setup != nil && rec.Setup.Status == personalassistant.FolderSetupDone
}

// rootIdentity is the policy of the folder the record looks at: the anchor
// for the workspace's own record, the verified linked folder for a linked one.
// A folder that cannot be resolved or verified projects RootUnresolved.
func (s *Service) rootIdentity(rec *Record) RootIdentity {
	root, err := s.recordRoot(rec)
	if err != nil {
		return RootIdentity{Policy: folderlook.RootUnresolved}
	}
	return ResolveRootIdentity(root, s.deps.KnownFolderRoot)
}

// recordRoot is the folder the record looks at, read from the host each time:
// the anchor, or the linked folder after its identity was rechecked.
func (s *Service) recordRoot(rec *Record) (string, error) {
	if rec.Linked() {
		return s.linkedRoot(rec)
	}
	if s.deps.Workspaces == nil {
		return "", ErrUnavailable
	}
	return s.deps.Workspaces.AnchorRoot(rec.WorkspaceID)
}

// DownloadsReviewRoot derives the inbox from the current owned workspace
// anchor, including when the report itself is a historical setup receipt.
func (s *Service) DownloadsReviewRoot(owner, workspaceID string) (string, error) {
	if s == nil || s.deps.Store == nil || s.deps.Workspaces == nil {
		return "", ErrUnavailable
	}
	rec, err := s.deps.Store.Read(workspaceID)
	if err != nil {
		return "", err
	}
	if rec.OwnerUserID != owner {
		return "", ErrNotOwner
	}
	root, err := s.deps.Workspaces.AnchorRoot(workspaceID)
	if err != nil {
		return "", ErrWrongState
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil || ResolveRootIdentity(root, s.deps.KnownFolderRoot).Policy != folderlook.RootDownloads {
		return "", ErrWrongState
	}
	return root, nil
}

// effectiveRecord is a read-only projection, including legacy pending reports.
// Historical completed receipts and the underlying evidence are never rewritten.
func (s *Service) effectiveRecord(rec *Record) *Record {
	if completed(rec) {
		if rec.Linked() && s.deps.CanSuggestDownloads != nil {
			identity := s.rootIdentity(rec)
			if s.asksWhere(rec, identity) {
				copy := *rec
				copy.RootPolicy, copy.PolicyBinding, copy.AsksWhere = identity.Policy, identity.Binding, true
				return &copy
			}
		}
		return rec
	}
	return s.effectiveWith(rec, s.rootIdentity(rec))
}

func (s *Service) asksWhere(rec *Record, identity RootIdentity) bool {
	return rec.Linked() && identity.Policy == folderlook.RootDownloads && s.deps.CanSuggestDownloads != nil && s.deps.CanSuggestDownloads(rec.WorkspaceID, rec.Link)
}

// effectiveWith is effectiveRecord's projection of a pending report, for the
// folder identity the caller resolved: the record's own (effectiveRecord), or
// the linked folder's for the report a workspace would have once that folder
// is its work folder, before it has an anchor to read it from (afterBecome).
func (s *Service) effectiveWith(rec *Record, identity RootIdentity) *Record {
	copy := *rec
	if rec.Linked() {
		// A linked folder never joins or becomes a Home (link-folder-look); a
		// folder of many projects may be handed to the hire card instead.
		copy.Candidates = withoutHomeProviders(copy.Candidates)
		s.projectPlace(context.Background(), &copy)
	} else if s.deps.GroupAllowed != nil {
		copy.NoGroup = !s.deps.GroupAllowed(rec.WorkspaceID)
	}
	// Read on the copy only, on every plan build, so the card, the digest it
	// carries and the check just before the run all see the same model.
	if modeler, ok := s.deps.Setups.(HomeHireModeler); ok {
		copy.HomeHireModel = modeler.HomeHireModel()
	}
	if s.deps.Hiring != nil {
		copy.HireModels = append([]HireModel(nil), s.deps.Hiring.Models(context.Background())...)
	}
	if suggester, ok := s.deps.Setups.(HomeHireCharacterSuggester); ok {
		count := 0
		for _, c := range copy.Candidates {
			if c.Kind == folderlook.KindHomeProvider {
				hires, _ := homeHires(copy, c, "")
				count += len(hires)
			}
		}
		copy.HomeHireCharacters = suggester.HomeHireCharacters(count)
	}
	copy.RootPolicy, copy.PolicyBinding = identity.Policy, identity.Binding
	copy.AsksWhere = s.asksWhere(rec, identity)
	s.readRuleChoices(&copy)
	if identity.Policy != folderlook.RootOrdinary {
		copy.Candidates = folderlook.CandidatesForPolicy(identity.Policy, rec.Facts, folderlook.Readiness{})
		copy.Stage = "folder"
		if rec.State == StateSetUp && rec.Setup != nil && rec.Setup.Status == personalassistant.FolderSetupStopped && !setupMatchesPolicy(&copy) {
			// An incomplete run is not a historical completed receipt. Project
			// current choices rather than presenting old lines as a retry.
			copy.Setup, copy.State = nil, StateReported
		}
		if rec.Sections != nil {
			sections := *rec.Sections
			// Keep factual narration and provenance, not old executable prose or
			// project-specific goal/ticket recommendations for the entire inbox.
			sections.Plan, sections.PlanSteps = "", nil
			sections.Goal, sections.Ticket, sections.TicketWhy, sections.Next = "", "", "", ""
			copy.Sections = &sections
		}
	}
	return &copy
}

// setupMatchesPolicy preserves current partial-run progress and recovery
// messages. Only a stopped plan whose consequences no longer match the host's
// current policy is replaced by fresh choices; a modern association failure
// must not disappear merely because its root is a catch-all folder.
func setupMatchesPolicy(rec *Record) bool {
	if rec.Setup == nil {
		return false
	}
	plan := BuildPlan(*rec, rec.Setup.Selected)
	if !plan.Runnable || plan.Stage != rec.Setup.Stage || len(plan.Lines) != len(rec.Setup.Lines) {
		return false
	}
	for i, line := range plan.Lines {
		saved := rec.Setup.Lines[i]
		if line.Kind != saved.Kind || line.Name != saved.Name || line.Outcome != saved.Outcome || line.Step != saved.Step {
			return false
		}
	}
	return true
}

// CheckPlan rebinds just before dispatch. Production uses it before any install,
// Home/group mutation, or capability write; the service uses it for fake runners.
func (s *Service) CheckPlan(workspaceID string, plan Plan) error {
	return s.CheckPlanAt(RecordKey{WorkspaceID: workspaceID}, plan)
}

// CheckPlanAt is CheckPlan for the record at key. A linked folder that can no
// longer be verified, or a linked plan that would reshape or move the
// workspace, fails closed.
func (s *Service) CheckPlanAt(key RecordKey, plan Plan) error {
	if s == nil || s.deps.Store == nil {
		return ErrUnavailable
	}
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil {
		return err
	}
	if rec.Linked() {
		if _, err := s.linkedRoot(rec); err != nil || !linkedPlanAllowed(plan) {
			return personalassistant.ErrFolderPlanChanged
		}
	}
	// Even a completed receipt cannot authorize a new direct mutation.
	copy := *rec
	copy.State = StateReported
	current := BuildPlan(*s.effectiveRecord(&copy), plan.Selected)
	if current.BranchLook != "" {
		root, err := s.recordRoot(rec)
		if err != nil || current.CheckBranchWitnesses(root, copy.Map) != nil {
			return personalassistant.ErrFolderPlanChanged
		}
	}
	if !current.Runnable || !reflect.DeepEqual(withoutHireFaces(current), withoutHireFaces(plan)) {
		return personalassistant.ErrFolderPlanChanged
	}
	return nil
}

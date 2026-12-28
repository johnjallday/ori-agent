package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// The seams below let the folder card's one-consent collection setup drive, in
// process, the very reviews and commits the browser drives on the step-by-step
// path: the reviewed Home template (Create Group modal) and the Home library's
// initialize, connect and scan reviews. Each is a review then a commit; none is
// an HTTP route and none is an agent tool.

// ErrPortfolioSetupUnavailable means a seam the run needs is not wired or the
// Home cannot be read.
var ErrPortfolioSetupUnavailable = errors.New("collection setup is unavailable")

// ErrPortfolioHomeTemplateNotReady is the one ErrPortfolioSetupUnavailable the
// user can clear: the provider's Home template is not in the catalog, or its
// source is not ready, which is what an uninstalled, disabled or unloadable
// provider plugin looks like. A catalog that cannot be read at all is not it.
var ErrPortfolioHomeTemplateNotReady = errors.New("the reviewed Base template is missing or not ready")

// ErrPortfolioManagerIncomplete preserves a created Home for repair in Team.
var ErrPortfolioManagerIncomplete = errors.New("the reviewed Base manager could not be confirmed")

// PortfolioHomeReview is what reviewing the provider's Home template disclosed.
type PortfolioHomeReview struct {
	GroupTemplateID string
	Revision        string
	Name            string
	// TemplateID is the trusted template the Home is created from.
	TemplateID string
	Reuse      bool
	HomeID     string
	Token      string
	manager    *groupHomeRoleChoice
}

func (r PortfolioHomeReview) staffing() []groupHomeRoleChoice {
	if r.manager == nil {
		return nil
	}
	return []groupHomeRoleChoice{*r.manager}
}

// PortfolioManagerReady also covers a lost commit reply. Observing a Home
// alone proves neither the role receipt nor a usable local definition.
func (h *Handler) PortfolioManagerReady(home *agentworkspace.Workspace, review PortfolioHomeReview) bool {
	if home == nil || review.manager == nil {
		return false
	}
	_, ok, err := agentworkspace.HomeStaffingReceipt(home.GetAssistantProgramState(), review.manager.RoleID)
	return err == nil && ok && h.studioManagerName(home) == review.manager.Name
}

// portfolioHomeTemplate is the one managed Home template whose provider is the
// reviewed Home provider — the Create Group modal's own selection.
func (h *Handler) portfolioHomeTemplate(ctx context.Context, providerPluginID string) (groupTemplateView, error) {
	listing := h.groupTemplateListing(ctx)
	if listing.CatalogUnavailable {
		return groupTemplateView{}, ErrPortfolioSetupUnavailable
	}
	var matches []groupTemplateView
	for _, entry := range listing.Templates {
		if entry.Kind == projecttemplates.GroupTemplateKindManaged && entry.Provider != nil && entry.Provider.PluginID == providerPluginID {
			matches = append(matches, entry)
		}
	}
	if len(matches) == 0 {
		return groupTemplateView{}, fmt.Errorf("%w: %w", ErrPortfolioSetupUnavailable, ErrPortfolioHomeTemplateNotReady)
	}
	if len(matches) != 1 || matches[0].Representative == nil {
		return groupTemplateView{}, fmt.Errorf("%w: the reviewed Base template is ambiguous or has no representative", ErrPortfolioSetupUnavailable)
	}
	return matches[0], nil
}

// PortfolioHomeManager is the primary Home role the provider's reviewed Home
// template declares (its manager's name before the Home exists), or "" when
// the template cannot be read.
func (h *Handler) PortfolioHomeManager(ctx context.Context, providerPluginID string) string {
	if h == nil {
		return ""
	}
	entry, err := h.portfolioHomeTemplate(ctx, providerPluginID)
	if err != nil || entry.RequiredHomeRoles == nil {
		return ""
	}
	for _, role := range entry.RequiredHomeRoles.Roles {
		if role.Primary && strings.TrimSpace(role.Label) != "" {
			return strings.TrimSpace(role.Label)
		}
	}
	return ""
}

// ReviewPortfolioHome reviews creating the provider's Home through the same
// handler the Create Group modal posts to.
func (h *Handler) ReviewPortfolioHome(ctx context.Context, providerPluginID string) (PortfolioHomeReview, error) {
	return h.reviewPortfolioHome(ctx, providerPluginID, nil)
}

// ReviewManagedPortfolioHome adds the one primary manager for a new Base.
// Existing folder offers use their own separate consent and recovery path.
func (h *Handler) ReviewManagedPortfolioHome(ctx context.Context, providerPluginID string, manager *BaseManagerChoice) (PortfolioHomeReview, error) {
	if manager == nil {
		return PortfolioHomeReview{}, errBaseManager
	}
	return h.reviewPortfolioHome(ctx, providerPluginID, manager)
}

func (h *Handler) reviewPortfolioHome(ctx context.Context, providerPluginID string, manager *BaseManagerChoice) (PortfolioHomeReview, error) {
	if h == nil {
		return PortfolioHomeReview{}, ErrPortfolioSetupUnavailable
	}
	entry, err := h.portfolioHomeTemplate(ctx, providerPluginID)
	if err != nil {
		return PortfolioHomeReview{}, err
	}
	name := strings.TrimSpace(entry.ProposedGroupName)
	if name == "" {
		name = strings.TrimSpace(entry.Name)
	}
	review := PortfolioHomeReview{
		GroupTemplateID: entry.ID, Revision: entry.Revision, Name: name, TemplateID: entry.Representative.ID,
	}
	var expected string
	if manager != nil {
		if entry.RequiredHomeRoles == nil {
			return PortfolioHomeReview{}, errBaseManager
		}
		for _, role := range entry.RequiredHomeRoles.Roles {
			if !role.Primary {
				continue
			}
			choice, saved, err := h.resolveBaseManager(ctx, manager, role.RoleID)
			if err != nil || review.manager != nil {
				return PortfolioHomeReview{}, errBaseManager
			}
			expected = saved.Witness
			review.manager = &groupHomeRoleChoice{RoleID: role.RoleID, Mode: choice.Mode, Name: choice.Name, Provider: choice.Provider, Model: choice.Model, Appearance: choice.Appearance}
		}
		if review.manager == nil {
			return PortfolioHomeReview{}, errBaseManager
		}
	}
	var response struct {
		Review groupTemplateHomeReview `json:"group_template_review"`
	}
	if err := h.postInProcess(ctx, "/api/workspaces/group-templates/review", groupTemplateHomeRequest{
		GroupTemplateID: entry.ID, Revision: entry.Revision, Name: name, RoleStaffing: review.staffing(),
	}, func(w http.ResponseWriter, r *http.Request) { h.reviewGroupTemplateHome(w, r, expected) }, &response); err != nil {
		return PortfolioHomeReview{}, err
	}
	review.Reuse, review.HomeID, review.Token = response.Review.Reuse, response.Review.HomeWorkspaceID, response.Review.ReviewToken
	return review, nil
}

// CommitPortfolioHome commits a reviewed Home and returns the Home it made.
func (h *Handler) CommitPortfolioHome(ctx context.Context, review PortfolioHomeReview, key string) (string, error) {
	if h == nil {
		return "", ErrPortfolioSetupUnavailable
	}
	var response struct {
		GroupTemplate struct {
			HomeWorkspaceID        string                    `json:"home_workspace_id"`
			CreatedByThisOperation bool                      `json:"created_by_this_operation"`
			Staffing               *groupHomeStaffingOutcome `json:"home_staffing"`
		} `json:"group_template"`
	}
	if err := h.postInProcess(ctx, "/api/workspaces/group-templates/commit", groupTemplateHomeRequest{
		GroupTemplateID: review.GroupTemplateID, Revision: review.Revision, Name: review.Name,
		GroupReviewToken: review.Token, IdempotencyKey: key, RoleStaffing: review.staffing(),
	}, h.CommitGroupTemplateHome, &response); err != nil {
		return "", err
	}
	if !response.GroupTemplate.CreatedByThisOperation || strings.TrimSpace(response.GroupTemplate.HomeWorkspaceID) == "" {
		return "", fmt.Errorf("%w: the Base commit did not create the reviewed Base", ErrPortfolioSetupUnavailable)
	}
	if review.manager != nil && (response.GroupTemplate.Staffing == nil || response.GroupTemplate.Staffing.State != "staffed") {
		return response.GroupTemplate.HomeWorkspaceID, ErrPortfolioManagerIncomplete
	}
	return response.GroupTemplate.HomeWorkspaceID, nil
}

// ObservePortfolioHome reads the original Home-only operation using its exact
// retained envelope. It cannot execute or resume any part of folder setup.
func (h *Handler) ObservePortfolioHome(ctx context.Context, review PortfolioHomeReview, key string) (string, bool, error) {
	if h == nil {
		return "", false, ErrPortfolioSetupUnavailable
	}
	var response struct {
		Home struct {
			State   string `json:"state"`
			ID      string `json:"home_workspace_id"`
			Created bool   `json:"layout_subject_new"`
		} `json:"group_template"`
	}
	err := h.postInProcess(ctx, "/api/workspaces/group-templates/observe", groupTemplateHomeRequest{
		GroupTemplateID: review.GroupTemplateID, Revision: review.Revision, Name: review.Name,
		GroupReviewToken: review.Token, IdempotencyKey: key, RoleStaffing: review.staffing(),
	}, h.ObserveGroupTemplateHome, &response)
	if err != nil || response.Home.State != "home_ready" || response.Home.ID == "" {
		return "", false, ErrPortfolioSetupUnavailable
	}
	return response.Home.ID, response.Home.Created, nil
}

// postInProcess sends one JSON body to a handler as the browser would and
// decodes its success payload.
func (h *Handler) postInProcess(ctx context.Context, path string, body any, handle http.HandlerFunc, out any) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(encoded))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	handle(recorder, request)
	if recorder.Code < 200 || recorder.Code > 299 {
		return fmt.Errorf("%s refused (%d): %s", path, recorder.Code, createFailureMessage(recorder.Body.Bytes()))
	}
	return json.Unmarshal(recorder.Body.Bytes(), out)
}

// PortfolioLibraryState is where a Home's library stands for one folder.
type PortfolioLibraryState struct {
	Initialized bool
	Linked      int
	RootID      string
	Scanned     bool
	Listed      int
	Partial     bool
}

// portfolioLibraryScope is the owner's exact Home scope, derived from the Home
// itself as the library routes derive it.
func (h *Handler) portfolioLibraryScope(ownerUserID, homeID string) (projectlibrary.Scope, error) {
	if h == nil || h.workspaceTaskStore == nil || strings.TrimSpace(ownerUserID) == "" {
		return projectlibrary.Scope{}, ErrPortfolioSetupUnavailable
	}
	station, err := h.workspaceTaskStore.Get(strings.TrimSpace(homeID))
	if err != nil || station == nil || station.OwnerUserID != ownerUserID {
		return projectlibrary.Scope{}, ErrPortfolioSetupUnavailable
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.Key.Normalize().OwnerUserID != ownerUserID {
		return projectlibrary.Scope{}, ErrPortfolioSetupUnavailable
	}
	key := state.Key.Normalize()
	return projectlibrary.Scope{OwnerUserID: ownerUserID, HomeID: station.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}, nil
}

// PortfolioLibraryState reads the Home's library for the folder: whether it is
// on, the active root that covers the folder, and that root's last listing.
func (h *Handler) PortfolioLibraryState(ownerUserID, homeID, folder string) (PortfolioLibraryState, error) {
	return h.libraryStateFor(ownerUserID, homeID, folder, false)
}

// SongLibraryState is PortfolioLibraryState for one song's own folder: a root
// of this Home that already covers the song (an earlier collection's) counts,
// so no second root is connected for it (OQ4).
func (h *Handler) SongLibraryState(ownerUserID, homeID, folder string) (PortfolioLibraryState, error) {
	return h.libraryStateFor(ownerUserID, homeID, folder, true)
}

// ErrLibrarySongNotListed means the Home's library does not list the song's
// folder exactly once.
var ErrLibrarySongNotListed = errors.New("the song is not listed exactly once")

// FindPortfolioSong is the one catalog entry the Home's library lists for the
// song's folder: the root itself, or its folder under a covering root.
func (h *Handler) FindPortfolioSong(ownerUserID, homeID, folder string) (string, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil {
		return "", err
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return "", err
	}
	root, relative := songRoot(doc, h.inactiveRoots(scope.HomeID), folder, true)
	if root == nil {
		return "", ErrLibrarySongNotListed
	}
	found := ""
	for _, entry := range doc.KeptEntries() {
		for _, observed := range entry.Observations {
			// A folder of side-by-side songs is no one song; each song is found
			// by its own project folder.
			place := observed.RelativeFolder
			if observed.Project != nil {
				place = filepath.Join(observed.RelativeFolder, observed.Project.Name)
			}
			if observed.RootID == root.ID && place == relative {
				if found != "" && found != entry.ID {
					return "", ErrLibrarySongNotListed
				}
				found = entry.ID
			}
		}
	}
	if found == "" {
		return "", ErrLibrarySongNotListed
	}
	return found, nil
}

func (h *Handler) inactiveRoots(homeID string) map[string]bool {
	inactive := map[string]bool{}
	if station, err := h.workspaceTaskStore.Get(homeID); err == nil && station != nil {
		for _, id := range station.GetAssistantProgramState().ProjectLibraryInactiveRoots {
			inactive[id] = true
		}
	}
	return inactive
}

// songRoot is the active root whose folder is exactly folder, or, when cover,
// the nearest active root folder holds it in, with folder relative to it.
func songRoot(doc projectlibrary.Document, inactive map[string]bool, folder string, cover bool) (*projectlibrary.Root, string) {
	folder = filepath.Clean(folder)
	var best *projectlibrary.Root
	relative := ""
	for i := range doc.Roots {
		root := &doc.Roots[i]
		if root.RevokedAt != nil || inactive[root.ID] {
			continue
		}
		path := filepath.Clean(root.Path)
		if path == folder {
			return root, ""
		}
		if !cover || !strings.HasPrefix(folder, path+string(filepath.Separator)) {
			continue
		}
		if best == nil || len(path) > len(filepath.Clean(best.Path)) {
			rel, err := filepath.Rel(path, folder)
			if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
				continue
			}
			best, relative = root, rel
		}
	}
	return best, relative
}

func (h *Handler) libraryStateFor(ownerUserID, homeID, folder string, cover bool) (PortfolioLibraryState, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil {
		return PortfolioLibraryState{}, err
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if errors.Is(err, projectlibrary.ErrNotInitialized) {
		station, getErr := h.workspaceTaskStore.Get(scope.HomeID)
		if getErr != nil || station == nil {
			return PortfolioLibraryState{}, ErrPortfolioSetupUnavailable
		}
		// Songs waiting for the library; a resource workspace is not one.
		return PortfolioLibraryState{Linked: len(agentworkspace.SongProjectIDs(h.workspaceTaskStore, station.GetAssistantProgramState().LinkedProjectIDs))}, nil
	}
	if err != nil {
		return PortfolioLibraryState{}, err
	}
	state := PortfolioLibraryState{Initialized: true}
	root, _ := songRoot(doc, h.inactiveRoots(scope.HomeID), folder, cover)
	if root == nil {
		return state, nil
	}
	state.RootID = root.ID
	for i := len(doc.Scans) - 1; i >= 0; i-- {
		scan := doc.Scans[i]
		if scan.RootID != root.ID || scan.RootRevision != root.Revision || scan.ScopeID != "" ||
			(scan.Status != "complete" && scan.Status != "partial") {
			continue
		}
		state.Scanned = true
		state.Partial = listingPartial(scan)
		break
	}
	state.Listed = listedUnder(doc, root.ID)
	return state, nil
}

// listingPartial is true when a listing may have missed project folders. A scan
// that only ran out of room for sub-folder evidence still listed every project.
func listingPartial(scan projectlibrary.Scan) bool {
	return scan.Status == "partial" && scan.PartialReason != "scope_limit_or_invalid"
}

// listedUnder counts the catalog rows observed under one root.
func listedUnder(doc projectlibrary.Document, rootID string) int {
	count := 0
	for _, entry := range doc.KeptEntries() {
		for _, observation := range entry.Observations {
			if observation.RootID == rootID {
				count++
				break
			}
		}
	}
	return count
}

// ReviewPortfolioLibrary reviews turning the Home's library on and reports how
// many already-linked projects it would carry in.
func (h *Handler) ReviewPortfolioLibrary(ownerUserID, homeID string) (string, int, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil {
		return "", 0, err
	}
	review, err := h.assistantLibraryStore().ReviewInitialize(scope)
	if err != nil {
		return "", 0, err
	}
	return review.Token, review.LinkedCount, nil
}

// CommitPortfolioLibrary turns the library on with a reviewed token.
func (h *Handler) CommitPortfolioLibrary(ownerUserID, homeID, token, key string) error {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil {
		return err
	}
	_, _, err = h.assistantLibraryStore().CommitInitialize(scope, token, key)
	return err
}

// ReviewPortfolioRoot reviews connecting the collection folder to the library.
// The folder comes only from resolver, which proves it is the folder the offer
// named; the review's server-held path is returned for the run's own check.
func (h *Handler) ReviewPortfolioRoot(ctx context.Context, ownerUserID, homeID, offerID string, resolver projectlibrary.PortfolioRootResolver) (token, folder string, includesScan bool, err error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return "", "", false, ErrPortfolioSetupUnavailable
	}
	pick, err := h.assistantLibraryRoots.PickFromPortfolio(ctx, scope, offerID, resolver)
	if err != nil {
		return "", "", false, err
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return "", "", false, err
	}
	review, err := h.assistantLibraryRoots.Review(scope, pick, doc.Revision)
	if err != nil {
		return "", "", false, err
	}
	return review.Token, review.RootPath, review.IncludesScan, nil
}

// CommitPortfolioRoot connects a reviewed folder and returns its root.
func (h *Handler) CommitPortfolioRoot(ownerUserID, homeID, token, key string) (string, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return "", ErrPortfolioSetupUnavailable
	}
	root, _, err := h.assistantLibraryRoots.Commit(scope, token, key)
	if err != nil {
		return "", err
	}
	return root.ID, nil
}

// PortfolioScanReview is what one listing review of the whole root discloses.
// MetadataOnly is true only for a whole-root scan of names and project markers,
// plus, when ReadsSongDetails, what the Home's consent lets it read from each
// project file: its tempo, length and track count and, under a consent that
// covers them, its track names, markers and regions.
type PortfolioScanReview struct {
	Token            string
	RootID           string
	MetadataOnly     bool
	ReadsSongDetails bool
}

// ReviewPortfolioScan reviews one listing of the whole root.
func (h *Handler) ReviewPortfolioScan(ownerUserID, homeID, rootID string) (PortfolioScanReview, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return PortfolioScanReview{}, ErrPortfolioSetupUnavailable
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return PortfolioScanReview{}, err
	}
	review, err := h.assistantLibraryRoots.ReviewScan(scope, rootID, doc.Revision)
	if err != nil {
		return PortfolioScanReview{}, err
	}
	return PortfolioScanReview{Token: review.Token, RootID: review.RootID, ReadsSongDetails: review.ReadsSongFacts,
		MetadataOnly: review.IncludesScan && review.ScopeID == "" && review.MaxEntries > 0 &&
			projectlibrary.ScanScopeKnown(review.Scope, review.ReadsSongFacts)}, nil
}

// PortfolioTreeScanReview is what one listing review of a root's whole folder
// tree discloses (the Map's Find songs), for a caller that compares it with
// what it already showed the owner before committing.
type PortfolioTreeScanReview struct {
	Token, RootID, RootPath, Scope, ScopeID string
	MaxEntries                              int
	IncludesScan, InterruptsPriorScan       bool
	ReadsSongDetails                        bool
}

// ReviewPortfolioTreeScan reviews one listing of the root and its subfolders.
func (h *Handler) ReviewPortfolioTreeScan(ownerUserID, homeID, rootID string) (PortfolioTreeScanReview, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return PortfolioTreeScanReview{}, ErrPortfolioSetupUnavailable
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return PortfolioTreeScanReview{}, err
	}
	review, err := h.assistantLibraryRoots.ReviewTreeScan(scope, rootID, doc.Revision)
	if err != nil {
		return PortfolioTreeScanReview{}, err
	}
	return PortfolioTreeScanReview{Token: review.Token, RootID: review.RootID, RootPath: review.RootPath, Scope: review.Scope,
		ScopeID: review.ScopeID, MaxEntries: review.MaxEntries, IncludesScan: review.IncludesScan,
		InterruptsPriorScan: review.InterruptsPriorScan, ReadsSongDetails: review.ReadsSongFacts}, nil
}

// PortfolioScanOutcome is how one listing ended: its status, how many projects
// the library now holds under the root, and whether it may have missed some.
type PortfolioScanOutcome struct {
	Status  string
	Listed  int
	Partial bool
}

// CommitPortfolioTreeScan lists the root and its subfolders with a reviewed
// token. A listing that ended without a result (failed, cancelled) is an
// outcome, not an error: its record is what the Base's Map shows.
func (h *Handler) CommitPortfolioTreeScan(ctx context.Context, ownerUserID, homeID, rootID, token, key string) (PortfolioScanOutcome, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return PortfolioScanOutcome{}, ErrPortfolioSetupUnavailable
	}
	scan, _, err := h.assistantLibraryRoots.CommitTreeScan(ctx, scope, rootID, token, key)
	if err != nil {
		return PortfolioScanOutcome{}, err
	}
	outcome := PortfolioScanOutcome{Status: scan.Status}
	if scan.Status != "complete" && scan.Status != "partial" {
		return outcome, nil
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return outcome, err
	}
	outcome.Listed, outcome.Partial = listedUnder(doc, rootID), listingPartial(scan)
	return outcome, nil
}

// CommitPortfolioScan lists the root and reports how many projects the library
// now holds under it and whether the listing may have missed some.
func (h *Handler) CommitPortfolioScan(ctx context.Context, ownerUserID, homeID, rootID, token, key string) (int, bool, error) {
	scope, err := h.portfolioLibraryScope(ownerUserID, homeID)
	if err != nil || h.assistantLibraryRoots == nil {
		return 0, false, ErrPortfolioSetupUnavailable
	}
	scan, _, err := h.assistantLibraryRoots.CommitScan(ctx, scope, rootID, token, key)
	if err != nil {
		return 0, false, err
	}
	if scan.Status != "complete" && scan.Status != "partial" {
		return 0, false, fmt.Errorf("%w: the listing ended %s", ErrPortfolioSetupUnavailable, scan.Status)
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		return 0, false, err
	}
	return listedUnder(doc, rootID), listingPartial(scan), nil
}

package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/actioncenterhttp"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
	"github.com/johnjallday/ori-agent/internal/homesheet"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// AssistantLibraryProviderEvidence exposes the host's installed-package
// witness to the local-agent tool adapter. It is not an authorization decision
// on its own: the projectlibrary service independently verifies the executing
// Home Manager's local instance and binding on every tool invocation.
func (h *Handler) AssistantLibraryProviderEvidence(scope projectlibrary.Scope, home *workspace.Workspace) bool {
	return h.assistantLibraryProviderEvidence(scope, home)
}

// The Home's pinned provider generation, package fingerprint, declaration and
// packaged role evidence must all match the installed enabled contribution.
// A similarly named or newly reinstalled plugin never inherits old grants.
func (h *Handler) assistantLibraryProviderEvidence(scope projectlibrary.Scope, home *workspace.Workspace) bool {
	if h == nil || h.installedPluginLister == nil || home == nil || home.ID != scope.HomeID ||
		home.OwnerUserID != scope.OwnerUserID {
		return false
	}
	state := home.GetAssistantProgramState()
	if state == nil || !state.PluginAvailable {
		return false
	}
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	if owner == nil || owner.PluginID != scope.ProviderID || owner.ProgramID != scope.ProgramID {
		return false
	}
	installed, err := h.installedPluginLister.List()
	return err == nil && libraryInstallationMatches(home, state, owner, installed)
}

func libraryInstallationMatches(home *workspace.Workspace, state *workspace.AssistantProgramState, owner *workspace.AssistantProgramHomeOwner, installed []plugin.InstalledPlugin) bool {
	if !plugin.IndependentHomeProviderEvidenceAvailable(installed, owner) {
		return false
	}
	created := home.CreatedAt
	if state.GroupTemplate != nil && !state.GroupTemplate.CreatedAt.IsZero() {
		created = state.GroupTemplate.CreatedAt
	} else if state.ConversionReceipt != "" && !state.ConvertedAt.IsZero() {
		// A converted workspace may have installed the plugin as a reviewed
		// prerequisite. Reject reinstalls after Home setup, not that first install.
		created = state.ConvertedAt
	}
	// Installation generations restart at one after an uninstall. A byte-for-
	// byte reinstall can match the pinned fingerprint and generation, but it
	// must not inherit an older Home's root grants or reviews. The install
	// receipt is host-owned; an older record with no timestamp stays on the
	// existing fingerprint/generation compatibility path.
	for _, candidate := range installed {
		if candidate.Name == owner.PluginID && candidate.Enabled &&
			!candidate.InstalledAt.IsZero() && !created.IsZero() && candidate.InstalledAt.After(created) {
			return false
		}
	}
	return true
}

func (h *Handler) assistantLibraryStore() *projectlibrary.Store {
	return projectlibrary.NewStore(h.workspaceTaskStore).WithProviderEvidence(h.assistantLibraryProviderEvidence).
		WithInstalledPlugins(libraryInstalledPlugins{h: h}).WithEventBus(libraryEvents{h: h}).WithSheet(h.HomeDeclaresSheet).
		WithTagsField(h.HomeTagsField)
}

// The library Roots are configured before the event system and plugin
// manager are wired, so both adapters resolve the host service at use time
// rather than capturing a nil one at construction.
type libraryInstalledPlugins struct{ h *Handler }

func (p libraryInstalledPlugins) List() ([]plugin.InstalledPlugin, error) {
	if p.h == nil || p.h.installedPluginLister == nil {
		return nil, projectlibrary.ErrUnavailable
	}
	return p.h.installedPluginLister.List()
}

type libraryEvents struct{ h *Handler }

func (e libraryEvents) Publish(event workspace.Event) {
	if e.h != nil && e.h.eventBus != nil {
		e.h.eventBus.Publish(event)
	}
}

// GetAssistantLibrarySummary is the bounded owner-Home read behind the map
// badge, the Action Center card and the shelf's digest line. It never scans,
// reads a discovery folder or changes the Home.
func (h *Handler) GetAssistantLibrarySummary(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid library summary request")
		return
	}
	summary, err := h.assistantLibraryStore().Summary(scope)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	var feedback []workspace.AssistantProposalFeedback
	var offer *sharedAssistantOffer
	var fill *projectlibrary.FillStatus
	var fillOffer *projectlibrary.FillOffer
	var question *libraryFillQuestion
	ranges, role, reader := "", "", ""
	var lead *libraryLeadView
	if summary.Initialized {
		if fill = h.FillRunner().Status(scope); fill == nil {
			fillOffer = h.FillRunner().Offer(scope)
			question = h.libraryFillQuestion(r.Context(), station, fillOffer)
			// Whoever asks the offer's question (Team and settings, or Ori's
			// question over a plugin page) names the reader, also once the lead
			// has stopped asking.
			if fillOffer != nil {
				reader = h.librarySongDetailsFor(station).ReaderName
			}
		} else {
			if fill.Request != nil && fill.Request.State == projectlibrary.FillCompleted {
				ranges = h.libraryLearnedRanges(scope)
			}
			// While a fill runs the lead's chip says so, in the lead's voice.
			if fill.Request != nil && !fill.Request.Ended() {
				lead = h.libraryLead(station)
			}
			// The Map's card says which assistant to add, as Team and settings does.
			if fill.Reason == projectlibrary.FillNoAssistant || fill.Reason == projectlibrary.FillAssistantMissing {
				role = h.librarySharing(scope, station).RoleLabel
			}
		}
		feedback = h.libraryProposalFeedback(station.ID)
		offer = h.sharedAssistantOffer(scope, station)
	}
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.LibrarySummary
		Route                string                                `json:"route"`
		Feedback             []workspace.AssistantProposalFeedback `json:"feedback,omitempty"`
		Words                projectlibrary.Words                  `json:"words"`
		Fill                 *projectlibrary.FillStatus            `json:"fill,omitempty"`
		FillOffer            *projectlibrary.FillOffer             `json:"fill_offer,omitempty"`
		FillReader           string                                `json:"fill_reader,omitempty"`
		FillQuestion         *libraryFillQuestion                  `json:"fill_question,omitempty"`
		FillRanges           string                                `json:"fill_ranges,omitempty"`
		FillRole             string                                `json:"fill_role,omitempty"`
		FillLead             *libraryLeadView                      `json:"fill_lead,omitempty"`
		SharedAssistantOffer *sharedAssistantOffer                 `json:"shared_assistant_offer,omitempty"`
		// Overview says this Base's Overview asks which songs the owner works
		// on, so its Map and badge stop counting songs to put on the map
		// (music-base-active-songs).
		Overview bool `json:"overview,omitempty"`
	}{summary, librarySuggestionsRoute(station), feedback, h.projectCardWords(station), fill, fillOffer, reader, question, ranges, role, lead, offer,
		h.homeExperience(scope, station) != nil})
}

// librarySuggestionsRoute is the Home's suggestions shelf, or "" when the
// Home has no canonical slug to link to.
func librarySuggestionsRoute(home *workspace.Workspace) string {
	if home == nil || !workspace.IsCanonicalWorkspaceSlug(home.FolderSlug) {
		return ""
	}
	return "/workspaces/" + url.PathEscape(home.FolderSlug) + "/assistant#projectLibraryProposals"
}

const maxLibraryCards = 20

// LibraryCards is the Action Center's project-library source: one
// navigation-only card per Home the current owner holds whose last completed
// scan left entries ready for a setup review or new songs with no tags, or
// whose Manager suggestions are ready for review. It reads persisted Home
// state only.
func (h *Handler) LibraryCards(ctx context.Context) ([]actioncenterhttp.LibraryCard, error) {
	if h == nil || h.workspaceTaskStore == nil || h.currentUserID == nil {
		return nil, nil
	}
	owner, err := h.currentUserID(ctx)
	if err != nil || strings.TrimSpace(owner) == "" {
		return nil, nil
	}
	ids, err := h.workspaceTaskStore.List()
	if err != nil {
		return nil, err
	}
	library := h.assistantLibraryStore()
	cards := []actioncenterhttp.LibraryCard{}
	for _, id := range ids {
		if len(cards) >= maxLibraryCards {
			break
		}
		home, getErr := h.workspaceTaskStore.Get(id)
		if getErr != nil || home == nil || home.OwnerUserID != owner || home.GetAssistantProjectLink() != nil {
			continue
		}
		state := home.GetAssistantProgramState()
		if state == nil || len(state.ProjectLibrary) == 0 {
			continue
		}
		key := state.Key.Normalize()
		if key.OwnerUserID != owner {
			continue
		}
		summary, summaryErr := library.Summary(projectlibrary.Scope{OwnerUserID: owner, HomeID: home.ID,
			ProviderID: key.PluginID, ProgramID: key.ProgramID})
		if summaryErr != nil {
			continue // A diverged or unavailable Home shows no card rather than a guess.
		}
		if card, ok := libraryCard(home, summary); ok {
			cards = append(cards, card)
		}
	}
	sort.SliceStable(cards, func(i, j int) bool {
		a, b := cards[i].ScannedAt, cards[j].ScannedAt
		if (a == nil) != (b == nil) {
			return a != nil
		}
		if a != nil && !a.Equal(*b) {
			return a.After(*b)
		}
		return cards[i].HomeName < cards[j].HomeName
	})
	return cards, nil
}

func libraryCard(home *workspace.Workspace, summary projectlibrary.LibrarySummary) (actioncenterhttp.LibraryCard, bool) {
	activatable := 0
	if summary.Digest != nil && summary.Digest.SetupNote == "" {
		activatable = summary.Digest.Activatable
	}
	route := librarySuggestionsRoute(home)
	if (activatable == 0 && summary.ReadyProposals == 0 && summary.NewUntagged == 0) || route == "" {
		return actioncenterhttp.LibraryCard{}, false
	}
	card := actioncenterhttp.LibraryCard{HomeID: home.ID, HomeName: home.Name, Route: route,
		Activatable: activatable, ReadyProposals: summary.ReadyProposals, NewUntagged: summary.NewUntagged}
	if digest := summary.Digest; digest != nil {
		scanned := digest.ScannedAt
		card.ScannedAt, card.Coverage, card.Projects, card.New = &scanned, digest.Coverage, digest.Projects, digest.New
	}
	return card, true
}

// ConfigureAssistantLibraryRoots binds the host's native chooser and a scoped
// token issuer, never an HTTP-supplied directory. The strict installed-provider
// check lives inside the Store used by both reviews and filesystem operations.
func (h *Handler) ConfigureAssistantLibraryRoots(picker projectlibrary.FolderPicker,
	selections *pathselection.Store, guards folderpath.RootGuards) {
	if h == nil || h.workspaceTaskStore == nil || picker == nil || selections == nil {
		return
	}
	h.assistantLibraryRoots = projectlibrary.NewRoots(h.assistantLibraryStore(), picker, selections, guards)
}

// HomeSheet is the sheet the Home's pinned installed package declares, or nil.
func (h *Handler) HomeSheet(scope projectlibrary.Scope) *homesheet.Declaration {
	if h == nil || h.workspaceTaskStore == nil {
		return nil
	}
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil || home == nil || home.ID != scope.HomeID {
		return nil
	}
	state := home.GetAssistantProgramState()
	if state == nil {
		return nil
	}
	if key := state.Key.Normalize(); key.PluginID != scope.ProviderID || key.ProgramID != scope.ProgramID {
		return nil
	}
	installed, declaration, ok := h.homeProfilePinned(home)
	if !ok || !installed.Enabled {
		return nil
	}
	return declaration.ProjectSheet
}

// HomeTagsField is the id of the tags field the Home's pinned installed package
// declares, or "" when it declares none, the package is turned off, or the
// scope is not this Home's own.
func (h *Handler) HomeTagsField(scope projectlibrary.Scope) string {
	if h == nil || h.workspaceTaskStore == nil {
		return ""
	}
	home, err := h.workspaceTaskStore.Get(scope.HomeID)
	if err != nil || home == nil || home.ID != scope.HomeID {
		return ""
	}
	state := home.GetAssistantProgramState()
	if state == nil {
		return ""
	}
	if key := state.Key.Normalize(); key.PluginID != scope.ProviderID || key.ProgramID != scope.ProgramID {
		return ""
	}
	tags, declared := h.projectCardWords(home).TagsField()
	if !declared {
		return ""
	}
	return tags.ID
}

// HomeDeclaresSheet reports whether there is one.
func (h *Handler) HomeDeclaresSheet(scope projectlibrary.Scope) bool {
	return h.HomeSheet(scope) != nil
}

// SetFillHost lets the Home's manager and owner ask for its sheet to be filled
// (docs/architecture/home-sheet.md), and returns the runner (nil when the
// library is not configured). The caller sweeps requests a previous process left
// working.
func (h *Handler) SetFillHost(host projectlibrary.FillHost) *projectlibrary.FillRunner {
	if h == nil || h.assistantLibraryRoots == nil {
		return nil
	}
	if host.Sheet == nil {
		host.Sheet = h.HomeSheet
	}
	h.fillRunner = projectlibrary.NewFillRunner(h.assistantLibraryRoots, host)
	return h.fillRunner
}

// FillRunner is the runner SetFillHost made, or nil.
func (h *Handler) FillRunner() *projectlibrary.FillRunner {
	if h == nil {
		return nil
	}
	return h.fillRunner
}

// HomeFill is how the filling in of a Base's projects stands, for its plugin
// page (the home.fill read): the runner's glance over the standing the Base's
// summary words Team and settings' line from. Quiet without a runner.
func (h *Handler) HomeFill(scope projectlibrary.Scope) projectlibrary.FillGlance {
	return h.FillRunner().Glance(scope)
}

func (h *Handler) SetAssistantLibraryPortfolioResolver(resolver projectlibrary.PortfolioRootResolver) {
	if h != nil {
		h.assistantLibraryOfferResolver = resolver
	}
}

// assistantLibraryScope is host-derived from the exact authenticated Home.
// A linked project's workspace URL never grants access to the owner's catalog.
func (h *Handler) assistantLibraryScope(w http.ResponseWriter, r *http.Request) (projectlibrary.Scope, *workspace.Workspace, bool) {
	if h == nil || h.workspaceTaskStore == nil || h.currentUserID == nil {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return projectlibrary.Scope{}, nil, false
	}
	owner, err := h.currentUserID(r.Context())
	if err != nil || strings.TrimSpace(owner) == "" {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return projectlibrary.Scope{}, nil, false
	}
	id := strings.TrimSpace(r.PathValue("workspaceID"))
	station, err := h.workspaceTaskStore.Get(id)
	if err != nil || station == nil || station.ID != id || station.OwnerUserID != owner {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return projectlibrary.Scope{}, nil, false
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.Key.Normalize().OwnerUserID != owner {
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
		return projectlibrary.Scope{}, nil, false
	}
	key := state.Key.Normalize()
	return projectlibrary.Scope{OwnerUserID: owner, HomeID: station.ID,
		ProviderID: key.PluginID, ProgramID: key.ProgramID}, station, true
}

func respondLibraryReadError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projectlibrary.ErrNotInitialized), errors.Is(err, projectlibrary.ErrConflict):
		_ = orihttp.RespondConflict(w, "Project library changed or is not initialized")
	case errors.Is(err, projectlibrary.ErrLimit):
		_ = orihttp.RespondBadRequest(w, "Project library page limit exceeded")
	default:
		_ = orihttp.RespondNotFound(w, "Project library is unavailable")
	}
}

// The canonical store owns workspace/link records. The folder store only
// resolves the existing disk directory for the shared folder-owner check.
// Never inspect stale workspace/link metadata from the raw folder mirror.
type libraryFolderOwners struct {
	workspace.Store
	folders *workspace.FileStore
}

func (s libraryFolderOwners) GetFolderPath(id string) (string, error) {
	return s.folders.GetFolderPath(id)
}

// The primary is authoritative for identity and links. Canonical template
// provenance and the existing-file locator live in workspace.json; forward
// only the folder-reader interface the shared creator uses for that overlay.
func (s libraryFolderOwners) GetFolderWorkspace(id string) (*workspace.Workspace, error) {
	return s.folders.GetFolderWorkspace(id)
}

// GetAssistantLibraryActivation reports only read-only setup eligibility. It
// neither issues a child selection nor creates a project; creator review and
// commit must repeat all checks against current installed/source evidence.
func (h *Handler) GetAssistantLibraryActivation(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" || h.assistantLibraryRoots == nil || h.installedPluginLister == nil ||
		h.workspaceStore == nil || h.workspaceTaskStore == nil {
		_ = orihttp.RespondNotFound(w, "Library project setup is unavailable")
		return
	}
	var owners projectconnection.FolderOwnerStore = libraryFolderOwners{Store: h.workspaceTaskStore, folders: h.workspaceStore}
	inspector := projectlibrary.NewActivationInspector(h.assistantLibraryStore(), h.assistantLibraryRoots,
		h.installedPluginLister, owners)
	result, err := inspector.OwnerMapEligibility(r.Context(), scope, r.PathValue("entryID"))
	if err != nil {
		if errors.Is(err, projectlibrary.ErrConflict) {
			_ = orihttp.RespondNotFound(w, "Library project not found")
		} else {
			respondLibraryReadError(w, err)
		}
		return
	}
	_ = orihttp.RespondSuccess(w, libraryActivationResponse{
		ActivationEligibility: result,
		IntegrationOffer:      libraryIntegrationOfferFor(result, hostPlatform()),
	})
}

// ListAssistantLibraryRoots projects at most 20 source grants and one bounded
// scan summary per root. Only the authenticated owner sees exact root paths.
func (h *Handler) ListAssistantLibraryRoots(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(r.URL.RawQuery) > 256 {
		_ = orihttp.RespondBadRequest(w, "Invalid root page")
		return
	}
	for name, input := range values {
		if name != "offset" || len(input) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid root page")
			return
		}
	}
	offset := 0
	if raw := values.Get("offset"); raw != "" {
		offset, err = strconv.Atoi(raw)
		if err != nil || offset < 0 || offset > 64 {
			_ = orihttp.RespondBadRequest(w, "Invalid root page")
			return
		}
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		if errors.Is(err, projectlibrary.ErrNotInitialized) {
			_ = orihttp.RespondSuccess(w, map[string]any{"initialized": false,
				"provider_read_only": !h.assistantLibraryProviderEvidence(scope, station),
				"picker_available":   h.assistantLibraryRoots.PickerAvailable(),
				"song_details":       h.librarySongDetailsFor(station)})
			return
		}
		respondLibraryReadError(w, err)
		return
	}
	type scanCard struct {
		IncludeSubfolders bool      `json:"include_subfolders,omitempty"`
		ID                string    `json:"id"`
		Status            string    `json:"status"`
		CutOff            bool      `json:"cut_off,omitempty"` // still "running", but Ori stopped meanwhile
		StartedAt         time.Time `json:"started_at"`
		Scope             string    `json:"scope,omitempty"`
		PartialReason     string    `json:"partial_reason,omitempty"`
		Entries           int       `json:"entries_seen"`
		Skipped           int       `json:"skipped_entries"`
		Projects          *int      `json:"projects_found,omitempty"`
	}
	type rootCard struct {
		ID          string     `json:"id"`
		Path        string     `json:"path"`
		Revision    int64      `json:"revision"`
		RevokedAt   *time.Time `json:"revoked_at,omitempty"`
		NeedsReview bool       `json:"needs_review,omitempty"`
		HasScopes   bool       `json:"has_scopes,omitempty"`
		LastScan    *scanCard  `json:"last_scan,omitempty"`
	}
	rows := make([]rootCard, 0, 20)
	for i := offset; i < len(doc.Roots) && i < offset+20; i++ {
		root := doc.Roots[i]
		row := rootCard{ID: root.ID, Path: root.Path, Revision: root.Revision, RevokedAt: root.RevokedAt}
		for _, scan := range doc.Scans {
			if scan.RootID == root.ID && scan.RootRevision == root.Revision &&
				(scan.Status == "complete" || scan.Status == "partial") && len(scan.KnownScopes) > 0 {
				row.HasScopes = true
				break
			}
		}
		for _, inactive := range station.GetAssistantProgramState().ProjectLibraryInactiveRoots {
			if inactive == root.ID {
				row.NeedsReview = true
				break
			}
		}
		for j := len(doc.Scans) - 1; j >= 0; j-- {
			if doc.Scans[j].RootID != root.ID {
				continue
			}
			scan := doc.Scans[j]
			row.LastScan = &scanCard{IncludeSubfolders: scan.IncludeSubfolders, ID: scan.ID, Status: scan.Status, CutOff: scan.CutOff(time.Now()), StartedAt: scan.StartedAt, Scope: scan.Scope, PartialReason: scan.PartialReason, Entries: scan.EntriesSeen, Skipped: scan.SkippedLinks + scan.SkippedOther}
			if doc.Digest != nil && doc.Digest.ScanID == scan.ID {
				found := doc.Digest.Projects + doc.Digest.LeftOut
				row.LastScan.Projects = &found
			}
			break
		}
		rows = append(rows, row)
	}
	treeScope, treeLimit := projectlibrary.TreeScanDisclosure(station.GetAssistantProgramState().GetSongDetailsConsent())
	_ = orihttp.RespondSuccess(w, map[string]any{"initialized": true, "revision": doc.Revision,
		"tree_scan_scope": treeScope, "tree_scan_limit": treeLimit,
		"total_roots": len(doc.Roots), "roots": rows, "formats": folderdigest.ProjectFormatOptions(), "next_offset": func() int {
			if offset+len(rows) < len(doc.Roots) {
				return offset + len(rows)
			}
			return 0
		}(), "provider_read_only": !h.assistantLibraryProviderEvidence(scope, station),
		"picker_available": h.assistantLibraryRoots.PickerAvailable(),
		// The shared-assistant and song-details switches ride this read: no
		// extra fetch on load.
		"sharing": h.librarySharing(scope, station), "more_sharing": h.librarySharingMore(scope, station),
		"song_details": h.librarySongDetailsFor(station),
		"columns":      h.libraryColumns(station)})
}

// libraryColumns are the columns a Home's Songs list shows after Name
// (home-songs-list B6): its declared tree's, in their declared order and as
// Files shows them now (the number columns only while song details are on),
// or Last saved alone for a Home that declares no tree.
func (h *Handler) libraryColumns(home *workspace.Workspace) []filesTreeColumn {
	if tree := h.homeFileTree(home); tree != nil && len(tree.Columns) > 0 {
		return tree.Columns
	}
	return []filesTreeColumn{{ID: plugin.TreeColumnLastSaved, Label: "Last saved", Kind: plugin.TreeColumnLastSaved}}
}

// ListAssistantLibraryScanScopes is a read-only, revision-bound page of
// server-known narrower choices, not a filesystem walk or a path selector.
func (h *Handler) ListAssistantLibraryScanScopes(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if len(r.URL.RawQuery) > 256 || h.assistantLibraryRoots == nil {
		_ = orihttp.RespondBadRequest(w, "Invalid scan scope page")
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(values["if_revision"]) != 1 || values.Get("if_revision") == "" {
		_ = orihttp.RespondBadRequest(w, "Invalid scan scope page")
		return
	}
	for name, input := range values {
		if (name != "if_revision" && name != "offset") || len(input) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid scan scope page")
			return
		}
	}
	revision, err := strconv.ParseInt(values.Get("if_revision"), 10, 64)
	if err != nil || revision <= 0 {
		_ = orihttp.RespondBadRequest(w, "Invalid scan scope page")
		return
	}
	offset := 0
	if raw := values.Get("offset"); raw != "" {
		offset, err = strconv.Atoi(raw)
		if err != nil || offset < 0 || offset > 512*1024 {
			_ = orihttp.RespondBadRequest(w, "Invalid scan scope page")
			return
		}
	}
	rootID := r.PathValue("rootID")
	if !h.libraryRootExists(w, scope, rootID) {
		return
	}
	page, err := h.assistantLibraryRoots.ListScanScopes(scope, rootID, revision, offset)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, page)
}

// The owner's UI gets presentation only, not signing or service metadata.
// The click handler derives its own app from the authenticated Home.
type projectAppDisplay struct {
	Name          string `json:"name"`
	Format        string `json:"format"`
	RecentPanelID string `json:"recent_panel_id"`
}

func libraryProjectApp(scope projectlibrary.Scope) *projectAppDisplay {
	app, ok := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID)
	if !ok {
		return nil
	}
	return &projectAppDisplay{Name: app.Name, Format: app.Format, RecentPanelID: app.RecentPanelID()}
}

func (h *Handler) SearchAssistantLibrary(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if len(r.URL.RawQuery) > 4096 {
		_ = orihttp.RespondBadRequest(w, "Invalid library search")
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, "Invalid library search")
		return
	}
	allowed := map[string]bool{"text": true, "stage": true, "status": true, "format": true,
		"connection": true, "availability": true, "root_id": true, "priority": true,
		"sort": true, "direction": true, "page_size": true, "cursor": true,
		"view": true, "collection_id": true, "collection_revision": true, "folder_sections": true,
		// The Songs dialog's headings (home-songs-group); the library refuses
		// them on any read but the owner's own (folder_sections=1).
		"group": true, "heading": true, "time_zone": true, "song": true}
	// The number columns the Home's declared tree shows now (home-songs-list
	// B6–B8): only these sort the list or take a range. Ori names none of them;
	// the library reads each by its declared ID.
	tree := h.homeFileTree(station)
	shown := map[string]bool{}
	if tree != nil {
		for _, column := range tree.Columns {
			if projectlibrary.NumberColumn(column.ID) {
				shown[column.ID] = true
			}
		}
	}
	ranges := map[string]*projectlibrary.ColumnRange{}
	for name, values := range values {
		if column, end, ok := rangeParam(name); ok && shown[column] && len(values) == 1 {
			value, err := strconv.ParseFloat(values[0], 64)
			if err != nil {
				_ = orihttp.RespondBadRequest(w, "Invalid library range")
				return
			}
			if ranges[column] == nil {
				ranges[column] = &projectlibrary.ColumnRange{Column: column}
			}
			if end == "min" {
				ranges[column].Min = &value
			} else {
				ranges[column].Max = &value
			}
			continue
		}
		if !allowed[name] || len(values) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid library search")
			return
		}
	}
	if sort := values.Get("sort"); projectlibrary.NumberColumn(sort) && !shown[sort] {
		_ = orihttp.RespondBadRequest(w, "This Base's list has no such column")
		return
	}
	query := projectlibrary.Search{View: values.Get("view"), CollectionID: values.Get("collection_id"),
		Text: values.Get("text"), Stage: values.Get("stage"),
		Status: values.Get("status"), Format: values.Get("format"), Connection: values.Get("connection"),
		Availability: values.Get("availability"), RootID: values.Get("root_id"), Sort: values.Get("sort"),
		Direction: values.Get("direction"), Cursor: values.Get("cursor"),
		Group: values.Get("group"), Heading: values.Get("heading"), TimeZone: values.Get("time_zone"), Song: values.Get("song")}
	for _, r := range ranges {
		query.Ranges = append(query.Ranges, *r)
	}
	if raw, present := values["collection_revision"]; present {
		value, err := strconv.ParseInt(raw[0], 10, 64)
		if err != nil || value < 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid collection revision")
			return
		}
		query.CollectionRevision = value
	}
	if raw := values.Get("priority"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil {
			_ = orihttp.RespondBadRequest(w, "Invalid library priority")
			return
		}
		query.Priority = &value
	}
	if raw := values.Get("page_size"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid library page size")
			return
		}
		query.PageSize = value
	}
	readPage := h.assistantLibraryStore().Query
	var app *projectAppDisplay
	if values.Has("folder_sections") {
		if values.Get("folder_sections") != "1" {
			_ = orihttp.RespondBadRequest(w, "Invalid folder sections option")
			return
		}
		readPage = h.assistantLibraryStore().QueryFolderSections
		app = libraryProjectApp(scope)
		query.Stars = isMusicBase(scope)
		// The owner's list carries each song's tags and the tags in use, when
		// the Home's words declare a tags field (home-songs-style).
		if tags, declared := h.projectCardWords(station).TagsField(); declared {
			query.TagsField = tags.ID
			// And the Base's list of words by kind, when the field declares
			// kinds (tags-by-kind): on this owner's read only.
			query.TagKinds = tags.TagKinds
		}
	}
	page, err := readPage(scope, query)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	page.ProviderReadOnly = !h.assistantLibraryProviderEvidence(scope, station)
	if !page.ProviderReadOnly {
		h.markOpenableRows(scope, station, page.Rows)
	}
	// The owner's list says which formats a song can go on the map in: each
	// song by its own team (plain-song-team R8 to R11).
	var formats *songFormats
	if values.Has("folder_sections") {
		if read, ok := h.songTeamFormats(scope, station); ok {
			formats = &read
		}
	}
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.SearchPage
		ProjectApp  *projectAppDisplay `json:"project_app,omitempty"`
		SongFormats *songFormats       `json:"song_formats,omitempty"`
	}{page, app, formats})
}

// rangeParam reads a range parameter's column and end: "min_tempo_bpm" is the
// lowest Tempo. The caller checks that the Home shows that column.
func rangeParam(name string) (column, end string, ok bool) {
	for _, prefix := range []string{"min_", "max_"} {
		if rest, found := strings.CutPrefix(name, prefix); found && rest != "" {
			return rest, prefix[:3], true
		}
	}
	return "", "", false
}

// markOpenableRows sets CanOpen from one read of the installed song teams: a
// connected row opens its workspace, a catalog-only row with an available
// source in a format exactly one team opens gets one (plain-song-team R8, R10).
// Nothing is read from disk; the open action itself repeats every check.
func (h *Handler) markOpenableRows(scope projectlibrary.Scope, station *workspace.Workspace, rows []projectlibrary.SearchRow) {
	// Each song on the map is told the app its own bound file opens in.
	projectlibrary.MarkSongApps(scope, rows)
	formats, _ := h.songTeamFormats(scope, station)
	opens := formats.One
	for i := range rows {
		row := &rows[i]
		switch row.Connection {
		case "connected":
			row.CanOpen = true
		case "catalog_only":
			available := row.Availability == "available" || row.Availability == "ambiguous"
			row.CanOpen = slices.Contains(opens, row.Format) && available
			row.CanCheckTools = available && !row.CanOpen && libraryFormatOffer(row.Format, hostPlatform()) != nil
		}
	}
}

func (h *Handler) GetAssistantLibraryProject(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	// The shelf's own read shows the plugin fields the Home's words declare.
	detail, err := h.assistantLibraryStore().DetailWithWords(scope, r.PathValue("entryID"), h.projectCardWords(station))
	if err != nil {
		if errors.Is(err, projectlibrary.ErrConflict) {
			_ = orihttp.RespondNotFound(w, "Library project not found")
		} else {
			respondLibraryReadError(w, err)
		}
		return
	}
	detail.ProviderReadOnly = !h.assistantLibraryProviderEvidence(scope, station)
	if !detail.ProviderReadOnly && detail.Row.Connection == "catalog_only" {
		// Preview uses the shelf's metadata-only hint. Live source verification
		// belongs to the setup sheet, not to selecting a search result.
		rows := []projectlibrary.SearchRow{detail.Row}
		h.markOpenableRows(scope, station, rows)
		detail.Row = rows[0]
	}
	if !detail.ProviderReadOnly && detail.Row.Connection == "connected" {
		// The pane's main button: the app the song's own file opens in.
		rows := []projectlibrary.SearchRow{detail.Row}
		projectlibrary.MarkSongApps(scope, rows)
		detail.Row = rows[0]
	}
	// Only the owner's session form gets this optional suggestion. It isn't
	// song metadata, a proposal or a saved session.
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.Detail
		StudioGoal string `json:"studio_goal,omitempty"`
	}{detail, studioGoal(station.GetAssistantProgramState(), "")})
}

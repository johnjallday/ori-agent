package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/homeprofile"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Home profile card: what a Home knows about where its owner works, under
// the rows the Home's package declares. Every route is the owner's, on that
// exact Home; a linked project, another person's Home or any other workspace
// is a 404. Nothing here is an agent tool.

// HomeProfiles returns the profile service bound to this handler's stores and
// installed packages. Each dependency is resolved when it is used, so a plugin
// installed or disabled after startup is seen.
func (h *Handler) HomeProfiles() *homeprofile.Service {
	if h == nil {
		return nil
	}
	return homeprofile.New(homeprofile.Dependencies{
		Workspaces:       h.workspaceTaskStore,
		Declared:         h.homeProfileDeclared,
		Writable:         h.assistantHomeProviderAvailable,
		InstalledApps:    h.homeProfileInstalledApps,
		LibraryFormats:   h.homeProfileLibraryFormats,
		TimeSignatures:   h.homeProfileTimeSignatures,
		TemplatesApp:     h.homeProfileTemplatesApp,
		ReadFacts:        h.homeProfileReadFacts,
		StudioManager:    h.studioManagerName,
		StudioFolder:     h.homeStudioFolder,
		CatalogTemplates: h.homeStudioCatalog,
		WithCatalogLock:  h.withStudioCatalogLock,
	})
}

// Studio setup works before hiring. A proposed primary name or another
// workspace's agent with the same name is not this Base's Manager.
func (h *Handler) studioManagerName(home *workspace.Workspace) string {
	if manager := h.studioManager(home); manager != nil {
		return manager.Name
	}
	return ""
}

func (h *Handler) studioManager(home *workspace.Workspace) *libraryLeadView {
	name := projectlibrary.BoundManagerName(home)
	if name == "" {
		return nil
	}
	local, found, err := h.workspaceTaskStore.GetWorkspaceAgent(home.ID, name)
	if err != nil || !found || local == nil || local.Status == types.AgentStatusDisabled {
		return nil
	}
	return &libraryLeadView{Name: name, Role: string(local.Role), Appearance: local.Appearance}
}

// Resolve the Studio from the owner's Base, never from a submitted ID.
func (h *Handler) homeStudioRows(home *workspace.Workspace) ([]resourceWorkspaceSummary, error) {
	installed, err := h.installedPluginLister.List()
	if err != nil {
		return nil, err
	}
	return resourceWorkspaceSummaries(workspace.NewAssistantProgramStore(h.workspaceTaskStore), installed, home, home.GetAssistantProgramState())
}

// Match the selected DAW's provider and resource blueprint, not a display
// label. A folder-capable scripts category is not a template destination.
func (h *Handler) homeStudioFolder(home *workspace.Workspace) *homeprofile.StudioFolder {
	_, provider, ok := h.homeProfileFactsPlugin(home)
	if !ok || !provider.Enabled || h.catalogFolderCheck() == nil || h.ResourceCatalogs() == nil {
		return nil
	}
	catalog, err := provider.WorkspaceSurfaces.ResourceCatalogDeclaration()
	if err != nil || catalog == nil || !serviceArtifactAvailable(provider, catalog.ServiceID) {
		return nil
	}
	rows, err := h.homeStudioRows(home)
	if err != nil {
		return nil
	}
	for _, row := range rows {
		if !strings.EqualFold(row.Attachment.ProviderPluginID, provider.Name) || row.Attachment.BlueprintID != catalog.BlueprintID {
			continue
		}
		for _, category := range catalog.FolderCategories() {
			if category.ProfileRow != resourcecatalog.ProfileRowTemplates {
				continue
			}
			target := &homeprofile.StudioFolder{Label: row.Attachment.Label, Category: category.ID}
			switch {
			case row.State == resourceWorkspaceAvailable && row.Workspace != nil:
				target.StudioID, target.URL = row.Workspace.ID, row.Workspace.URL
			case row.State == resourceWorkspaceNotCreated && row.TemplateID != "":
				target.TemplateID = row.TemplateID
			default:
				return nil
			}
			return target
		}
	}
	return nil
}

func (h *Handler) homeStudioIDs(home *workspace.Workspace) ([]string, error) {
	rows, err := h.homeStudioRows(home)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, row := range rows {
		if row.Workspace != nil {
			ids = append(ids, row.Workspace.ID)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil
}

func (h *Handler) withStudioCatalogLock(home *workspace.Workspace, save func() error) error {
	ids, err := h.homeStudioIDs(home)
	if err != nil {
		return homeprofile.ErrChanged
	}
	if len(ids) == 0 {
		return save()
	}
	catalogs := h.ResourceCatalogs()
	if catalogs == nil {
		return homeprofile.ErrChanged
	}
	return catalogs.WithProfileLock(home.OwnerUserID, home.ID, ids, save)
}

func (h *Handler) homeStudioCatalog(home *workspace.Workspace) *workspace.StudioListing {
	unavailable := &workspace.StudioListing{Source: "catalog", Unavailable: true}
	ids, err := h.homeStudioIDs(home)
	if err != nil {
		return unavailable
	}
	var keep []workspace.StudioPick
	if profile := home.GetAssistantProgramState().GetHomeProfile(); profile != nil {
		if profile.Studio != nil {
			keep = append(keep, profile.Studio.Templates.Picks...)
		}
		if draft := profile.StudioDraft; draft != nil && draft.Templates != nil {
			keep = append(keep, draft.Templates.Picks...)
		}
	}
	for _, id := range ids {
		catalogs := h.ResourceCatalogs()
		if catalogs == nil {
			return unavailable
		}
		listing, err := catalogs.ProfileTemplates(home.OwnerUserID, home.ID, id, keep...)
		if err != nil {
			return unavailable
		}
		if listing != nil {
			return listing
		}
	}
	return nil
}

// SetHomeProfileFacts supplies the call to an installed project plugin's
// declared facts operation.
func (h *Handler) SetHomeProfileFacts(call func(context.Context, plugin.InstalledPlugin, json.RawMessage) (json.RawMessage, error)) {
	if h != nil {
		h.homeProfileFacts = call
	}
}

// homeProfileFactsPlugin finds the application whose templates this Home can
// list and the project plugin behind it. The Home's declaration names the
// project plugins it accepts; the reviewed registry says which integration
// each one is; the host's tool table says which application that integration
// works with and what its template folders are called. installed is the zero
// value when that plugin is not installed and enabled.
func (h *Handler) homeProfileFactsPlugin(home *workspace.Workspace) (folderdigest.Tool, plugin.InstalledPlugin, bool) {
	_, declaration, ok := h.homeProfilePinned(home)
	if !ok {
		return folderdigest.Tool{}, plugin.InstalledPlugin{}, false
	}
	installed, err := h.installedPluginLister.List()
	if err != nil {
		installed = nil
	}
	for _, allowed := range declaration.AllowedProjectAttachments {
		entry, reviewed := reviewedintegration.ForPlugin(allowed.ProviderPluginID)
		if !reviewed {
			continue
		}
		tool, found := folderdigest.TemplatesToolForIntegration(entry.Key)
		if !found {
			continue
		}
		for _, candidate := range installed {
			if candidate.Enabled && strings.EqualFold(candidate.Name, allowed.ProviderPluginID) {
				return tool, candidate, true
			}
		}
		return tool, plugin.InstalledPlugin{}, true
	}
	return folderdigest.Tool{}, plugin.InstalledPlugin{}, false
}

func (h *Handler) homeProfileTemplatesApp(home *workspace.Workspace) (homeprofile.TemplatesApp, bool) {
	tool, installed, ok := h.homeProfileFactsPlugin(home)
	if !ok {
		return homeprofile.TemplatesApp{}, false
	}
	return homeprofile.TemplatesApp{
		AppID: tool.ToolID, AppName: tool.ToolName, Folders: append([]string(nil), tool.TemplateFolders...),
		PluginInstalled:    installed.Name != "",
		OperationAvailable: h.homeProfileFacts != nil && plugin.DeclaresHomeProfileFacts(installed),
	}, true
}

// homeProfileReadFacts calls the facts operation once. Its one input says
// whether template names are wanted; nothing about the Home is sent.
func (h *Handler) homeProfileReadFacts(ctx context.Context, home *workspace.Workspace, includeTemplates bool) (json.RawMessage, error) {
	_, installed, ok := h.homeProfileFactsPlugin(home)
	if !ok || h.homeProfileFacts == nil || !plugin.DeclaresHomeProfileFacts(installed) {
		return nil, homeprofile.ErrOperationUnavailable
	}
	input, err := json.Marshal(map[string]bool{"include_templates": includeTemplates})
	if err != nil {
		return nil, err
	}
	output, err := h.homeProfileFacts(ctx, installed, input)
	if errors.Is(err, plugin.ErrHomeProfileFactsUnavailable) {
		return nil, homeprofile.ErrOperationUnavailable
	}
	return output, err
}

// SetHomeProfileAppDetector replaces how installed applications are looked
// for. Tests use it; production keeps the computer's Applications folders.
func (h *Handler) SetHomeProfileAppDetector(detect func() []folderdigest.InstalledApp) {
	if h != nil {
		h.homeProfileApps = detect
	}
}

// HomeProfileInstalledApps looks for installed applications the way the Home
// profile does, for a setup plan that words its profile line from them.
func (h *Handler) HomeProfileInstalledApps() []folderdigest.InstalledApp {
	if h == nil {
		return nil
	}
	return h.homeProfileInstalledApps()
}

func (h *Handler) homeProfileInstalledApps() []folderdigest.InstalledApp {
	if h.homeProfileApps != nil {
		return h.homeProfileApps()
	}
	home, err := os.UserHomeDir()
	if err != nil {
		home = ""
	}
	return folderdigest.DetectInstalledApps(home)
}

// homeProfilePinned returns the installed Home declaration the Home's provider
// pin names, with the package that carries it.
func (h *Handler) homeProfilePinned(home *workspace.Workspace) (plugin.InstalledPlugin, projecttemplates.AssistantProgramHome, bool) {
	if h == nil || h.installedPluginLister == nil || home == nil {
		return plugin.InstalledPlugin{}, projecttemplates.AssistantProgramHome{}, false
	}
	state := home.GetAssistantProgramState()
	if state == nil {
		return plugin.InstalledPlugin{}, projecttemplates.AssistantProgramHome{}, false
	}
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	installed, err := h.installedPluginLister.List()
	if err != nil {
		return plugin.InstalledPlugin{}, projecttemplates.AssistantProgramHome{}, false
	}
	return plugin.PinnedHomeDeclaration(installed, owner)
}

func (h *Handler) homeProfileDeclared(home *workspace.Workspace) (homeprofile.Declared, bool) {
	installed, declaration, ok := h.homeProfilePinned(home)
	if !ok || declaration.HomeProfile == nil {
		return homeprofile.Declared{}, false
	}
	return homeprofile.Declared{PluginID: installed.Name, Version: installed.Version, Profile: *declaration.HomeProfile.Clone()}, true
}

// homeProfileLibraryFormats counts the Home's library entries per project
// format. A Home without a readable library counts nothing.
func (h *Handler) homeProfileLibraryFormats(home *workspace.Workspace) map[string]int {
	state := home.GetAssistantProgramState()
	if state == nil || len(state.ProjectLibrary) == 0 {
		return nil
	}
	key := state.Key.Normalize()
	doc, err := h.assistantLibraryStore().Read(projectlibrary.Scope{OwnerUserID: home.OwnerUserID, HomeID: home.ID,
		ProviderID: key.PluginID, ProgramID: key.ProgramID})
	if err != nil {
		return nil
	}
	return doc.FormatCounts()
}

// homeProfileTimeSignatureInput is the blueprint input a new project's time
// signature comes from.
const homeProfileTimeSignatureInput = "time_signature"

// homeProfileTimeSignatures returns the time signatures a new project in this
// Home may start with: the options of that input on the first installed
// blueprint the Home's declaration allows projects from.
func (h *Handler) homeProfileTimeSignatures(home *workspace.Workspace) []homeprofile.Option {
	_, declaration, ok := h.homeProfilePinned(home)
	if !ok {
		return nil
	}
	installed, err := h.installedPluginLister.List()
	if err != nil {
		return nil
	}
	for _, allowed := range declaration.AllowedProjectAttachments {
		for _, candidate := range installed {
			if !candidate.Enabled || !strings.EqualFold(candidate.Name, allowed.ProviderPluginID) {
				continue
			}
			for _, blueprint := range candidate.ResolvedBlueprints {
				if blueprint.ID != allowed.BlueprintID || blueprint.Template.Inputs == nil {
					continue
				}
				for _, field := range blueprint.Template.Inputs.Fields {
					if field.ID != homeProfileTimeSignatureInput || field.Type != projecttemplates.InputFieldSelect {
						continue
					}
					options := make([]homeprofile.Option, 0, len(field.Options))
					for _, option := range field.Options {
						options = append(options, homeprofile.Option{Value: option.Value, Label: option.Label})
					}
					return options
				}
			}
		}
	}
	return nil
}

// homeProfileOwner resolves the signed-in owner and the Home id of a profile
// route. The service checks that the workspace is that owner's Home.
func (h *Handler) homeProfileOwner(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	if h == nil || h.workspaceTaskStore == nil || h.currentUserID == nil {
		respondHomeProfileNotFound(w)
		return "", "", false
	}
	owner, err := h.currentUserID(r.Context())
	homeID := strings.TrimSpace(r.PathValue("workspaceID"))
	if err != nil || strings.TrimSpace(owner) == "" || homeID == "" {
		respondHomeProfileNotFound(w)
		return "", "", false
	}
	return owner, homeID, true
}

func respondHomeProfileNotFound(w http.ResponseWriter) {
	_ = orihttp.RespondNotFound(w, "This Base has no profile")
}

func respondHomeProfileError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, homeprofile.ErrNotFound), errors.Is(err, homeprofile.ErrNotDeclared):
		respondHomeProfileNotFound(w)
	case errors.Is(err, homeprofile.ErrChanged):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("home_profile_changed",
			"This profile changed somewhere else. Reload and try again."))
	case errors.Is(err, homeprofile.ErrReadOnly):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("home_read_only",
			"Saved values are readable; the Base provider is unavailable for changes."))
	case errors.Is(err, homeprofile.ErrOperationUnavailable):
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("plugin_operation_unavailable",
			"The installed project plugin cannot list templates. Update it, then try again."))
	case errors.Is(err, homeprofile.ErrInvalid):
		_ = orihttp.RespondBadRequest(w, "Invalid profile request")
	default:
		logger.Error("Home profile request failed", logger.Fields{"error": err.Error()})
		_ = orihttp.RespondInternalError(w, "The profile could not be saved. Try again.")
	}
}

// GetAssistantProfile handles
// GET /api/workspaces/{workspaceID}/assistant-program/profile. It returns the
// declared rows and the stored values. It detects nothing and reads no folder.
func (h *Handler) GetAssistantProfile(w http.ResponseWriter, r *http.Request) {
	owner, homeID, ok := h.homeProfileOwner(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid profile request")
		return
	}
	view, err := h.HomeProfiles().Read(owner, homeID)
	if err != nil {
		respondHomeProfileError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

// DetectAssistantProfile handles
// POST /api/workspaces/{workspaceID}/assistant-program/profile/detect
// {request_id}: the owner's Detect. It looks for installed applications and
// records them as hints.
func (h *Handler) DetectAssistantProfile(w http.ResponseWriter, r *http.Request) {
	owner, homeID, ok := h.homeProfileOwner(w, r)
	if !ok {
		return
	}
	var request struct {
		RequestID string `json:"request_id"`
		Revision  *int64 `json:"studio_revision"`
	}
	if !decodeStrictAction(w, r, &request, "Invalid profile request") {
		return
	}
	view, err := h.HomeProfiles().AtStudioRevision(request.Revision).Detect(r.Context(), owner, homeID, request.RequestID)
	if err != nil {
		respondHomeProfileError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

// SaveStudioSetup saves one explicit answer on the signed-in owner's Base.
func (h *Handler) SaveStudioSetup(w http.ResponseWriter, r *http.Request) {
	owner, homeID, ok := h.homeProfileOwner(w, r)
	if !ok {
		return
	}
	var request homeprofile.StudioInput
	if !decodeStrictAction(w, r, &request, "Invalid studio setup request") {
		return
	}
	view, err := h.HomeProfiles().SaveStudio(owner, homeID, request)
	if err != nil {
		respondHomeProfileError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

// SetAssistantProfileFields handles
// POST /api/workspaces/{workspaceID}/assistant-program/profile/fields
// {request_id, if_revision, main_app?, defaults?, confirm_apps?, hide_apps?,
// show_apps?}: the owner's confirmations and edits. A stale if_revision is 409
// home_profile_changed; an application that was not detected or a value out
// of bounds is 400.
func (h *Handler) SetAssistantProfileFields(w http.ResponseWriter, r *http.Request) {
	owner, homeID, ok := h.homeProfileOwner(w, r)
	if !ok {
		return
	}
	var request struct {
		RequestID   string                     `json:"request_id"`
		IfRevision  *int64                     `json:"if_revision"`
		MainApp     *string                    `json:"main_app"`
		Defaults    *homeprofile.DefaultsInput `json:"defaults"`
		ConfirmApps []string                   `json:"confirm_apps"`
		HideApps    []string                   `json:"hide_apps"`
		ShowApps    []string                   `json:"show_apps"`
	}
	if !decodeStrictAction(w, r, &request, "Invalid profile request") {
		return
	}
	if request.IfRevision == nil || *request.IfRevision < 0 {
		_ = orihttp.RespondBadRequest(w, "Invalid profile request")
		return
	}
	view, err := h.HomeProfiles().SetFields(owner, homeID, homeprofile.FieldsInput{
		RequestID: request.RequestID, IfRevision: *request.IfRevision,
		MainApp: request.MainApp, Defaults: request.Defaults,
		ConfirmApps: request.ConfirmApps, HideApps: request.HideApps, ShowApps: request.ShowApps,
	})
	if err != nil {
		respondHomeProfileError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, view)
}

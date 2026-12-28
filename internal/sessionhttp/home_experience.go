package sessionhttp

import (
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/homeprofile"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The native owner view is never a dashboard read. No source, prompt, grant,
// arbitrary URL or filesystem path is part of its response.
type homeExperienceView struct {
	GuideRevision int64                         `json:"guide_revision,omitempty"`
	StudioLayout  bool                          `json:"studio_layout,omitempty"`
	StudioSummary *studioRecap                  `json:"studio_summary,omitempty"`
	StudioSetup   string                        `json:"studio_setup,omitempty"`
	Shared        []string                      `json:"shared,omitempty"`
	Filling       bool                          `json:"filling,omitempty"`
	LastFill      *projectlibrary.FillCounts    `json:"last_fill,omitempty"`
	Manual        map[string]string             `json:"manual,omitempty"`
	Words         projectlibrary.Words          `json:"words"`
	WorkspaceID   string                        `json:"workspace_id"`
	Artwork       string                        `json:"artwork"`
	Alt           string                        `json:"alt"`
	Overview      projecttemplates.HomeOverview `json:"overview"`
	Library       projectlibrary.HomeOverview   `json:"library"`
	Lead          *libraryLeadView              `json:"lead,omitempty"`
	ReadOnly      bool                          `json:"read_only"`
	Setup         string                        `json:"setup,omitempty"`
	Listed        *int                          `json:"listed,omitempty"`
	Partial       bool                          `json:"partial,omitempty"`
	DefaultGoal   string                        `json:"default_goal"`
	Steps         []string                      `json:"steps"`
	MusicTools    *musicToolsOffer              `json:"music_tools,omitempty"`
	// Details is the Overview's one line about reading song details, or nil
	// when there is nothing to say: never asked and nothing to read, the owner
	// said Not now, or the Base is read-only.
	Details *homeDetailsView `json:"details,omitempty"`
	// DetailsOn discloses the owner's standing yes to reading song details, so
	// a Base with one never reads as if listing took names only.
	DetailsOn bool `json:"details_on,omitempty"`
	// Collected is the Music Base's newest ideas and references, titles only;
	// nil when they could not be read, which is not the same as none.
	Collected *collectedView `json:"collected,omitempty"`
}

type musicToolsOffer struct {
	libraryIntegrationOffer
	Format string `json:"format"`
}

// homeDetailsView is how reading song details stands for the Overview's one
// line. Offer is the Base's own question, never asked yet; Reading and Read
// follow the newest request under the current grant; Stopped is one that
// ended without finishing, whose own line says what to do.
type homeDetailsView struct {
	State string `json:"state"`
	// Rows is how many songs the reader reads (offer), is reading, or read.
	Rows int `json:"rows"`
	// Read is how many songs' files were read, once a request completed.
	Read int `json:"read,omitempty"`
	// Reader is the app plugin that reads the files, for the question's words.
	Reader string `json:"reader,omitempty"`
	// Filler is the assistant that reads them, while and after it does.
	Filler string `json:"filler,omitempty"`
	// NotRead are the songs no installed reader reaches, by application.
	NotRead []libraryFormatCount `json:"not_read,omitempty"`
}

const (
	homeDetailsOffer   = "offer"
	homeDetailsReading = "reading"
	homeDetailsRead    = "read"
	homeDetailsStopped = "stopped"
)

// homeDetails words the fill's standing for the Overview. A fill status of
// any kind means the owner already answered, so it is never an offer again.
func homeDetails(fill *projectlibrary.FillStatus, question *libraryFillQuestion) *homeDetailsView {
	if fill == nil {
		if question == nil {
			return nil
		}
		return &homeDetailsView{State: homeDetailsOffer, Rows: question.Rows, Reader: question.ReaderName, NotRead: question.NotRead}
	}
	req := fill.Request
	if req == nil {
		return nil
	}
	view := &homeDetailsView{Rows: req.Rows, Filler: req.FillerName}
	switch {
	case !req.Ended():
		view.State = homeDetailsReading
	case req.State == projectlibrary.FillCompleted:
		view.State, view.Read = homeDetailsRead, req.Counts.Filled
	default:
		view.State = homeDetailsStopped
	}
	return view
}

// HasHomeExperience lets the setup receipt use the same checked destination
// as the owner view. It does not override the workspace's saved view.
func (h *Handler) HasHomeExperience(home *workspace.Workspace) bool {
	if h == nil || home == nil {
		return false
	}
	state := home.GetAssistantProgramState()
	if state == nil || !state.PluginAvailable {
		return false
	}
	key := state.Key.Normalize()
	return key.OwnerUserID == home.OwnerUserID && h.homeExperience(projectlibrary.Scope{
		OwnerUserID: key.OwnerUserID, HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID,
	}, home) != nil
}

func (h *Handler) homeExperience(scope projectlibrary.Scope, home *workspace.Workspace) *projecttemplates.HomeExperience {
	if h.installedPluginLister == nil || home.Kind != "group" || home.GetAssistantProjectLink() != nil || home.GetStatus() != workspace.StatusActive {
		return nil
	}
	state := home.GetAssistantProgramState()
	if state == nil || state.Declaration == nil {
		return nil
	}
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	if owner == nil || owner.ProgramID != scope.ProgramID || owner.PluginID != scope.ProviderID {
		return nil
	}
	installed, err := h.installedPluginLister.List()
	if err != nil || !libraryInstallationMatches(home, state, owner, installed) {
		return nil
	}
	return plugin.InstalledHomeExperience(installed, owner)
}

func fillRequest(fill *projectlibrary.FillStatus) *projectlibrary.FillRequest {
	if fill == nil {
		return nil
	}
	return fill.Request
}

// ManagerStudioSetup reports only which setup action the owner can take.
// Chat gets no draft fields and no plugin-supplied instructions.
func (h *Handler) ManagerStudioSetup(home *workspace.Workspace) string {
	if !h.HasHomeExperience(home) {
		return ""
	}
	state := home.GetAssistantProgramState()
	if declared, ok := h.homeProfileDeclared(home); ok && homeprofile.SupportsStudio(state, declared) {
		key := state.Key.Normalize()
		setup, err := h.baseSetupState(projectlibrary.Scope{OwnerUserID: key.OwnerUserID, HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}, home, time.Now())
		if err != nil {
			return ""
		}
		return studioDirection(state, setup.Stage)
	}
	return ""
}

func studioDirection(state *workspace.AssistantProgramState, stage string) string {
	if stage != "" && stage != baseSetupResult {
		return "map"
	}
	return studioSetupState(state)
}

func studioSetupState(state *workspace.AssistantProgramState) string {
	profile := state.GetHomeProfile()
	switch {
	case profile != nil && profile.StudioDraft != nil:
		return "resume"
	case profile == nil || profile.Studio == nil:
		return "start"
	default:
		return "edit"
	}
}

// Keep the Overview compact. The private draft, template picks, paths and
// application detections never enter this projection.
type studioRecap struct {
	Main      string   `json:"main,omitempty"`
	Others    []string `json:"others,omitempty"`
	Templates string   `json:"templates,omitempty"`
	Resources []string `json:"resources,omitempty"`
	Tempo     int      `json:"tempo,omitempty"`
	Goal      string   `json:"goal,omitempty"`
}

func confirmedStudio(profile *workspace.HomeProfile) *studioRecap {
	if profile == nil || profile.Studio == nil || profile.StudioDraft != nil {
		return nil
	}
	studio := profile.Studio
	out := &studioRecap{Templates: studio.Templates.Mode, Resources: slices.Clone(studio.Resources.Items), Goal: studio.Goal.Text}
	for _, app := range profile.VisibleApps() {
		if main := profile.MainApp; main != nil && main.ConfirmedAt != nil && app.ID == main.ID {
			out.Main = app.Name
		} else if app.ConfirmedAt != nil {
			out.Others = append(out.Others, app.Name)
		}
	}
	if defaults := profile.Defaults; defaults != nil && defaults.ConfirmedAt != nil {
		out.Tempo = defaults.TempoBPM
	}
	return out
}

func studioGoal(state *workspace.AssistantProgramState, fallback string) string {
	if profile := state.GetHomeProfile(); profile != nil && profile.Studio != nil && profile.Studio.Goal.Text != "" {
		return profile.Studio.Goal.Text
	}
	return fallback
}

// The bundled plain-song team may be installed even when no team opens
// the listed project format. Suggesting tools for that format does not
// activate a project or grant file access.
func (h *Handler) musicToolsForHome(scope projectlibrary.Scope, home *workspace.Workspace, listed map[string]bool) *musicToolsOffer {
	if scope.ProviderID != musicProviderID || scope.ProgramID != musicProgramID {
		return nil
	}
	app, ok := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID)
	if !ok || !listed[app.Format] || !h.assistantLibraryProviderEvidence(scope, home) {
		return nil
	}
	formats, known := h.songTeamFormats(scope, home)
	if !known || slices.Contains(formats.One, app.Format) || slices.Contains(formats.Ambiguous, app.Format) {
		return nil
	}
	offer := libraryFormatOffer(app.Format, hostPlatform())
	if offer == nil {
		return nil
	}
	return &musicToolsOffer{libraryIntegrationOffer: *offer, Format: app.Format}
}

// GetHomeExperience is the only route for a Base's private presentation.
// A missing or unverified contribution selects the usual workspace UI.
func (h *Handler) GetHomeExperience(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid Base request")
		return
	}
	e := h.homeExperience(scope, home)
	if e == nil {
		_ = orihttp.RespondSuccess(w, map[string]any{"experience": nil})
		return
	}
	state := home.GetAssistantProgramState()
	view := homeExperienceView{
		Words: h.projectCardWords(home), WorkspaceID: home.ID, Artwork: e.Artwork.VerifiedPNG, Alt: e.Artwork.Alt,
		Overview: e.Overview, ReadOnly: !state.PluginAvailable,
		DefaultGoal: studioGoal(state, e.ManagerActions.DefaultGoal), Steps: e.ManagerActions.Steps,
	}
	music := scope.ProviderID == musicProviderID && scope.ProgramID == musicProgramID
	if music {
		// Only the reviewed studio drawing has known furniture coordinates.
		// The verified Home, never this image, supplies all available actions.
		view.StudioLayout = e.Artwork.SHA256 == "a25977849fe22d9a1a32fe267a1a9d528e8ee770d3b0c4950837008ffbd89843"
		view.Lead = h.studioManager(home)
		view.DetailsOn = librarySongDetails(home).State == workspace.SongDetailsOn
	} else {
		view.Lead = h.libraryLead(home)
	}
	if !view.ReadOnly && music {
		if declared, ok := h.homeProfileDeclared(home); ok && homeprofile.SupportsStudio(state, declared) {
			view.StudioSetup = studioSetupState(state)
			if view.Lead != nil {
				view.GuideRevision = state.HomeBindings.StateRevision
			}
			view.StudioSummary = confirmedStudio(state.GetHomeProfile())
		}
	}
	for _, team := range h.sharingTeams(scope, home) {
		if assistant := h.librarySharingFor(home, team); assistant.Hired && assistant.AgentName != "" {
			view.Shared = append(view.Shared, assistant.AgentName)
		}
	}
	setup, err := h.baseSetupState(scope, home, time.Now())
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	view.Setup, view.Listed, view.Partial = setup.Stage, setup.Songs, setup.Partial
	// An unfinished setup has exactly one owner. Its existing recovery path
	// takes precedence over suggestions until the listing has a result.
	var suggestions []projecttemplates.HomeSuggestion
	details := false
	if !view.ReadOnly && (!setup.Open || setup.Stage == baseSetupResult) {
		suggestions = e.ManagerActions.Suggestions
		if slices.ContainsFunc(suggestions, func(rule projecttemplates.HomeSuggestion) bool {
			return rule.Evidence == "details_available"
		}) {
			// Not now ends the question, never a reading the owner started
			// later from Team and settings.
			runner := h.FillRunner()
			fill := runner.Status(scope)
			var question *libraryFillQuestion
			if fill == nil && state.SongDetailsOfferDismissedAt == nil {
				question = h.libraryFillQuestion(r.Context(), home, runner.Offer(scope))
				details = question != nil
			}
			view.Details = homeDetails(fill, question)
			if req := fillRequest(fill); req != nil && state.SongDetailsOfferDismissedAt == nil {
				view.Filling = !req.Ended()
				if req.State == projectlibrary.FillCompleted {
					view.LastFill = &req.Counts
				}
			}
		}
	}
	var tags projectlibrary.WordsField
	if music && !view.ReadOnly {
		tags, _ = view.Words.TagsField()
	}
	view.Library, err = h.assistantLibraryStore().OverviewWithLabels(scope, suggestions, details, tags, e.Overview.Stages)
	if err != nil && !errors.Is(err, projectlibrary.ErrNotInitialized) {
		respondLibraryReadError(w, err)
		return
	}
	if music && h.store != nil {
		if collected, err := h.collected(r.Context(), scope, 0, collectedOverview, ""); err != nil {
			logger.Warn("Failed to read ideas and references for the Overview", logger.Fields{"error": err})
		} else {
			for i := range collected.Items {
				collected.Items[i].Text, collected.Items[i].Clipped = "", false
			}
			view.Collected = &collected
		}
	}
	if !view.ReadOnly && (!setup.Open || setup.Stage == baseSetupResult) && view.Details == nil {
		view.MusicTools = h.musicToolsForHome(scope, home, view.Library.ListedFormats)
	}
	// Keep manual entry points even when no project is recommended. They
	// have no evidence, ranking or preselected project of their own.
	if view.Library.Total > 0 {
		view.Manual = make(map[string]string)
		for _, rule := range suggestions {
			if (rule.Action == "choose_active" || rule.Action == "plan_session") && view.Manual[rule.Action] == "" {
				view.Manual[rule.Action] = rule.Label
			}
		}
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"experience": view})
}

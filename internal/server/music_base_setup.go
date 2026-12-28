package server

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// First steps has no folder offer. Its only possible target is the owner's
// empty, independent Music Home. Keep installation and creation separate so
// a failed creation can resume without installing or staffing anything twice.
type musicBaseSetup struct {
	b       *ServerBuilder
	presses workspace.LockTable
}

type musicBaseRequest struct {
	HQ      string                         `json:"hq"`
	Action  string                         `json:"action"`
	Digest  string                         `json:"digest,omitempty"`
	Request string                         `json:"request,omitempty"`
	Manager *sessionhttp.BaseManagerChoice `json:"base_manager,omitempty"`
}

func (req musicBaseRequest) valid() bool {
	if req.Request != "" {
		id, err := uuid.Parse(req.Request)
		if req.Action != "create" || err != nil || id == uuid.Nil || id.String() != req.Request {
			return false
		}
	}
	if req.HQ == "" || len(req.HQ) > 128 || (req.Manager != nil) != (req.Action == "create") {
		return false
	}
	switch req.Action {
	case "review":
		return req.Digest == ""
	case "install", "create":
		return len(req.Digest) == 64
	}
	return false
}

type musicBasePlan struct {
	ProjectApp string                                          `json:"project_app,omitempty"`
	Step       string                                          `json:"step"`
	Name       string                                          `json:"name"`
	Plugin     personalassistanthttp.FolderHomeProviderPreview `json:"plugin"`
	Digest     string                                          `json:"digest"`
	pin        workspace.AssistantProgramHomeOwner
	template   string
}

func (p musicBasePlan) approval(owner, hq string, generation uint64) string {
	return digestOf(struct {
		Domain, Owner, HQ    string
		Generation           uint64
		Pin                  workspace.AssistantProgramHomeOwner
		Step, Name, Template string
		Plugin               personalassistanthttp.FolderHomeProviderPreview
	}{"empty-music-base/v1", owner, hq, generation, p.pin, p.Step, p.Name, p.template, p.Plugin})
}

var errMusicReview = homeChoiceRefusal("Couldn’t verify Music Project Management. Check the connection and review setup again.")

func (m *musicBaseSetup) plan(ctx context.Context, owner, hq string, provider reviewedintegration.HomeProvider) (musicBasePlan, error) {
	var p musicBasePlan
	b := m.b
	if b.folderSetupHost == nil || b.sessionHandler == nil || b.pluginHandler == nil {
		return p, errMusicReview
	}
	if station, err := b.folderSetupHost.station(owner, provider); err != nil || station != nil {
		return p, homeChoiceRefusal("Check your map for an existing Music Production Base before continuing.")
	}
	installed, err := b.pluginHandler.Manager().List()
	if err != nil {
		return p, errMusicReview
	}
	var generation uint64
	var decl *projecttemplates.AssistantProgramHome
	// A working, reviewed installation must also work offline. Old or disabled
	// packages still go through the reviewed release resolver below.
	for _, entry := range installed {
		if entry.Name != provider.PluginID {
			continue
		}
		generation = entry.EvidenceGeneration()
		order, ok := reviewedintegration.CompareVersions(entry.Version, provider.MinimumVersion)
		if entry.Enabled && entry.Format == provider.SourceFormat && ok && order >= 0 && provider.ReleaseEntry().IsPinnedSource(entry.Source) {
			decl = providerHome(entry.WorkspaceSurfaces, provider)
			p.Plugin = personalassistanthttp.FolderHomeProviderPreview{PluginID: entry.Name, Version: entry.Version, Source: entry.Source, Installed: true, Ready: true}
		}
	}
	if decl == nil {
		p.Plugin, decl, err = (folderHomeProviderSetup{b}).previewHome(ctx, provider.Key)
		if err != nil || decl == nil || p.Plugin.HomeUpgrade != nil {
			return p, errMusicReview
		}
	}
	if app, ok := folderdigest.ProjectAppForHome(provider.PluginID, provider.ProgramID); ok {
		p.ProjectApp = app.Name
	}
	p.Step = pluginStep(&p.Plugin)
	p.pin = workspace.AssistantProgramHomeOwner{PluginID: provider.PluginID, ProgramID: provider.ProgramID, PluginVersion: p.Plugin.Version, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(*decl)}
	tpl := projecttemplates.AssistantProgramHomeTemplate(*decl, p.pin)
	if p.Plugin.Ready {
		active, err := (&musicHomeChoices{b: b}).installedHomeTemplate(p.pin)
		if err != nil {
			return p, errMusicReview
		}
		tpl = *active
		p.pin = *tpl.ProgramHomeOwner
		p.Step = "ready"
	} else if report, ok := p.Plugin.Disclosure.(plugin.TrustReport); !ok || report.Fingerprint == "" || report.Name != provider.PluginID || p.Plugin.Source == "" {
		return p, errMusicReview
	}
	p.template, p.Name = tpl.ID, strings.TrimSpace(tpl.GroupRequirement.DefaultHomeName)
	if p.Name == "" || b.sessionHandler.WorkspaceNameTaken(ctx, p.Name) {
		return p, homeChoiceRefusal("A workspace already uses this name. Check Music Production on your map.")
	}
	p.Digest = p.approval(owner, hq, generation)
	return p, nil
}

func (s *Server) handleMusicBase(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	owner, ok := s.chatFolderOwner(r)
	if !ok {
		_ = orihttp.RespondForbidden(w, "Open First steps locally in Ori.")
		return
	}
	var req musicBaseRequest
	if decodeStrictTemplateRequest(w, r, &req) != nil || !req.valid() || r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Review Music Production setup again.")
		return
	}
	m := s.musicSetup
	provider, ok := reviewedintegration.HomeProviderFor("music-project-management")
	if !ok || m == nil || m.b == nil || m.b.folderAgentService == nil || m.b.workspaceStore == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, errMusicReview.Error())
		return
	}
	ctx := r.Context()
	b := m.b
	current := func() bool { return ctx.Err() == nil && b.folderAgentService.EverydayHQ(ctx, owner) == req.HQ }
	unlock := m.presses.Lock(provider.Key)
	defer unlock()
	if !current() {
		_ = orihttp.RespondForbidden(w, "Reopen First steps from your Personal HQ.")
		return
	}
	p, err := m.plan(ctx, owner, req.HQ, provider)
	if err != nil {
		_ = orihttp.RespondConflict(w, err.Error())
		return
	}
	if req.Action == "review" {
		_ = orihttp.RespondSuccess(w, p)
		return
	}
	if !current() || p.Digest == "" || req.Digest != p.Digest || (req.Action == "create") != p.Plugin.Ready {
		_ = orihttp.RespondConflict(w, "Music setup changed. Review the new plan before continuing.")
		return
	}
	if req.Action == "install" {
		ready, err := (folderHomeProviderSetup{b}).installPreview(ctx, provider.Key, p.Plugin)
		if err != nil || !ready.Ready {
			_ = orihttp.RespondError(w, http.StatusBadGateway, "Music Project Management couldn’t be enabled. No Base was created. Retry or finish later.")
			return
		}
		b.folderSetupHost.forgetAll()
		next, err := m.plan(ctx, owner, req.HQ, provider)
		if err != nil || !next.Plugin.Ready || next.Plugin.Version != p.Plugin.Version || next.Plugin.Source != p.Plugin.Source || next.pin.DeclarationDigest != p.pin.DeclarationDigest || next.Name != p.Name {
			_ = orihttp.RespondConflict(w, "The plugin changed. Review Music Production before creating the Base.")
			return
		}
		_ = orihttp.RespondSuccess(w, next)
		return
	}
	// Only the normal reviewed Group Template operation may create the Home.
	// Never adopt, initialize or staff a Home created by a concurrent operation.
	h := b.sessionHandler
	review, err := h.ReviewManagedPortfolioHome(ctx, provider.PluginID, req.Manager)
	if err != nil {
		_ = orihttp.RespondConflict(w, "Couldn’t confirm the Music manager. Review the plugin, choose a connected model or an agent with the required skills, and try again.")
		return
	}
	active, verifyErr := (&musicHomeChoices{b: b}).installedHomeTemplate(p.pin)
	if verifyErr != nil || active == nil || active.ProgramHomeOwner == nil || *active.ProgramHomeOwner != p.pin || review.Reuse || review.TemplateID != p.template || review.Name != p.Name || !current() {
		_ = orihttp.RespondConflict(w, "The Base changed. Check your map and try again.")
		return
	}
	key := uuid.NewString()
	if req.Request != "" {
		key = sessionhttp.FirstStepsMusicKey(req.HQ, req.Request)
	}
	const repairManager = "Your Music Base was created. Open it on the map and finish assigning its manager in Team."
	id, err := h.CommitPortfolioHome(ctx, review, key)
	if errors.Is(err, sessionhttp.ErrPortfolioManagerIncomplete) {
		_ = orihttp.RespondConflict(w, repairManager)
		return
	}
	if err != nil {
		var created bool
		id, created, err = h.ObservePortfolioHome(ctx, review, key)
		if err != nil || !created {
			_ = orihttp.RespondConflict(w, "Couldn’t confirm creation. Check your map before retrying.")
			return
		}
	}
	home, err := b.workspaceStore.Get(id)
	if err != nil || home == nil || home.OwnerUserID != owner || home.GetStatus() != workspace.StatusActive || !h.HasHomeExperience(home) {
		_ = orihttp.RespondConflict(w, "Check the new Base on your map before continuing.")
		return
	}
	state := home.GetAssistantProgramState()
	if state == nil || state.HomeProvider == nil || *state.HomeProvider != p.pin {
		_ = orihttp.RespondConflict(w, "The Music plugin changed. Check your Base on the map.")
		return
	}
	if !h.PortfolioManagerReady(home, review) {
		_ = orihttp.RespondConflict(w, repairManager)
		return
	}
	// Start only the empty song list promised by First steps. An interrupted
	// initialization stays a resumable choice in the Base, never a second Base.
	initialized := false
	if token, linked, err := h.ReviewPortfolioLibrary(owner, id); err == nil && linked == 0 && current() {
		initialized = h.CommitPortfolioLibrary(owner, id, token, uuid.NewString()) == nil
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"id": id, "name": home.Name, "folder_slug": home.FolderSlug, "initialized": initialized})
}

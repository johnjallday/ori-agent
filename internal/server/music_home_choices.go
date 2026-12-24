package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A folder with no Base yet gets one review, drawn on the report card as soon
// as it shows, and one press (base-setup-one-press). The review holds nothing
// on the server: its digest binds the press to exactly what it showed. Adding
// the folder to an existing Base keeps its own tokened reviews, because those
// write library receipts.
type musicHomeChoices struct {
	b        *ServerBuilder
	mu       sync.Mutex
	pending  map[string]musicHomeReview
	fallback projectlibrary.PortfolioRootResolver
	// presses runs one Set up Base at a time per workspace, so a repeated press
	// waits for the first and then finds it done.
	presses workspace.LockTable
}
type musicHomeIntent struct {
	Target                    workspace.HomeConversionTarget
	Key                       folderagent.RecordKey
	Revision                  int
	HomeID, HomeRoute         string
	Folder, Workspace, Action string
	// Yes has the press answer the first question too, in the conversion's own
	// write. The digest holds the report's revision from before that write.
	Yes                      bool
	Version, Model, Provider string
	Agents                   string
	// Songs and Noun are what the look counted in the folder, for the card's
	// picture; never part of what a press is bound to.
	Songs int
	Noun  string
	// Pin is the Base's provider pin. Before the plugin is installed it holds
	// only what the reviewed release fixes (plugin, program, version,
	// declaration digest); the press installs, then takes the installed
	// template whose pin agrees on those.
	Pin workspace.AssistantProgramHomeOwner
	// Lead is the Base's lead role the workspace's own manager takes on top of
	// its own definition (base-lead-is-your-manager), instead of a hire. Nil
	// when the declaration has no required primary role.
	Lead *baseLead
	// Hires are the other required roles, still hired.
	Hires []homeHire
	// PluginReview is the plugin step the press runs first, when the plugin is
	// missing, turned off or older; nil when it is ready.
	PluginReview *personalassistanthttp.FolderHomeProviderPreview
	// Tools is the reviewed integration that opens the songs the look found
	// (base-hires-assistant): ready, a step the press runs after the hires,
	// or why it runs none. Nil when no reviewed integration opens them.
	Tools *baseTools
	// Assistant is the Base's shared assistant for those songs, which the
	// press hires once the tools are in place; nil when there is none to
	// offer (no tools step that can run, or a team of more than one role).
	// For a folder of only songs from apps with no plugin of their own it is
	// the Base's own team's (the Song Assistant), which needs no tools.
	Assistant *baseAssistant
	// SongAssistant is the Base's own team's assistant beside Assistant, for a
	// folder that holds both kinds of songs (plain-song-team); nil otherwise.
	SongAssistant *baseAssistant
	// Models is what the "choose-model" step offers while Ori has no default
	// model; DefaultModel names a default that is set but cannot run
	// ("settings-model"). See hire-asks-for-model.
	Models       []folderagent.HireModel
	DefaultModel string
	// ModelFor names the manager the model step is for when it has no model
	// of its own; empty when the step is for the hires.
	ModelFor string
}
type musicHomeReview struct {
	musicHomeIntent
	expires      time.Time
	libraryToken string
}

// The library rechecks this witnessed path with its own root guards and
// picker identity. Do not take a new witness after the owner saw the review.
type reviewedMusicRoot struct {
	target workspace.HomeConversionTarget
}

func (r reviewedMusicRoot) PortfolioRoot(context.Context, string, string, string) (string, string, error) {
	return r.target.Source, r.target.Witness, nil
}

// PortfolioRoot answers the library's pick-offer for offers this type does not
// make: a one-press set-up connects its folder inside the press, so no folder
// offer outlives it. Others go to the personal assistant's resolver.
func (c *musicHomeChoices) PortfolioRoot(ctx context.Context, owner, offer, homeID string) (string, string, error) {
	if c.fallback != nil && !strings.HasPrefix(offer, "music-source-") {
		return c.fallback.PortfolioRoot(ctx, owner, offer, homeID)
	}
	return "", "", folderagent.ErrChoiceLost
}

func homeChoiceRefusal(line string) error {
	return &folderagent.Refusal{Code: "home_review_required", Message: line, Status: 409}
}

// activeTicketRefusal names the ticket that keeps the workspace from being
// converted, from workspace.OpenTicket's answer.
func activeTicketRefusal(title string, waiting, open bool) string {
	title = strings.TrimSpace(title)
	if !open || title == "" {
		return "Finish or stop the running or waiting ticket before converting this workspace."
	}
	state := "is running"
	if waiting {
		state = "is waiting for your choice"
	}
	return "The ticket “" + title + "” " + state + ". Finish or stop it before converting this workspace."
}

// An optional Overview changes only the destination of this press. The
// persisted reference and all existing deep links stay canonical.
func (c *musicHomeChoices) setupRoute(ws *workspace.Workspace) string {
	if route := workspaceRoute(ws.FolderSlug); route != "" {
		if c.b.sessionHandler.HasHomeExperience(ws) {
			return route + "?mode=details"
		}
		return route + "?mode=map"
	}
	return ""
}

// conversionReceipt names the conversion one confirmation made. A press is
// confirmed by its plan's digest, so a repeated press of the same plan finds
// its own receipt on the Base.
func conversionReceipt(confirmation string) string {
	sum := sha256.Sum256([]byte("convert-home/v1:" + confirmation))
	return hex.EncodeToString(sum[:])
}

func (c *musicHomeChoices) intent(ctx context.Context, owner string, key folderagent.RecordKey) (musicHomeIntent, *projecttemplates.AssistantProgramHome, error) {
	return c.intentWith(ctx, owner, key, false)
}

// intentWith is the intent, read as if the first question had its Yes when yes
// is set (the team report's one press). Reading it answers nothing.
func (c *musicHomeChoices) intentWith(ctx context.Context, owner string, key folderagent.RecordKey, yes bool) (musicHomeIntent, *projecttemplates.AssistantProgramHome, error) {
	b := c.b
	p := musicHomeIntent{Yes: yes}
	if b == nil || b.folderSetupHost == nil || b.sessionHandler == nil || b.pluginHandler == nil || b.assistantStaffing == nil || b.runtimeResolver == nil {
		return p, nil, folderagent.ErrUnavailable
	}
	read := b.folderAgentService.HomeSource
	if yes {
		read = b.folderAgentService.HomeSourceWithYes
	}
	rec, source, witness, err := read(owner, key)
	if err != nil {
		return p, nil, err
	}
	ws, err := b.workspaceFileStore.Get(key.WorkspaceID)
	if err != nil || ws == nil || !b.sessionHandler.OrdinaryWorkspace(ws) || ws.OwnerUserID != owner || ws.GetStatus() != workspace.StatusActive || ws.EntryAgentName() != rec.AgentName {
		return p, nil, folderagent.ErrWrongState
	}
	lead, ok := ws.FindUniqueAgentInstance(rec.AgentName, "")
	if !ok {
		return p, nil, folderagent.ErrWrongState
	}
	ref := key.Link
	if ref == "" {
		ref = ws.AnchorDirectoryReferenceID()
	}
	dir, err := ws.GetDirectoryReference(ref)
	if err != nil || dir.Path != source {
		return p, nil, workspace.ErrHomeConversionChanged
	}
	p.Key, p.Folder, p.Workspace, p.Revision = key, rec.FolderName, ws.Name, rec.Revision
	if portfolio := rec.Facts.Portfolio; portfolio != nil {
		p.Songs, p.Noun = portfolio.Count, foldermap.ShapeNoun(portfolio.Shape, portfolio.Count)
	}
	p.Target = workspace.HomeConversionTarget{Owner: owner, WorkspaceID: ws.ID, Lead: rec.AgentName, LeadInstance: lead.ID, Version: ws.Version, Reference: ref, Source: source, Witness: witness, AccessDigest: workspace.HomeConversionAccessDigest(ws)}
	provider, ok := reviewedintegration.HomeProviderFor("music-project-management")
	if !ok {
		return p, nil, folderagent.ErrUnavailable
	}
	station, err := b.folderSetupHost.station(owner, provider)
	if err != nil {
		return p, nil, err
	}
	if station != nil {
		if b.sessionHandler.MapFeedProvider(owner, station) != provider.Key {
			return p, nil, homeChoiceRefusal("The existing Base is not writable. Check its package in Team and settings.")
		}
		p.HomeID, p.HomeRoute = station.ID, workspaceRoute(station.FolderSlug)
		p.Pin = *station.GetAssistantProgramState().HomeProvider
		state, err := b.sessionHandler.PortfolioLibraryState(owner, station.ID, source)
		if err != nil {
			return p, nil, err
		}
		switch {
		case !state.Initialized:
			p.Action = "initialize"
		case state.RootID == "":
			p.Action = "connect"
		default:
			p.Action = "open"
		}
		return p, nil, nil
	}
	own, err := b.workspaceFileStore.GetFolderPath(ws.ID)
	if err != nil {
		return p, nil, err
	}
	if err = workspace.ReviewHomeDisconnect(ws, p.Target, own); err != nil {
		if errors.Is(err, workspace.ErrPromoteActiveWork) {
			return p, nil, homeChoiceRefusal(activeTicketRefusal(workspace.OpenTicket(ws)))
		}
		return p, nil, homeChoiceRefusal(err.Error())
	}
	var names []string
	for _, i := range ws.GetAgentInstances() {
		names = append(names, i.Name)
	}
	sort.Strings(names)
	p.Agents = strings.Join(names, ", ")
	// The manager leads the Base on its own model. Ori's default model runs
	// only a manager with none of its own, and any hire (hire-asks-for-model),
	// so the model step comes first, before the plugin install, when the
	// manager needs it, and after the declaration is read when only a hire does.
	leadProvider, leadModel := c.ownModel(ws.ID, rec.AgentName)
	if (types.Settings{Provider: leadProvider, Model: leadModel}).UsesDefaultModel() && !b.systemModelAvailable() {
		p.ModelFor = rec.AgentName
		return c.modelStep(ctx, p), nil, nil
	}
	preview, decl, err := (folderHomeProviderSetup{b}).previewHome(ctx, provider.Key)
	if err != nil || decl == nil {
		return p, nil, homeChoiceRefusal("The reviewed Music Project Management release could not be verified.")
	}
	p.Version = preview.Version
	p.Pin = workspace.AssistantProgramHomeOwner{PluginID: provider.PluginID, ProgramID: provider.ProgramID, PluginVersion: preview.Version, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(*decl)}
	if preview.Ready {
		tpl, err := c.installedHomeTemplate(p.Pin)
		if err != nil {
			return p, nil, err
		}
		p.Pin = *tpl.ProgramHomeOwner
	} else {
		if preview.HomeUpgrade != nil {
			return p, nil, homeChoiceRefusal("An existing Base uses the installed plugin. Review its upgrade in Team and settings before setting up this Base.")
		}
		p.PluginReview = &preview
	}
	staffer := portfolioHomeStaffing{builder: b}
	for _, hire := range staffer.declaredHires(decl) {
		if role, ok := declaredRole(decl, hire.RoleID); ok && role.Primary && p.Lead == nil {
			p.Lead = &baseLead{RoleID: role.ID, Label: strings.TrimSpace(role.Label), Description: strings.TrimSpace(role.Description),
				Name: rec.AgentName, Instance: lead.ID, Provider: leadProvider, Model: leadModel}
			continue
		}
		hire.Name = workspace.FirstFreeAgentName(hire.Base, staffer.takenAgentName(ws))
		p.Hires = append(p.Hires, hire)
	}
	if p.Lead == nil && len(p.Hires) == 0 {
		return p, nil, folderagent.ErrUnavailable
	}
	p.Tools = c.tools(ctx, owner, rec.Facts, c.assistantLabel(ctx))
	p.Assistant = c.assistant(ctx, p.Tools)
	// Songs from apps with no plugin of their own get the Base's own team's
	// assistant, which needs no tools; a folder of both kinds hires both
	// (plain-song-team R17, R27).
	if own := c.ownAssistant(ctx, provider, preview.Version, preview.Ready, rec.Facts); own != nil {
		if p.Assistant == nil {
			p.Assistant = own
		} else {
			p.SongAssistant = own
		}
	}
	// The assistant is a new hire too: it runs on Ori's default model, so the
	// model step comes first when there is none (hire-asks-for-model).
	if (len(p.Hires) > 0 || p.Assistant != nil) && !b.systemModelAvailable() {
		return c.modelStep(ctx, p), nil, nil
	}
	p.Action = "convert"
	p.Provider, p.Model = b.configManager.GetSystemModel()
	return p, decl, nil
}

// baseLead is the lead role the manager takes and the manager taking it, as
// the card shows them and the press is bound to.
type baseLead struct {
	RoleID, Label, Description string
	Name, Instance             string
	// Provider and Model are the manager's own; empty when Ori's default
	// model runs it.
	Provider, Model string
}

func declaredRole(decl *projecttemplates.AssistantProgramHome, roleID string) (projecttemplates.AssistantProgramHomeRole, bool) {
	if decl == nil {
		return projecttemplates.AssistantProgramHomeRole{}, false
	}
	for _, role := range decl.Roles {
		if role.ID == roleID {
			return role, true
		}
	}
	return projecttemplates.AssistantProgramHomeRole{}, false
}

// modelStep is set-up's model step (hire-asks-for-model) for the intent so
// far: choose a model when one can be offered, else point at Settings. A
// default that is set but cannot run is never replaced by a set-up.
func (c *musicHomeChoices) modelStep(ctx context.Context, p musicHomeIntent) musicHomeIntent {
	b := c.b
	p.Lead, p.Hires, p.PluginReview, p.Tools, p.Assistant, p.SongAssistant, p.Version = nil, nil, nil, nil, nil, nil, ""
	p.Pin = workspace.AssistantProgramHomeOwner{}
	if b.defaultModelSet() {
		provider, model := b.configManager.GetSystemModel()
		p.Action, p.DefaultModel = "settings-model", model+" ("+provider+")"
		return p
	}
	p.Models = (folderAgentHiring{builder: b}).Models(ctx)
	p.Action = "choose-model"
	if len(p.Models) == 0 {
		p.Action = "settings-model"
	}
	return p
}

// ownModel is the model the agent runs on in this workspace by its own
// choice: its workspace copy's (the executable source here), else its saved
// definition's. Empty when it has none and Ori's default model would run it.
func (c *musicHomeChoices) ownModel(workspaceID, name string) (string, string) {
	b := c.b
	if b.workspaceStore != nil {
		if local, found, err := b.workspaceStore.GetWorkspaceAgent(workspaceID, name); err == nil && found && local != nil {
			return strings.TrimSpace(local.Settings.Provider), strings.TrimSpace(local.Settings.Model)
		}
	}
	if b.st != nil {
		if saved, ok := b.st.GetAgent(name); ok && saved != nil {
			return strings.TrimSpace(saved.Settings.Provider), strings.TrimSpace(saved.Settings.Model)
		}
	}
	return "", ""
}

// installedHomeTemplate is the one active installed Base template whose pin
// agrees with pin on what the reviewed release fixes.
func (c *musicHomeChoices) installedHomeTemplate(pin workspace.AssistantProgramHomeOwner) (*projecttemplates.Template, error) {
	installed, err := c.b.pluginHandler.Manager().List()
	if err != nil {
		return nil, err
	}
	var found *projecttemplates.Template
	for _, t := range activePluginProgramHomeTemplates(installed) {
		owner := t.ProgramHomeOwner
		if owner != nil && owner.PluginID == pin.PluginID && owner.ProgramID == pin.ProgramID && owner.PluginVersion == pin.PluginVersion && owner.DeclarationDigest == pin.DeclarationDigest {
			if found != nil {
				return nil, folderagent.ErrUnavailable
			}
			found = &t
		}
	}
	if found == nil {
		return nil, homeChoiceRefusal("The installed Base declaration is not ready.")
	}
	return found, nil
}

// Draw is the card's own first request, made as it is drawn: it must cost
// nothing. A new Base's review already writes nothing; adding the folder to an
// existing Base reviews library steps that write receipts, so the drawn card
// only invites that review ("Review adding folder") and Review runs it.
func (c *musicHomeChoices) Draw(ctx context.Context, owner string, key folderagent.RecordKey) (folderagenthttp.HomeChoice, error) {
	return c.draw(ctx, owner, key, false)
}

// DrawWithYes is the plan as the report's card would draw it once the first
// question has its Yes. It writes and answers nothing.
func (c *musicHomeChoices) DrawWithYes(ctx context.Context, owner string, key folderagent.RecordKey) (folderagenthttp.HomeChoice, error) {
	return c.draw(ctx, owner, key, true)
}

// PressWithYes gives that Yes and sets up the Base on the drawn plan, or does
// neither.
func (c *musicHomeChoices) PressWithYes(ctx context.Context, owner string, key folderagent.RecordKey, digest string) (folderagenthttp.HomeChoice, error) {
	return c.press(ctx, owner, key, folderagenthttp.HomeConfirm{Digest: digest}, true)
}

func (c *musicHomeChoices) draw(ctx context.Context, owner string, key folderagent.RecordKey, yes bool) (folderagenthttp.HomeChoice, error) {
	p, decl, err := c.intentWith(ctx, owner, key, yes)
	if err != nil {
		return folderagenthttp.HomeChoice{}, err
	}
	switch p.Action {
	case "initialize", "connect", "open":
		return folderagenthttp.HomeChoice{
			Title: "Add this folder to your Music Production Base?",
			Lines: []string{
				"Review adding " + p.Folder + " to your existing Base. This workspace stays here with its manager.",
				"Your music files stay where they are.",
			},
			Action: "Review adding folder", Existing: true,
		}, nil
	}
	return c.review(ctx, owner, key, p, decl)
}

func (c *musicHomeChoices) Review(ctx context.Context, owner string, key folderagent.RecordKey) (folderagenthttp.HomeChoice, error) {
	p, decl, err := c.intent(ctx, owner, key)
	if err != nil {
		return folderagenthttp.HomeChoice{}, err
	}
	return c.review(ctx, owner, key, p, decl)
}

func (c *musicHomeChoices) review(ctx context.Context, owner string, key folderagent.RecordKey, p musicHomeIntent, decl *projecttemplates.AssistantProgramHome) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	var err error
	v.Title = "Review Base setup"
	r := musicHomeReview{musicHomeIntent: p, expires: time.Now().Add(10 * time.Minute)}
	h := c.b.sessionHandler
	switch p.Action {
	case "choose-model":
		v = musicModelChoice(p.Models, p.ModelFor)
		v.Digest = p.modelDigest()
		return v, nil
	case "settings-model":
		return musicModelSettings(p.DefaultModel, p.ModelFor), nil
	case "convert":
		return c.setupChoice(p, decl), nil
	case "open":
		v.Title = "Folder already connected"
		v.Lines = []string{p.Folder + " is already connected to your Base. This workspace stays where it is."}
		v.Route = p.HomeRoute
		return v, nil
	case "initialize":
		var count int
		r.libraryToken, count, err = h.ReviewPortfolioLibrary(owner, p.HomeID)
		v.Title = "Add folder to existing Base"
		v.Lines = []string{fmt.Sprintf("Start the existing Base’s library with its %d linked projects. %s stays where it is.", count, p.Workspace), "You’ll review the folder separately. No files are opened or listed."}
		v.Action = "Start library"
	case "connect":
		var path string
		var scan bool
		r.libraryToken, path, scan, err = h.ReviewPortfolioRoot(ctx, owner, p.HomeID, "home-first-"+key.WorkspaceID, reviewedMusicRoot{p.Target})
		if err == nil && (path != p.Target.Source || scan) {
			err = errors.New("folder review changed")
		}
		v.Title = "Add folder to existing Base"
		v.Lines = []string{path, "Connect this folder for discovery only. Listing it takes a separate review. Your workspace, its manager and its files stay where they are."}
		v.Action = "Add folder to existing Base"
	default:
		return v, folderagent.ErrWrongState
	}
	if err != nil {
		return folderagenthttp.HomeChoice{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pending == nil {
		c.pending = map[string]musicHomeReview{}
	}
	for k, e := range c.pending {
		if time.Now().After(e.expires) {
			delete(c.pending, k)
		}
	}
	if len(c.pending) >= 256 {
		return v, homeChoiceRefusal("Too many open Base reviews. Try again when older reviews expire.")
	}
	v.Token = uuid.NewString()
	c.pending[v.Token] = r
	return v, nil
}

// musicModelChoice is set-up's first step on a profile with no default model
// (hire-asks-for-model) when something it sets up would run on that default:
// the manager, when it has no model of its own (lead names it), or the hires.
// The model picked becomes Ori's default, then set-up carries on to its next
// review. Nothing is installed or changed by it.
func musicModelChoice(models []folderagent.HireModel, lead string) folderagenthttp.HomeChoice {
	line := "The Base's new hires run on Ori's default model, and Ori has none yet. The one you choose becomes Ori's default too. You can change it in Settings."
	if lead != "" {
		line = lead + " leads the Base and has no model of its own, so it runs on Ori's default model, and Ori has none yet. The one you choose becomes Ori's default. You can change it in Settings."
	}
	return folderagenthttp.HomeChoice{
		Title:  "Choose a model for your Base",
		Lines:  []string{line},
		Models: models,
		Next:   "Nothing is installed and your workspace does not change in this step.",
		Action: "Use this model",
	}
}

// musicModelSettings is set-up's stop when there is no model it may choose:
// none can be offered, or a default is set that cannot run now, which set-up
// never replaces. It links to Settings and carries no confirmation.
func musicModelSettings(defaultModel, lead string) folderagenthttp.HomeChoice {
	line := "The Base's new hires need a model, and none is set up. Connect a provider and choose a default model in Settings, then review setup again."
	if lead != "" {
		line = lead + " leads the Base and has no model of its own, and Ori has no default model. Give it a model, or connect a provider and choose a default model in Settings, then review setup again."
	}
	if defaultModel != "" {
		who := "The Base's new hires run"
		if lead != "" {
			who = lead + " leads the Base and has no model of its own, so it runs"
		}
		line = who + " on Ori's default model, " + defaultModel + ", which cannot be used right now. Choose another in Settings, then review setup again."
	}
	return folderagenthttp.HomeChoice{
		Title:    "Add a model first",
		Lines:    []string{line, "Your workspace has not changed."},
		Settings: systemModelSettingsURL,
	}
}

// pluginReadyNotice says what the plugin step just did.
func pluginReadyNotice(preview personalassistanthttp.FolderHomeProviderPreview) string {
	const name = "Music Project Management"
	switch {
	case preview.Update:
		return name + " is updated to " + preview.Version + "."
	case preview.Installed:
		return name + " is turned on."
	default:
		return name + " " + preview.Version + " is installed."
	}
}

func (c *musicHomeChoices) Confirm(ctx context.Context, owner string, key folderagent.RecordKey, confirm folderagenthttp.HomeConfirm) (folderagenthttp.HomeChoice, error) {
	if confirm.Digest != "" {
		return c.press(ctx, owner, key, confirm, false)
	}
	// What is left on a token: adding the folder to an existing Base.
	var v folderagenthttp.HomeChoice
	token := confirm.Token
	b := c.b
	c.mu.Lock()
	r, ok := c.pending[token]
	if ok && r.Key == key && r.Target.Owner == owner {
		delete(c.pending, token)
	}
	c.mu.Unlock()
	if !ok || r.Key != key || r.Target.Owner != owner || time.Now().After(r.expires) {
		return v, homeChoiceRefusal("This Base review expired. Review it again.")
	}
	p, _, err := c.intent(ctx, owner, key)
	if err != nil {
		return v, err
	}
	if !reflect.DeepEqual(p, r.musicHomeIntent) {
		return v, homeChoiceRefusal("The workspace, team or provider changed. Review Base setup again.")
	}
	switch p.Action {
	case "initialize":
		if err = b.sessionHandler.CommitPortfolioLibrary(owner, p.HomeID, r.libraryToken, token); err != nil {
			return v, err
		}
		return c.Review(ctx, owner, key)
	case "connect":
		_, err = b.sessionHandler.CommitPortfolioRoot(owner, p.HomeID, r.libraryToken, token)
		v.Route = p.HomeRoute + "/assistant#projectLibraryPanel"
		return v, err
	}
	return v, folderagent.ErrWrongState
}

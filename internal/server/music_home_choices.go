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
	"github.com/johnjallday/ori-agent/internal/foldersetup"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// One click reviews one consequence. The opaque token (never a path) binds
// the decision to a fresh host look and an exact installed provider snapshot.
type musicHomeChoices struct {
	b        *ServerBuilder
	mu       sync.Mutex
	pending  map[string]musicHomeReview
	fallback projectlibrary.PortfolioRootResolver
}
type musicHomeIntent struct {
	Target                    workspace.HomeConversionTarget
	Key                       folderagent.RecordKey
	Revision                  int
	HomeID, HomeRoute         string
	Folder, Workspace, Action string
	Version, Model, Provider  string
	Agents                    string
	Pin                       workspace.AssistantProgramHomeOwner
	Hires                     []homeHire
	PluginReview              *personalassistanthttp.FolderHomeProviderPreview
	// Models is what the "choose-model" step offers while Ori has no default
	// model; DefaultModel names a default that is set but cannot run
	// ("settings-model"). See hire-asks-for-model.
	Models       []folderagent.HireModel
	DefaultModel string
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

// PortfolioRoot lets the owner explicitly pick the just-disconnected folder
// for a library review without asking the OS picker for the same folder twice.
// This volatile hint is never a runtime binding, library root or scan grant.
func (c *musicHomeChoices) PortfolioRoot(ctx context.Context, owner, offer, homeID string) (string, string, error) {
	if !strings.HasPrefix(offer, "music-source-") {
		if c.fallback != nil {
			return c.fallback.PortfolioRoot(ctx, owner, offer, homeID)
		}
		return "", "", folderagent.ErrUnavailable
	}
	c.mu.Lock()
	r, ok := c.pending[offer]
	c.mu.Unlock()
	if !ok || r.Action != "pick-folder" || r.Target.Owner != owner || r.Target.WorkspaceID != homeID || time.Now().After(r.expires) {
		return "", "", folderagent.ErrChoiceLost
	}
	home, err := c.b.workspaceStore.Get(homeID)
	if err != nil || home == nil || home.OwnerUserID != owner {
		return "", "", folderagent.ErrChoiceLost
	}
	state := home.GetAssistantProgramState()
	if state == nil || state.ConversionReceipt != r.libraryToken {
		return "", "", folderagent.ErrChoiceLost
	}
	return r.Target.Source, r.Target.Witness, nil
}

func homeChoiceRefusal(line string) error {
	return &folderagent.Refusal{Code: "home_review_required", Message: line, Status: 409}
}

// Setup opens the Map; the persisted workspace reference keeps its canonical URL.
func musicHomeSetupRoute(slug string) string {
	if route := workspaceRoute(slug); route != "" {
		return route + "?mode=map"
	}
	return ""
}

func conversionReceipt(token string) string {
	sum := sha256.Sum256([]byte("convert-home/v1:" + token))
	return hex.EncodeToString(sum[:])
}

func (c *musicHomeChoices) intent(ctx context.Context, owner string, key folderagent.RecordKey) (musicHomeIntent, *projecttemplates.Template, error) {
	b := c.b
	var p musicHomeIntent
	if b == nil || b.folderSetupHost == nil || b.sessionHandler == nil || b.pluginHandler == nil || b.assistantStaffing == nil || b.runtimeResolver == nil {
		return p, nil, folderagent.ErrUnavailable
	}
	rec, source, witness, err := b.folderAgentService.HomeSource(owner, key)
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
			return p, nil, homeChoiceRefusal("Finish or stop the running or waiting ticket before converting this workspace.")
		}
		return p, nil, homeChoiceRefusal(err.Error())
	}
	var names []string
	for _, i := range ws.GetAgentInstances() {
		names = append(names, i.Name)
	}
	sort.Strings(names)
	p.Agents = strings.Join(names, ", ")
	// Set-up hires the Home's manager on Ori's default model, so the model is
	// settled before anything else is offered, the plugin install included
	// (hire-asks-for-model). The check stays although a hire now asks for a
	// model: older profiles hold managers hired without one.
	if !b.systemModelAvailable() {
		if b.defaultModelSet() {
			// Set but unable to run: a set-up never replaces it, so it points
			// at Settings.
			provider, model := b.configManager.GetSystemModel()
			p.Action, p.DefaultModel = "settings-model", model+" ("+provider+")"
			return p, nil, nil
		}
		p.Models = (folderAgentHiring{builder: b}).Models(ctx)
		p.Action = "choose-model"
		if len(p.Models) == 0 {
			p.Action = "settings-model"
		}
		return p, nil, nil
	}
	preview, decl, err := (folderHomeProviderSetup{b}).previewHome(ctx, provider.Key)
	if err != nil || decl == nil {
		return p, nil, homeChoiceRefusal("The reviewed Music Project Management release could not be verified.")
	}
	p.Version = preview.Version
	if !preview.Ready {
		if preview.HomeUpgrade != nil {
			return p, nil, homeChoiceRefusal("An existing Base uses the installed plugin. Review its upgrade in Team and settings before setting up this Base.")
		}
		p.Action, p.PluginReview = "prepare-plugin", &preview
		return p, nil, nil
	}
	installed, err := b.pluginHandler.Manager().List()
	if err != nil {
		return p, nil, err
	}
	var tpl *projecttemplates.Template
	for _, t := range activePluginProgramHomeTemplates(installed) {
		pin := t.ProgramHomeOwner
		if pin != nil && pin.PluginID == provider.PluginID && pin.ProgramID == provider.ProgramID && pin.PluginVersion == preview.Version && pin.DeclarationDigest == projecttemplates.AssistantProgramHomeDigest(*decl) {
			if tpl != nil {
				return p, nil, folderagent.ErrUnavailable
			}
			tpl = &t
		}
	}
	if tpl == nil {
		return p, nil, homeChoiceRefusal("The installed Base declaration is not ready.")
	}
	p.Pin = *tpl.ProgramHomeOwner
	p.Action = "convert"
	p.Provider, p.Model = b.configManager.GetSystemModel()
	staffer := portfolioHomeStaffing{builder: b}
	p.Hires = staffer.declaredHires(decl)
	for index, hire := range p.Hires {
		p.Hires[index].Name = workspace.FirstFreeAgentName(hire.Base, staffer.takenAgentName(ws))
	}
	if len(p.Hires) == 0 {
		return p, nil, folderagent.ErrUnavailable
	}
	return p, tpl, nil
}
func (c *musicHomeChoices) Review(ctx context.Context, owner string, key folderagent.RecordKey) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	p, tpl, err := c.intent(ctx, owner, key)
	if err != nil {
		return v, err
	}
	v.Title = "Review Base setup"
	r := musicHomeReview{musicHomeIntent: p, expires: time.Now().Add(10 * time.Minute)}
	h := c.b.sessionHandler
	switch p.Action {
	case "choose-model":
		v = musicModelChoice(p.Models)
	case "settings-model":
		return musicModelSettings(p.DefaultModel), nil
	case "prepare-plugin":
		v = musicPluginChoice(*p.PluginReview)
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
	case "convert":
		v.Title = "Make this workspace your Music Production Base?"
		v.Lines = []string{"“" + p.Workspace + "” keeps its address, notes, tickets and history."}
		team := folderagenthttp.HomeReviewSection{Heading: "Team"}
		v.Details = []string{"Music Project Management " + p.Version + " · Staffing model: " + p.Model}
		for _, hire := range p.Hires {
			person := folderagenthttp.HomeReviewPerson{Name: hire.Name, Change: "New hire"}
			for _, role := range tpl.AssistantProgram.Roles {
				if role.ID == hire.RoleID && role.Primary {
					person.Change, person.Lead = "Hired as the new lead", true
				}
			}
			team.People = append(team.People, person)
			v.Details = append(v.Details, hire.Name+" — "+hire.Description)
		}
		team.People = append(team.People, folderagenthttp.HomeReviewPerson{Name: p.Target.Lead, Change: "Stays on the team"})
		v.Sections = []folderagenthttp.HomeReviewSection{{Heading: "Folder access will change", Lines: []string{p.Target.Source, "Workspace access to this folder ends for: " + p.Agents + ". Your files stay where they are."}}, team}
		v.Details = append(v.Details, "The Base’s built-in workspace files connection, if present, covers Ori’s files and notes, not child workspaces.")
		v.Next = "Your Base opens on the Map. You can add this folder to your songs there. Nothing is scanned now."
		v.Action = "Set up Base"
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
// (hire-asks-for-model): the model picked becomes Ori's default, then set-up
// carries on to its next review. Nothing is installed or changed by it.
func musicModelChoice(models []folderagent.HireModel) folderagenthttp.HomeChoice {
	return folderagenthttp.HomeChoice{
		Title: "Choose a model for your Base",
		Lines: []string{
			"The Base's new manager runs on Ori's default model, and Ori has none yet. The one you choose becomes Ori's default too. You can change it in Settings.",
		},
		Models: models,
		Next:   "Nothing is installed and your workspace does not change in this step.",
		Action: "Use this model",
	}
}

// musicModelSettings is set-up's stop when there is no model it may choose:
// none can be offered, or a default is set that cannot run now, which set-up
// never replaces. It links to Settings and carries no confirmation.
func musicModelSettings(defaultModel string) folderagenthttp.HomeChoice {
	line := "The Base's new manager needs a model, and none is set up. Connect a provider and choose a default model in Settings, then review setup again."
	if defaultModel != "" {
		line = "The Base's new manager runs on Ori's default model, " + defaultModel + ", which cannot be used right now. Choose another in Settings, then review setup again."
	}
	return folderagenthttp.HomeChoice{
		Title:    "Add a model first",
		Lines:    []string{line, "Your workspace has not changed."},
		Settings: systemModelSettingsURL,
	}
}

// pluginReadyNotice says what the plugin step just did, above the next review.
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

// This confirmation only changes the Ori installation. A later, separately
// tokened review is needed to change the workspace or disconnect its folder.
func musicPluginChoice(preview personalassistanthttp.FolderHomeProviderPreview) folderagenthttp.HomeChoice {
	const name = "Music Project Management"
	action, title := "Install plugin", "Install "+name+"?"
	line := "This installs and enables the plugin in Ori."
	if preview.Update {
		action, title = "Update and enable plugin", "Update "+name+"?"
		line = "This updates the installed plugin from " + preview.InstalledVersion + " to " + preview.Version + " and enables it."
	} else if preview.Installed {
		action, title = "Enable plugin", "Enable "+name+"?"
		line = "The plugin is installed but turned off. No download is needed."
	}
	return folderagenthttp.HomeChoice{Title: title, Version: preview.Version, Source: preview.Source, Next: line + " Your workspace won’t change and no music files will be read.", Action: action, PluginDisclosure: preview.Disclosure}
}

func (c *musicHomeChoices) Confirm(ctx context.Context, owner string, key folderagent.RecordKey, confirm folderagenthttp.HomeConfirm) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	token := confirm.Token
	receipt := conversionReceipt(token)
	b := c.b
	c.mu.Lock()
	r, ok := c.pending[token]
	if ok && r.Key == key && r.Target.Owner == owner {
		delete(c.pending, token)
	}
	c.mu.Unlock()
	if ws, e := b.workspaceStore.Get(key.WorkspaceID); e == nil && ws != nil && ws.OwnerUserID == owner && ws.GetStatus() == workspace.StatusActive {
		if st := ws.GetAssistantProgramState(); st != nil && st.ConversionReceipt == receipt {
			return folderagenthttp.HomeChoice{Route: musicHomeSetupRoute(ws.FolderSlug)}, nil
		}
	}
	if !ok || r.Key != key || r.Target.Owner != owner || time.Now().After(r.expires) {
		return v, homeChoiceRefusal("This Base review expired. Review it again.")
	}
	// The model step changes no workspace and installs nothing: it saves the
	// default, then the next step is reviewed afresh with its own token.
	if r.Action == "choose-model" {
		return c.confirmModel(ctx, owner, key, r, confirm)
	}
	p, tpl, err := c.intent(ctx, owner, key)
	if err != nil {
		return v, err
	}
	if p.Action == "choose-model" || p.Action == "settings-model" {
		// Ori's default model went away since this review: nothing is set up,
		// and set-up asks for the model again instead of stopping.
		next, err := c.Review(ctx, owner, key)
		if err != nil {
			return v, err
		}
		next.Notice = "Ori's default model was removed, so nothing was set up. Your workspace has not changed."
		return next, nil
	}
	if !reflect.DeepEqual(p, r.musicHomeIntent) {
		return v, homeChoiceRefusal("The workspace, team or provider changed. Review Base setup again.")
	}
	switch p.Action {
	case "prepare-plugin":
		provider, ok := reviewedintegration.HomeProviderFor(p.PluginReview.PluginID)
		if !ok {
			return v, folderagent.ErrUnavailable
		}
		ready, err := (folderHomeProviderSetup{b}).installPreview(ctx, provider.Key, *p.PluginReview)
		if err != nil || !ready.Ready {
			return v, homeChoiceRefusal("Music Project Management could not be prepared. Review its current status and try again. Your workspace has not changed.")
		}
		b.folderSetupHost.forgetAll()
		// Say what the install did and show the next review in its place.
		installed := pluginReadyNotice(*p.PluginReview)
		next, err := c.Review(ctx, owner, key)
		if err != nil {
			var refusal *folderagent.Refusal
			if errors.As(err, &refusal) && refusal.Message != "" {
				return v, homeChoiceRefusal(installed + " " + refusal.Message)
			}
			return v, homeChoiceRefusal(installed + " Review Base setup again. Your workspace has not changed.")
		}
		next.Notice = installed
		return next, nil
	case "initialize":
		if err = b.sessionHandler.CommitPortfolioLibrary(owner, p.HomeID, r.libraryToken, token); err != nil {
			return v, err
		}
		return c.Review(ctx, owner, key)
	case "connect":
		_, err = b.sessionHandler.CommitPortfolioRoot(owner, p.HomeID, r.libraryToken, token)
		v.Route = p.HomeRoute + "/assistant#projectLibraryPanel"
		return v, err
	case "convert":
		err = b.folderAgentService.FinishHomeChoice(owner, key, p.Revision, func() (*folderagent.WorkspaceRef, error) {
			unlock := projectconnection.LockAttachCommit()
			defer unlock()
			var home *workspace.Workspace
			err := b.runtimeResolver.WithHomeDisconnect(key.WorkspaceID, func(retire func(*workspace.Workspace) error) error {
				var e error
				checkedRetire := func(before *workspace.Workspace) error {
					installed, err := b.pluginHandler.Manager().List()
					if err != nil {
						return err
					}
					for _, now := range activePluginProgramHomeTemplates(installed) {
						if now.ProgramHomeOwner != nil && *now.ProgramHomeOwner == p.Pin {
							return retire(before)
						}
					}
					return workspace.ErrHomeConversionChanged
				}
				home, e = workspace.NewAssistantProgramStore(b.workspaceStore).ConvertIndependentHome(p.Target, tpl.AssistantProgram, p.Pin, tpl.ProgramHomeWords, receipt, checkedRetire)
				return e
			})
			if err != nil {
				return nil, err
			}
			return &folderagent.WorkspaceRef{ID: home.ID, Name: home.Name, Route: workspaceRoute(home.FolderSlug)}, nil
		})
		if err != nil {
			return v, homeChoiceRefusal("Conversion could not be verified. Reopen the workspace before reviewing again.")
		}
		ws, err := b.workspaceStore.Get(key.WorkspaceID)
		if err != nil {
			return v, err
		}
		v.Route = musicHomeSetupRoute(ws.FolderSlug)
		r.Action, r.libraryToken = "pick-folder", receipt
		v.FolderOffer = "music-source-" + uuid.NewString()
		c.mu.Lock()
		c.pending[v.FolderOffer] = r
		c.mu.Unlock()
		staffing := portfolioHomeStaffing{builder: b, edits: map[string]folderagent.HireEdit{}}
		for _, hire := range p.Hires {
			staffing.edits[hire.RoleID] = folderagent.HireEdit{Name: hire.Name, Provider: p.Provider, Model: p.Model}
			if err := staffing.Staff(ctx, ws.ID, foldersetup.HomeRole{RoleID: hire.RoleID, Name: hire.Name}); err != nil {
				v.Notice = "Your workspace is now a Base. Finish the unfilled Base roles in Team and settings. The folder is disconnected."
				break
			}
		}
		return v, nil
	}
	return v, folderagent.ErrWrongState
}

// confirmModel saves the model picked on set-up's model step as Ori's default
// model (never replacing one set since), then shows set-up's next review.
// A pick the step did not offer keeps the review open for another try.
func (c *musicHomeChoices) confirmModel(ctx context.Context, owner string, key folderagent.RecordKey, r musicHomeReview, confirm folderagenthttp.HomeConfirm) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	var picked *folderagent.HireModel
	for i := range r.Models {
		if r.Models[i].Model == strings.TrimSpace(confirm.Model) && strings.EqualFold(r.Models[i].Provider, strings.TrimSpace(confirm.Provider)) {
			picked = &r.Models[i]
			break
		}
	}
	if picked == nil {
		c.mu.Lock()
		c.pending[confirm.Token] = r
		c.mu.Unlock()
		return v, &folderagent.Refusal{Code: "home_model_required", Status: 400,
			Message: "Choose one of the listed models. Your workspace has not changed."}
	}
	if err := c.b.saveDefaultModelIfUnset(picked.Provider, picked.Model, "", "home setup"); err != nil {
		refusal := defaultModelRefusalFor(err, "and your workspace has not changed")
		return v, &folderagent.Refusal{Code: refusal.code, Status: refusal.status, Message: refusal.message}
	}
	next, err := c.Review(ctx, owner, key)
	if err != nil {
		var refusal *folderagent.Refusal
		if errors.As(err, &refusal) && refusal.Message != "" {
			return v, homeChoiceRefusal("Ori's default model is saved. " + refusal.Message)
		}
		return v, err
	}
	label := picked.Label
	if label == "" {
		label = picked.Model
	}
	next.Notice = "Default model saved: " + label + "."
	return next, nil
}

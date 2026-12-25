package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/foldersetup"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// One press of Set up Base (base-setup-one-press). The card draws the plan
// from the same intent the press recomputes; the press runs only when the
// recomputed plan has the digest the card showed. Each step is the existing
// reviewed commit, in this order: the plugin (when the card showed it), the
// conversion, the hires, then the song list's own three reviews. A song-list
// review that differs from what the card promised stops the press before that
// step; the Base's Map shows what is left.

const musicPluginName = "Music Project Management"

// baseSetupFacts is everything a press is bound to. Its JSON is the digest's
// input, so a change to any of it is a different plan.
type baseSetupFacts struct {
	Version  string                              `json:"v"`
	Key      folderagent.RecordKey               `json:"key"`
	Revision int                                 `json:"revision"`
	Target   workspace.HomeConversionTarget      `json:"target"`
	Plugin   baseSetupPluginFacts                `json:"plugin"`
	Pin      workspace.AssistantProgramHomeOwner `json:"pin"`
	Lead     *baseSetupLeadFacts                 `json:"lead,omitempty"`
	Hires    []baseSetupHireFacts                `json:"hires"`
	Provider string                              `json:"provider"`
	Model    string                              `json:"model"`
	Agents   string                              `json:"agents"`
	Songs    baseSetupSongFacts                  `json:"songs"`
	Tools    *baseSetupToolsFacts                `json:"tools,omitempty"`
	// Assistant binds the press to the shared assistant the card showed: its
	// role, the name it is hired under and the team its approval is for.
	Assistant *baseSetupAssistantFacts `json:"assistant,omitempty"`
	// SongAssistant binds the Base's own team's assistant beside it, for a
	// folder of both kinds of songs (plain-song-team). Absent otherwise, so
	// every other card's digest is what it was.
	SongAssistant *baseSetupAssistantFacts `json:"song_assistant,omitempty"`
}

type baseSetupAssistantFacts struct {
	RoleID, Label, Name, TeamDigest string
}

type baseSetupPluginFacts struct {
	Step, Version, Source, Fingerprint, Installed string
}

// baseSetupToolsFacts bind the press to the songs' integration as the card
// showed it: its step (or why none runs), release, fingerprint and state.
type baseSetupToolsFacts struct {
	Key, Step, Why, Version, Installed, Fingerprint, Revision string
	Songs                                                     int
}

type baseSetupHireFacts struct {
	RoleID, Name string
}

// baseSetupLeadFacts bind the press to the manager the card showed taking the
// lead: renamed, replaced or given another model since, the plan changed.
type baseSetupLeadFacts struct {
	RoleID, Name, Instance, Provider, Model string
}

// baseSetupSongFacts are what the card promises about the song list on a new
// Base: started with no saved links to import, the reviewed folder connected
// for names and project markers only, and its whole tree listed with the
// names-only scope and the host's entry limit.
type baseSetupSongFacts struct {
	Linked     int
	Scope      string
	MaxEntries int
}

func expectedBaseSongs() baseSetupSongFacts {
	scope, limit := projectlibrary.TreeScanDisclosure(nil)
	return baseSetupSongFacts{Scope: scope, MaxEntries: limit}
}

func digestOf(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// pluginStep is what the press does to the plugin: install, enable, update,
// or none when it is ready.
func pluginStep(preview *personalassistanthttp.FolderHomeProviderPreview) string {
	switch {
	case preview == nil:
		return "none"
	case preview.Update:
		return "update"
	case preview.Installed:
		return "enable"
	default:
		return "install"
	}
}

func (p musicHomeIntent) setupDigest() string {
	facts := baseSetupFacts{Version: "base-setup/v3", Key: p.Key, Revision: p.Revision, Target: p.Target, Pin: p.Pin,
		Provider: p.Provider, Model: p.Model, Agents: p.Agents, Songs: expectedBaseSongs()}
	if t := p.Tools; t != nil {
		facts.Tools = &baseSetupToolsFacts{Key: t.Entry.Key, Step: t.Step, Why: t.Why, Version: t.Version, Installed: t.Installed,
			Fingerprint: t.Fingerprint, Revision: t.Revision, Songs: t.Songs}
	}
	if a := p.Assistant; a != nil {
		facts.Assistant = &baseSetupAssistantFacts{RoleID: a.RoleID, Label: a.Label, Name: a.Name, TeamDigest: a.TeamDigest}
	}
	if a := p.SongAssistant; a != nil {
		facts.SongAssistant = &baseSetupAssistantFacts{RoleID: a.RoleID, Label: a.Label, Name: a.Name, TeamDigest: a.TeamDigest}
	}
	if lead := p.Lead; lead != nil {
		facts.Lead = &baseSetupLeadFacts{RoleID: lead.RoleID, Name: lead.Name, Instance: lead.Instance, Provider: lead.Provider, Model: lead.Model}
	}
	facts.Plugin.Step = pluginStep(p.PluginReview)
	if p.PluginReview != nil {
		facts.Plugin.Version, facts.Plugin.Source, facts.Plugin.Installed = p.PluginReview.Version, p.PluginReview.Source, p.PluginReview.InstalledVersion
		if report, ok := p.PluginReview.Disclosure.(plugin.TrustReport); ok {
			facts.Plugin.Fingerprint = report.Fingerprint
		}
	}
	for _, hire := range p.Hires {
		facts.Hires = append(facts.Hires, baseSetupHireFacts{RoleID: hire.RoleID, Name: hire.Name})
	}
	return digestOf(facts)
}

// modelDigest binds the model step to the models it offered for this report.
func (p musicHomeIntent) modelDigest() string {
	return digestOf(struct {
		Version  string
		Key      folderagent.RecordKey
		Revision int
		Target   workspace.HomeConversionTarget
		Models   []folderagent.HireModel
	}{"base-setup-model/v1", p.Key, p.Revision, p.Target, p.Models})
}

// setupChoice is the card: the plan the press runs, drawn from the intent.
func (c *musicHomeChoices) setupChoice(p musicHomeIntent, decl *projecttemplates.AssistantProgramHome) folderagenthttp.HomeChoice {
	plan := &folderagenthttp.HomeSetupPlan{
		Workspace: p.Workspace, Folder: p.Folder, Path: p.Target.Source,
		Kept:  []string{"Address", "Notes", "Tickets", "History"},
		Model: p.Model,
		Access: "The agents here stop opening the files in " + p.Folder + ": the Base lists its songs by name, " +
			"and a song’s files open only in that song’s own workspace.",
	}
	if decl != nil && decl.ID == p.Pin.ProgramID && p.Pin.PluginVersion == p.Version &&
		decl.Experience != nil && decl.Experience.Artwork.VerifiedPNG != "" &&
		projecttemplates.AssistantProgramHomeDigest(*decl) == p.Pin.DeclarationDigest {
		experience := decl.Experience
		plan.Intro = &folderagenthttp.HomeSetupIntroduction{
			Artwork: experience.Artwork.VerifiedPNG, Alt: experience.Artwork.Alt,
			Title: experience.SetupIntro.Title, Intro: experience.SetupIntro.Intro,
			Benefits: experience.SetupIntro.Benefits,
		}
	}
	plan.Plugin = &folderagenthttp.HomeSetupPlugin{Name: musicPluginName, Version: p.Version, Step: pluginStep(p.PluginReview)}
	if review := p.PluginReview; review != nil {
		plan.Plugin.Source, plan.Plugin.InstalledVersion = review.Source, review.InstalledVersion
		step := folderagenthttp.HomeSetupStep{Kind: "plugin", Chip: p.Version}
		switch plan.Plugin.Step {
		case "update":
			step.Title, step.Chip = "Update "+musicPluginName, review.InstalledVersion+" → "+p.Version
			step.Detail = "Ori has already fetched the reviewed release. It adds the Songs page and song columns in Files."
		case "enable":
			step.Title = "Turn on " + musicPluginName
			step.Detail = "It is installed but turned off. It adds the Songs page and song columns in Files."
		default:
			step.Title = "Install " + musicPluginName
			step.Detail = "Ori has already fetched the reviewed release. It adds the Songs page and song columns in Files."
		}
		plan.Steps = append(plan.Steps, step)
	}
	plan.Steps = append(plan.Steps, folderagenthttp.HomeSetupStep{Kind: "base", Title: "Make this workspace the Base",
		Detail: "Same address. Notes, tickets and history stay."})
	agentRole := map[string]string{}
	if decl != nil {
		for _, role := range decl.Roles {
			agentRole[role.ID] = role.Role
		}
	}
	// The workspace's manager takes the lead (base-lead-is-your-manager): one
	// line on what it gains and keeps, and the model it goes on running on.
	leader := ""
	if lead := p.Lead; lead != nil {
		leader = lead.Name
		label := lead.Label
		if label == "" {
			label = "lead"
		}
		chip := lead.Model
		if chip == "" {
			chip = p.Model
		}
		plan.Steps = append(plan.Steps, folderagenthttp.HomeSetupStep{Kind: "lead", Title: "Your manager leads the Base",
			Detail: lead.Name + " keeps its name, face, model and conversations, and takes on the " + label + " role’s instructions and skill in this Base.",
			Chip:   chip})
	}
	for _, hire := range p.Hires {
		plan.Steps = append(plan.Steps, folderagenthttp.HomeSetupStep{Kind: "hire", Title: "Hire " + hire.Name,
			Detail: strings.TrimSpace(hire.Description), Chip: p.Model})
	}
	// The songs' integration (base-hires-assistant): its step when the press
	// installs it, and what its own review discloses; or why it does not.
	if step, ok := p.Tools.step(p.Noun); ok {
		plan.Steps = append(plan.Steps, step)
	}
	plan.Tools = p.Tools.disclosure()
	// The Base's shared assistant, hired once the tools are in place; the
	// card's switch leaves out exactly its step and its face.
	if a := p.Assistant; a != nil {
		plan.Steps = append(plan.Steps, a.step(p.Model))
		if also := p.SongAssistant; also != nil {
			plan.Steps = append(plan.Steps, also.step(p.Model))
		}
		plan.Assistant = a.card(p.SongAssistant)
	}
	plan.Steps = append(plan.Steps, folderagenthttp.HomeSetupStep{Kind: "songs", Title: "List the songs in " + p.Folder,
		Detail: "Reads folder names and project markers in this folder and its subfolders. No song workspaces are made."})

	// The picture: the workspace now, and the Base after, with each agent drawn
	// as the Base's Map will draw it (its saved role and appearance; a new hire
	// is saved with the generated face), and the folder as a link, then as the
	// song list.
	plan.Now = folderagenthttp.HomeSetupSide{Label: "workspace",
		Folder: folderagenthttp.HomeSetupFolder{Name: p.Folder, Detail: "Linked. Agents here can open its files.", Count: p.Songs, Noun: p.Noun}}
	plan.After = folderagenthttp.HomeSetupSide{Label: "Base",
		Folder: folderagenthttp.HomeSetupFolder{Name: p.Folder, Detail: "Listed by name. Files are not opened.", Songs: true, Count: p.Songs, Noun: p.Noun}}
	staying := strings.TrimSpace(p.Target.Lead)
	var after []folderagenthttp.HomeSetupAgent
	for _, name := range strings.Split(p.Agents, ", ") {
		if name = strings.TrimSpace(name); name == "" {
			continue
		}
		role, appearance := c.savedLook(name)
		now := folderagenthttp.HomeSetupAgent{Name: name, Lead: name == staying, AgentRole: role, Appearance: appearance}
		if now.Lead {
			now.Role = "Manager"
		}
		then := now
		then.Lead, then.Role = false, "Stays on the team"
		if name == leader {
			// The same agent, drawn with its own face, now as the lead.
			then.Lead, then.Role = true, "Leads the Base"
			after = append([]folderagenthttp.HomeSetupAgent{then}, after...)
		} else {
			after = append(after, then)
		}
		plan.Now.Agents = append(plan.Now.Agents, now)
	}
	for _, hire := range p.Hires {
		after = append(after, folderagenthttp.HomeSetupAgent{Name: hire.Name, Role: "New", New: true, AgentRole: agentRole[hire.RoleID]})
	}
	// The assistant stands beside the lead.
	if a := p.Assistant; a != nil {
		at := 0
		if len(after) > 0 && after[0].Lead {
			at = 1
		}
		beside := []folderagenthttp.HomeSetupAgent{a.agent()}
		if also := p.SongAssistant; also != nil {
			beside = append(beside, also.agent())
		}
		after = append(after[:at], append(beside, after[at:]...)...)
	}
	plan.After.Agents = after
	v := folderagenthttp.HomeChoice{
		Title: "Turn this workspace into your Music Production Base?", Lines: []string{},
		Action: "Set up Base", Digest: p.setupDigest(), Version: p.Version, Plan: plan,
		Next: "Your music files are not moved or changed.",
	}
	if review := p.PluginReview; review != nil {
		// What the plugin may do stays in view before the press.
		v.Source, v.PluginDisclosure = review.Source, review.Disclosure
	}
	return v
}

// savedLook is an agent's saved role and appearance, which the Base's Map
// draws it with. The page's own copy of a manager hired in place can lack its
// character (N8), so the card never takes it from the page.
func (c *musicHomeChoices) savedLook(name string) (string, any) {
	if c.b == nil || c.b.st == nil {
		return "", nil
	}
	saved, ok := c.b.st.GetAgent(name)
	if !ok || saved == nil {
		return "", nil
	}
	if saved.Appearance == nil {
		return string(saved.Role), nil
	}
	return string(saved.Role), saved.Appearance
}

// press is one press of the card's button, confirmed by its digest. yes is the
// team report's press, which answers the report's first question with it.
func (c *musicHomeChoices) press(ctx context.Context, owner string, key folderagent.RecordKey, confirm folderagenthttp.HomeConfirm, yes bool) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	b := c.b
	if b == nil || b.workspaceStore == nil {
		return v, folderagent.ErrUnavailable
	}
	unlock := c.presses.Lock(key.WorkspaceID)
	defer unlock()
	// A press that started finishes even if the page goes away; a repeat waits
	// above, then finds its receipt.
	ctx = context.WithoutCancel(ctx)
	receipt := conversionReceipt(confirm.Digest)
	if ws, e := b.workspaceStore.Get(key.WorkspaceID); e == nil && ws != nil && ws.OwnerUserID == owner && ws.GetStatus() == workspace.StatusActive {
		if st := ws.GetAssistantProgramState(); st != nil && st.ConversionReceipt == receipt {
			return folderagenthttp.HomeChoice{Route: c.setupRoute(ws)}, nil
		}
	}
	p, _, err := c.intentWith(ctx, owner, key, yes)
	if err != nil {
		return v, err
	}
	switch p.Action {
	case "choose-model", "settings-model":
		if yes {
			return v, homeChoiceRefusal("Ori has no default model that can run now, so nothing was set up. Your workspace has not changed.")
		}
		if p.Action == "choose-model" && confirm.Digest == p.modelDigest() {
			return c.confirmModel(ctx, owner, key, p, confirm)
		}
		// Ori's default model went away since this review: nothing is set up,
		// and set-up asks for the model again instead of stopping.
		next, err := c.Review(ctx, owner, key)
		if err != nil {
			return v, err
		}
		next.Notice = "Ori's default model was removed, so nothing was set up. Your workspace has not changed."
		return next, nil
	case "convert":
		if confirm.Digest != p.setupDigest() {
			return v, homeChoiceRefusal("The workspace, its folder, team or plugin changed since this review. Nothing was set up. Review Base setup again.")
		}
		if err := c.leadReady(ctx, p); err != nil {
			return v, err
		}
		// The card's switch only ever removes the assistant's hire.
		if confirm.WithoutAssistant {
			p.Assistant, p.SongAssistant = nil, nil
		}
		return c.setUp(ctx, owner, key, p, receipt)
	}
	return v, homeChoiceRefusal("This workspace changed since the review. Nothing was set up. Review Base setup again.")
}

// confirmModel saves the model picked on set-up's model step as Ori's default
// model (never replacing one set since), then shows set-up's next review.
func (c *musicHomeChoices) confirmModel(ctx context.Context, owner string, key folderagent.RecordKey, p musicHomeIntent, confirm folderagenthttp.HomeConfirm) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	var picked *folderagent.HireModel
	for i := range p.Models {
		if p.Models[i].Model == strings.TrimSpace(confirm.Model) && strings.EqualFold(p.Models[i].Provider, strings.TrimSpace(confirm.Provider)) {
			picked = &p.Models[i]
			break
		}
	}
	if picked == nil {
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

// pluginStepFailed says the plugin step did not finish and nothing else ran.
func pluginStepFailed(preview personalassistanthttp.FolderHomeProviderPreview) string {
	what := "could not be installed"
	switch pluginStep(&preview) {
	case "update":
		what = "could not be updated"
	case "enable":
		what = "could not be turned on"
	}
	return musicPluginName + " " + what + ", so nothing was set up. Your workspace has not changed. Review Base setup again to retry."
}

// setUp runs the press's steps in order. A step that fails stops the steps
// after it; none undoes the steps before it.
func (c *musicHomeChoices) setUp(ctx context.Context, owner string, key folderagent.RecordKey, p musicHomeIntent, receipt string) (folderagenthttp.HomeChoice, error) {
	var v folderagenthttp.HomeChoice
	b := c.b
	done := ""
	if review := p.PluginReview; review != nil {
		provider, ok := reviewedintegration.HomeProviderFor(review.PluginID)
		if !ok {
			return v, folderagent.ErrUnavailable
		}
		ready, err := (folderHomeProviderSetup{b}).installPreview(ctx, provider.Key, *review)
		if err != nil || !ready.Ready {
			logger.Warn("Base set-up stopped at the plugin step", logger.Fields{"workspace_id": key.WorkspaceID, "step": pluginStep(review)})
			if errors.Is(err, plugin.ErrHomeUpgradeRequired) {
				return v, homeChoiceRefusal("An existing Base uses the installed plugin. Review its upgrade in Team and settings before setting up this Base.")
			}
			return v, homeChoiceRefusal(pluginStepFailed(*review))
		}
		b.folderSetupHost.forgetAll()
		done = pluginReadyNotice(*review) + " "
	}
	tpl, err := c.installedHomeTemplate(p.Pin)
	if err != nil || (p.PluginReview == nil && *tpl.ProgramHomeOwner != p.Pin) {
		return v, homeChoiceRefusal(done + "The installed plugin is not the release this review showed, so nothing else was set up. Your workspace has not changed. Review Base setup again.")
	}
	pin := *tpl.ProgramHomeOwner
	err = b.folderAgentService.FinishHomeChoice(owner, key, p.Revision, p.Yes, func() (*folderagent.WorkspaceRef, error) {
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
					if now.ProgramHomeOwner != nil && *now.ProgramHomeOwner == pin {
						return retire(before)
					}
				}
				return workspace.ErrHomeConversionChanged
			}
			home, e = workspace.NewAssistantProgramStore(b.workspaceStore).ConvertIndependentHome(p.Target, tpl.AssistantProgram, pin, tpl.ProgramHomeWords, receipt, baseSetupRecord(p), checkedRetire)
			return e
		})
		if err != nil {
			return nil, err
		}
		return &folderagent.WorkspaceRef{ID: home.ID, Name: home.Name, Route: workspaceRoute(home.FolderSlug)}, nil
	})
	if err != nil {
		logger.Warn("Base set-up stopped at the conversion", logger.Fields{"workspace_id": key.WorkspaceID, "error": err.Error()})
		return v, homeChoiceRefusal(done + "The workspace could not be converted, so nothing else was set up. Your workspace has not changed. Reopen it before reviewing again.")
	}
	ws, err := b.workspaceStore.Get(key.WorkspaceID)
	if err != nil || ws == nil {
		return v, folderagent.ErrUnavailable
	}
	v.Route = c.setupRoute(ws)
	var notes []string
	if line := c.equipLead(ctx, ws.ID, p); line != "" {
		notes = append(notes, line)
	}
	if line := c.hire(ctx, ws.ID, p); line != "" {
		notes = append(notes, line)
	}
	// The songs' tools never stop the song list: a failure only means no hire.
	assistant := ""
	if p.Assistant != nil && !p.Assistant.Own {
		assistant = p.Assistant.Name
	}
	ready, line := c.installTools(ctx, owner, ws.ID, p.Tools, assistant)
	if line != "" {
		notes = append(notes, line)
	}
	// An app team's assistant waits for its tools; the Base's own team's needs
	// none (plain-song-team R27).
	for _, a := range []*baseAssistant{p.Assistant, p.SongAssistant} {
		if a == nil || (!a.Own && !ready) {
			continue
		}
		suffix := "assistant"
		if a == p.SongAssistant {
			suffix = "song-assistant"
		}
		if line := c.hireAssistant(ctx, owner, ws.ID, a, receipt, suffix); line != "" {
			notes = append(notes, line)
		}
	}
	if line := c.listSongs(ctx, owner, ws.ID, p, receipt); line != "" {
		notes = append(notes, line)
	}
	if len(notes) > 0 {
		v.Notice = "Your workspace is now a Base. " + strings.Join(notes, " ")
	}
	return v, nil
}

// baseSetupRecord is the set-up's record on the new Base: the folder by name,
// never by path, and the tools and assistant the press was to put in place
// (base-hires-assistant), so the Map can finish them. A name that cannot be
// kept leaves the Base without a record (no Map card), never without its
// conversion; an assistant that cannot be kept leaves only it out.
func baseSetupRecord(p musicHomeIntent) *workspace.HomeSetupProgress {
	for _, name := range []string{p.Folder, filepath.Base(p.Target.Source)} {
		record := workspace.NewHomeSetupProgress(name, time.Now())
		if !record.Open() {
			continue
		}
		if p.Tools.runs() {
			record.Tools = p.Tools.Entry.Key
		}
		record.Assistant = p.Assistant.record()
		if !record.Open() {
			record.Assistant = nil
		}
		if !record.Open() {
			record.Tools = ""
		}
		return record
	}
	return nil
}

// leadReady checks, before the press changes anything, that the manager who
// takes the lead is the one Ori loaded: its definition unchanged on disk (a
// change is read in now, so the next review shows it) and fit to be fenced.
// A refusal here means nothing was set up.
func (c *musicHomeChoices) leadReady(ctx context.Context, p musicHomeIntent) error {
	lead := p.Lead
	if lead == nil {
		return nil
	}
	if c.b.st == nil {
		return folderagent.ErrUnavailable
	}
	unchanged := "Nothing was set up and your workspace has not changed. Review Base setup again."
	switch err := store.CheckDefinitionCurrent(c.b.st, lead.Name); {
	case errors.Is(err, store.ErrAgentChangedOnDisk):
		return homeChoiceRefusal(lead.Name + "’s settings were changed outside Ori since Ori read them, so they were not overwritten. " + unchanged)
	case err != nil:
		return homeChoiceRefusal(lead.Name + "’s settings could not be read. " + unchanged)
	}
	for _, profile := range store.ReadStaffingSnapshot(ctx, c.b.st).Profiles {
		if profile.Name == lead.Name {
			return nil
		}
	}
	return homeChoiceRefusal(lead.Name + "’s settings could not be confirmed as the ones Ori loaded. " + unchanged)
}

// equipLead gives the Base's lead role to the workspace's manager, on top of
// its own definition (base-lead-is-your-manager). It runs after the
// conversion, as the hire it replaces did; a failure is named, never skipped,
// and leaves the lead empty for Team and settings.
func (c *musicHomeChoices) equipLead(ctx context.Context, homeID string, p musicHomeIntent) string {
	lead := p.Lead
	if lead == nil {
		return ""
	}
	if home, err := c.b.workspaceStore.Get(homeID); err == nil && home != nil {
		for _, binding := range home.GetAssistantProgramState().HomeBindings.Bindings {
			if binding.RoleID == lead.RoleID {
				return ""
			}
		}
	}
	err := c.b.assistantStaffing.EquipHomeRole(ctx, homeID, setupjourney.RoleEquip{RoleID: lead.RoleID, AgentName: lead.Name, AgentInstanceID: lead.Instance})
	if err == nil {
		return ""
	}
	logger.Warn("Base set-up could not give the lead to the manager", logger.Fields{"workspace_id": homeID, "role_id": lead.RoleID, "error": err.Error()})
	if errors.Is(err, store.ErrStaffingSourceChanged) {
		return lead.Name + "’s settings changed during set-up, so it did not take the lead. Choose the Base’s lead in Team and settings."
	}
	return lead.Name + " could not take the lead. Choose the Base’s lead in Team and settings."
}

// hire fills each role the card showed that the Base has not filled yet. A
// hire that fails is named, never skipped silently; it does not stop the song
// list, which needs no lead.
func (c *musicHomeChoices) hire(ctx context.Context, homeID string, p musicHomeIntent) string {
	b := c.b
	filled := map[string]bool{}
	if home, err := b.workspaceStore.Get(homeID); err == nil && home != nil {
		for _, binding := range home.GetAssistantProgramState().HomeBindings.Bindings {
			filled[binding.RoleID] = true
		}
	}
	staffing := portfolioHomeStaffing{builder: b, edits: map[string]folderagent.HireEdit{}}
	var failed []string
	for _, hire := range p.Hires {
		if filled[hire.RoleID] {
			continue
		}
		staffing.edits[hire.RoleID] = folderagent.HireEdit{Name: hire.Name, Provider: p.Provider, Model: p.Model}
		if err := staffing.Staff(ctx, homeID, foldersetup.HomeRole{RoleID: hire.RoleID, Name: hire.Name}); err != nil {
			logger.Warn("Base set-up could not hire a role", logger.Fields{"workspace_id": homeID, "role_id": hire.RoleID, "error": err.Error()})
			failed = append(failed, hire.Name)
		}
	}
	if len(failed) == 0 {
		return ""
	}
	return strings.Join(failed, " and ") + " could not be hired. Finish the Base’s roles in Team and settings."
}

// baseSongLibrary is the Base library's own reviews and commits, as the
// session handler drives them in process.
type baseSongLibrary interface {
	PortfolioLibraryState(owner, homeID, folder string) (sessionhttp.PortfolioLibraryState, error)
	ReviewPortfolioLibrary(owner, homeID string) (string, int, error)
	CommitPortfolioLibrary(owner, homeID, token, key string) error
	ReviewPortfolioRoot(ctx context.Context, owner, homeID, offerID string, resolver projectlibrary.PortfolioRootResolver) (string, string, bool, error)
	CommitPortfolioRoot(owner, homeID, token, key string) (string, error)
	ReviewPortfolioTreeScan(owner, homeID, rootID string) (sessionhttp.PortfolioTreeScanReview, error)
	CommitPortfolioTreeScan(ctx context.Context, owner, homeID, rootID, token, key string) (sessionhttp.PortfolioScanOutcome, error)
}

// listSongs runs the song list's own three reviews and commits, each only if
// its review is what the card promised. It returns "" when the songs are
// listed, or the sentence that says where it stopped.
func (c *musicHomeChoices) listSongs(ctx context.Context, owner, homeID string, p musicHomeIntent, receipt string) string {
	return listBaseSongs(ctx, c.b.sessionHandler, c.b.workspaceStore, owner, homeID, p, receipt)
}

func listBaseSongs(ctx context.Context, h baseSongLibrary, store workspace.Store, owner, homeID string, p musicHomeIntent, receipt string) string {
	folder := p.Folder
	operation := func(step string) string { return "base-setup:" + receipt[:24] + ":" + step }
	stop := func(step, line string) string {
		logger.Warn("Base set-up stopped before a song-list step", logger.Fields{"workspace_id": homeID, "step": step})
		return line
	}
	state, err := h.PortfolioLibraryState(owner, homeID, p.Target.Source)
	if err != nil {
		return stop("read", "The song list could not be read. Finish it from the Map.")
	}
	if !state.Initialized {
		token, linked, err := h.ReviewPortfolioLibrary(owner, homeID)
		if err != nil {
			return stop("start", "The song list was not started. Start it from the Map.")
		}
		if linked != 0 {
			return stop("start", fmt.Sprintf("The song list was not started: it would also bring in %d saved %s, which this review did not show. Start it from the Map.", linked, plural(linked, "link", "links")))
		}
		if err := h.CommitPortfolioLibrary(owner, homeID, token, operation("start")); err != nil {
			return stop("start", "The song list was not started. Start it from the Map.")
		}
	}
	rootID := state.RootID
	if rootID == "" {
		token, path, scan, err := h.ReviewPortfolioRoot(ctx, owner, homeID, "base-setup-"+homeID, reviewedMusicRoot{p.Target})
		switch {
		case errors.Is(err, projectlibrary.ErrUnavailable):
			return stop("connect", folder+" was not connected: it moved or changed since the review. Choose it again from the Map.")
		case err != nil:
			return stop("connect", folder+" was not connected. Connect it from the Map.")
		case path != p.Target.Source || scan:
			return stop("connect", folder+" was not connected: its review differs from what this set-up showed. Connect it from the Map.")
		}
		if rootID, err = h.CommitPortfolioRoot(owner, homeID, token, operation("connect")); err != nil || rootID == "" {
			return stop("connect", folder+" was not connected. Connect it from the Map.")
		}
	}
	if err := workspace.RecordHomeSetupRoot(store, homeID, rootID); err != nil && !errors.Is(err, workspace.ErrHomeSetupMissing) {
		logger.Warn("Base set-up could not note its song folder", logger.Fields{"workspace_id": homeID, "error": err.Error()})
	}
	if state.RootID != "" && state.Scanned {
		return ""
	}
	review, err := h.ReviewPortfolioTreeScan(owner, homeID, rootID)
	if err != nil {
		return stop("list", "The songs in "+folder+" were not listed. Find them from the Map.")
	}
	want := expectedBaseSongs()
	if review.RootID != rootID || !review.IncludesScan || review.ScopeID != "" || review.Scope != want.Scope || review.MaxEntries != want.MaxEntries ||
		review.RootPath != p.Target.Source || review.InterruptsPriorScan || review.ReadsSongDetails {
		return stop("list", "The songs in "+folder+" were not listed: the listing differs from what this set-up showed. Review it from the Map.")
	}
	outcome, err := h.CommitPortfolioTreeScan(ctx, owner, homeID, rootID, review.Token, operation("list"))
	if err != nil || (outcome.Status != "complete" && outcome.Status != "partial") {
		return stop("list", "Listing the songs in "+folder+" did not finish. Try again from the Map.")
	}
	return ""
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

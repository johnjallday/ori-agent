package server

import (
	"context"
	"encoding/json"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderagenthttp"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/foldersetup"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
)

// Set up Base's tools step (base-hires-assistant): the reviewed integration
// that opens the songs the manager's look found, installed by the same press
// through that integration's own install quest (the one the song list's tools
// review opens), never a second installer. The card shows everything that
// review discloses before the press, and the press is held to the release the
// card showed. A tools step that fails or cannot run never stops the Base or
// its song list; it only means the Base's assistant is not hired by the press.

// toolsUnavailable is a baseTools step that cannot run; Why says why.
const toolsUnavailable = "unavailable"

// baseTools is where the songs' integration stands for the card and the press.
type baseTools struct {
	Entry reviewedintegration.Entry
	// Songs is how many of the look's songs it opens.
	Songs int
	// Step is install, enable or update; "" when the tools are ready, and
	// toolsUnavailable when no step can run.
	Step string
	Why  string
	// Version is the release the step puts in place (or turns on); Installed
	// the installed one it replaces.
	Version, Installed string
	// Fingerprint and Revision bind the press to the exact release and state
	// the card disclosed.
	Fingerprint, Revision string
	// Review is the integration's own review material, shown on the card.
	Review *setupjourney.IntegrationProjection
}

// runs says the press installs, turns on or updates the tools.
func (t *baseTools) runs() bool {
	return t != nil && (t.Step == personalassistant.FolderInstallInstall || t.Step == personalassistant.FolderInstallEnable ||
		t.Step == personalassistant.FolderInstallUpdate)
}

// ready says the tools are in place before the press.
func (t *baseTools) ready() bool { return t != nil && t.Step == "" }

// songsIntegration is the reviewed integration that opens the songs the look
// found: the largest song shape (within the portfolio's) whose format the
// host's recognition table ties to a reviewed integration. Installed apps
// never choose it, and a format the look did not see never does.
func songsIntegration(facts foldermap.Facts) (reviewedintegration.Entry, int, bool) {
	var shape folderdigest.Shape
	if facts.Portfolio != nil {
		shape = facts.Portfolio.Shape
	}
	for _, found := range facts.Shapes {
		if shape != "" && found.Shape != shape {
			continue
		}
		key, ok := folderdigest.IntegrationKeyForProjectFormat(found.Format)
		if !ok {
			continue
		}
		if entry, ok := reviewedintegration.Get(key); ok {
			return entry, found.Count, true
		}
	}
	return reviewedintegration.Entry{}, 0, false
}

// integrationReviewer is the reviewed integration adapter's own read-only
// review, which discloses the release an action would put in place.
type integrationReviewer interface {
	Review(ctx context.Context, scope setupjourney.ReadScope, actionID setupjourney.ActionID, input json.RawMessage) (setupjourney.ActionReviewMaterial, error)
}

// tools reads where the songs' integration stands, writing nothing: the same
// canonical read the install quest makes, never its journey rows. nil when no
// reviewed integration opens the songs the look found.
func (c *musicHomeChoices) tools(ctx context.Context, owner string, facts foldermap.Facts, assistantLabel func(reviewedintegration.Entry) string) *baseTools {
	entry, songs, ok := songsIntegration(facts)
	if !ok {
		return nil
	}
	t := &baseTools{Entry: entry, Songs: songs}
	b := c.b
	unavailable := func(why string) *baseTools {
		t.Step, t.Why = toolsUnavailable, why
		return t
	}
	label := "its assistant"
	if assistantLabel != nil {
		if named := assistantLabel(entry); named != "" {
			label = named
		}
	}
	name := entry.PluginName()
	if b == nil || b.reviewedIntegrationReader == nil {
		return unavailable(name + " could not be checked now, so set-up does not install it and " + label + " is not hired. Review Base setup again later.")
	}
	scope := setupjourney.ReadScope{OwnerUserID: owner, IntegrationKey: entry.Key, ExpectedBlueprintID: entry.ExpectedBlueprintID,
		ExpectedAssistantProgramID: entry.ExpectedProgramID}
	read, err := b.reviewedIntegrationReader.Read(ctx, scope)
	if err != nil || read.Integration == nil {
		return unavailable(name + " could not be checked now, so set-up does not install it and " + label + " is not hired. Review Base setup again later.")
	}
	if read.Complete {
		t.Version, t.Installed, t.Revision = read.Integration.InstalledVersion, read.Integration.InstalledVersion, read.Integration.StateRevision
		return t
	}
	var action setupjourney.ActionID
	for _, candidate := range []setupjourney.ActionID{setupjourney.ActionReviewInstall, setupjourney.ActionReviewEnable, setupjourney.ActionReviewUpdate} {
		if slices.Contains(read.AvailableActions, candidate) {
			action = candidate
			break
		}
	}
	if action == "" {
		return unavailable(toolsBlockedWhy(entry, read, label))
	}
	reviewer, ok := b.reviewedIntegrationReader.(integrationReviewer)
	if !ok {
		return unavailable(name + " could not be checked now, so set-up does not install it and " + label + " is not hired. Review Base setup again later.")
	}
	material, err := reviewer.Review(ctx, scope, action, nil)
	if err != nil || material.Integration == nil || material.Integration.Trust == nil || material.Integration.Trust.Fingerprint == "" {
		return unavailable(name + " could not be checked now, so set-up does not install it and " + label + " is not hired. Review Base setup again later.")
	}
	shown := material.Integration
	t.Review, t.Fingerprint, t.Revision, t.Installed = shown, shown.Trust.Fingerprint, shown.StateRevision, shown.InstalledVersion
	switch action {
	case setupjourney.ActionReviewInstall:
		t.Step, t.Version = personalassistant.FolderInstallInstall, shown.ExpectedVersion
	case setupjourney.ActionReviewEnable:
		t.Step, t.Version = personalassistant.FolderInstallEnable, shown.InstalledVersion
	default:
		t.Step, t.Version = personalassistant.FolderInstallUpdate, shown.ExpectedVersion
		// The replacement guard refuses an update a Base pinned to the installed
		// release would strand; the card says so instead of promising it.
		if refusal := c.toolsUpdateBlocked(entry, shown.ExpectedVersion); refusal != nil {
			t.Review, t.Fingerprint = nil, ""
			return unavailable(refusal.HomeName + " uses the installed " + name + ", so set-up does not update it and " + label +
				" is not hired. Review its upgrade on that Base, then add " + label + " from this Base.")
		}
	}
	return t
}

// toolsUpdateBlocked is the Base an update of the installed integration would
// strand, or nil.
func (c *musicHomeChoices) toolsUpdateBlocked(entry reviewedintegration.Entry, version string) *plugin.HomeUpgradeRequiredError {
	b := c.b
	if b == nil || b.pluginHandler == nil {
		return nil
	}
	installed, err := b.pluginHandler.Manager().List()
	if err != nil {
		return nil
	}
	for _, candidate := range installed {
		if candidate.Name == entry.PluginID {
			return homeUpgradeBlocking(b.workspaceStore, candidate, version)
		}
	}
	return nil
}

// toolsBlockedWhy says why no tools step can run, from the install quest's
// own reason, and what that means for the Base.
func toolsBlockedWhy(entry reviewedintegration.Entry, read setupjourney.CanonicalStepRead, assistant string) string {
	name := entry.PluginName()
	tail := ", so set-up does not install it and " + assistant + " is not hired."
	switch read.BlockedReason {
	case setupjourney.ReasonIntegrationUnsupported:
		if !slices.Contains(entry.SupportedPlatforms, runtime.GOOS+"/"+runtime.GOARCH) {
			return name + " runs only on " + platformWords(entry.SupportedPlatforms) + tail
		}
		return "No release of " + name + " runs on this version of Ori" + tail
	case setupjourney.ReasonIntegrationIdentityMismatch, setupjourney.ReasonIntegrationLocalUnverified:
		return "The installed " + name + " is not Ori's reviewed release" + tail + " Check it on the Plugins page."
	case setupjourney.ReasonIntegrationDisabled:
		return "The installed " + name + " is turned off and cannot be checked" + tail + " Check it on the Plugins page."
	case setupjourney.ReasonIntegrationReleaseNotReady:
		return "Ori has no reviewed release of " + name + " to install" + tail
	}
	return name + " could not be checked now" + tail + " Review Base setup again later."
}

// platformWords names the platforms an integration runs on, in plain words.
func platformWords(platforms []string) string {
	words := make([]string, 0, len(platforms))
	for _, platform := range platforms {
		switch platform {
		case "darwin/arm64":
			words = append(words, "Macs with Apple silicon")
		case "darwin/amd64":
			words = append(words, "Intel Macs")
		default:
			words = append(words, platform)
		}
	}
	if len(words) == 0 {
		return "other computers"
	}
	return strings.Join(words, " and ")
}

// songsPhrase is "the 7 <app> songs" for the tools' step.
func (t *baseTools) songsPhrase(noun string) string {
	app := strings.TrimSpace(t.Entry.DisplayName)
	if noun == "" {
		noun = "songs"
	}
	if t.Songs == 1 {
		return "the " + app + " " + strings.TrimSuffix(noun, "s")
	}
	if t.Songs > 1 {
		return "the " + strconv.Itoa(t.Songs) + " " + app + " " + noun
	}
	return "its " + app + " " + noun
}

// step is the tools' line in the press's steps; ok is false when none runs.
func (t *baseTools) step(noun string) (folderagenthttp.HomeSetupStep, bool) {
	if !t.runs() {
		return folderagenthttp.HomeSetupStep{}, false
	}
	name := t.Entry.PluginName()
	opens := "Lets Ori open " + t.songsPhrase(noun) + " here."
	source := t.Entry.SourceLabel
	step := folderagenthttp.HomeSetupStep{Kind: "tools", Chip: t.Version}
	switch t.Step {
	case personalassistant.FolderInstallEnable:
		step.Title = "Turn on " + name
		step.Detail = "It is installed but turned off. " + opens
	case personalassistant.FolderInstallUpdate:
		step.Title, step.Chip = "Update "+name, t.Installed+" → "+t.Version
		step.Detail = opens + " Ori replaces the installed release with the reviewed one from " + source + ", after checking its fingerprint."
	default:
		step.Title = t.Entry.InstallTitle
		step.Detail = opens + " Ori downloads the reviewed release from " + source + ", checks its fingerprint, installs it and turns it on."
	}
	return step, true
}

// disclosure is what the tools' own install review shows, for the card.
func (t *baseTools) disclosure() *folderagenthttp.HomeSetupTools {
	if t == nil || t.ready() {
		return nil
	}
	out := &folderagenthttp.HomeSetupTools{Name: t.Entry.PluginName(), App: t.Entry.DisplayName, Why: t.Why}
	if !t.runs() {
		return out
	}
	out.Step, out.Version, out.InstalledVersion = t.Step, t.Version, t.Installed
	out.About = t.Entry.InstallDescription
	out.Scope = "These tools are for Ori. They do not install or open the desktop " + t.Entry.DisplayName + " app."
	if shown := t.Review; shown != nil {
		out.PluginID, out.Publisher, out.Source, out.SourceURL = shown.PluginID, shown.Publisher, shown.SourceLabel, shown.SourceURL
		out.MinimumVersion = shown.MinimumVersion
		out.Platforms = append([]string(nil), shown.SupportedPlatforms...)
		out.HostFeatures = append([]string(nil), shown.RequiredHostFeatures...)
		if !shown.ReleaseChecked && t.Step != personalassistant.FolderInstallEnable {
			out.ReleaseNote = "The latest release could not be checked. Ori will install the minimum reviewed version."
		}
		if shown.Trust != nil {
			out.Trust = *shown.Trust
			out.FirstOri, out.Purpose = t.Entry.SetupPreview(t.Version, shown.Trust)
		}
	}
	return out
}

// installTools runs the tools step through the integration's own install
// quest, held to the release the card showed. ok says the tools are in place;
// line says what went wrong when they are not.
func (c *musicHomeChoices) installTools(ctx context.Context, owner, homeID string, t *baseTools, assistant string) (bool, string) {
	switch {
	case t == nil:
		return false, ""
	case t.ready():
		return true, ""
	case !t.runs():
		return false, ""
	}
	name := t.Entry.PluginName()
	failed := name + " could not be installed"
	switch t.Step {
	case personalassistant.FolderInstallEnable:
		failed = name + " could not be turned on"
	case personalassistant.FolderInstallUpdate:
		failed = name + " could not be updated"
	}
	if assistant != "" {
		failed += ", so " + assistant + " was not hired. Finish it from the Map."
	} else {
		failed += ". Putting songs on the map asks for it again."
	}
	b := c.b
	if b == nil || b.setupJourneyService == nil {
		return false, failed
	}
	install, err := b.setupJourneyService.ForHostQuest(ctx, owner, t.Entry.InstallQuestID())
	if err == nil {
		err = foldersetup.InstallReviewedRelease(ctx, scopedJourney{service: install, userID: owner},
			foldersetup.ReviewedRelease{State: t.Step, PluginID: t.Entry.PluginID, Version: t.Version, Fingerprint: t.Fingerprint}, nil)
	}
	if err != nil {
		logger.Warn("Base set-up could not install the songs' tools", logger.Fields{"workspace_id": homeID, "integration": t.Entry.Key,
			"step": t.Step, "reason": foldersetup.StopReason(err), "error": err.Error()})
		return false, failed
	}
	if b.folderSetupHost != nil {
		b.folderSetupHost.forgetAll()
	}
	return true, ""
}

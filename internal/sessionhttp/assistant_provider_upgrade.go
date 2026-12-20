package sessionhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// HomePackageUpgrades is the reviewed Home package upgrade
// (independent-program-homes.md §6.1) as the Home page sees it.
type HomePackageUpgrades interface {
	Status(ctx context.Context, ownerID, pluginID string) (*homeupgrade.Operation, error)
	Review(ctx context.Context, ownerID, pluginID string) (homeupgrade.Review, error)
	Commit(ctx context.Context, ownerID, pluginID, reviewToken string) (homeupgrade.Operation, error)
	Attempt(ctx context.Context, ownerID, pluginID, reviewToken string) (homeupgrade.Attempt, error)
}

// SetHomePackageUpgrades wires the upgrade and the Plugins page's cached update
// availability. Reading availability never resolves a source.
func (h *Handler) SetHomePackageUpgrades(upgrades HomePackageUpgrades, availability func() plugin.UpdateSnapshot) {
	h.homePackageUpgrades = upgrades
	h.pluginUpdateSnapshot = availability
}

type providerUpgradeView struct {
	PluginID         string `json:"plugin_id"`
	InstalledVersion string `json:"installed_version"`
	AvailableVersion string `json:"available_version,omitempty"`
	Available        bool   `json:"available"`
	// Operation is the package's operation while it still holds the package;
	// LastOperation is the newest one once it has finished. Neither is the
	// outcome of any particular review's commit.
	Operation     *providerUpgradeOperationView `json:"operation,omitempty"`
	LastOperation *providerUpgradeOperationView `json:"last_operation,omitempty"`
	// StatusUnavailable says the operation could not be read, so its absence
	// means nothing.
	StatusUnavailable bool `json:"status_unavailable,omitempty"`
	// Homes are the owner's Homes the package backs, listed only when the
	// upgrade is addressed by plugin rather than from one of them.
	Homes []providerUpgradeHomeLink `json:"homes,omitempty"`
}

// providerUpgradeHomeLink names one of the owner's Homes, with its page when
// it has one.
type providerUpgradeHomeLink struct {
	Name string `json:"name"`
	Link string `json:"link,omitempty"`
}

type providerUpgradeOperationView struct {
	ID          string                     `json:"id"`
	Status      string                     `json:"status"`
	FromVersion string                     `json:"from_version"`
	ToVersion   string                     `json:"to_version"`
	Reason      string                     `json:"reason,omitempty"`
	Agents      []homeupgrade.AgentOutcome `json:"agents,omitempty"`
	UpdatedAt   time.Time                  `json:"updated_at"`
}

type providerUpgradeRoleView struct {
	RoleID string `json:"role_id"`
	Label  string `json:"label"`
	Old    string `json:"old"`
	New    string `json:"new"`
}

type providerUpgradeHomeView struct {
	Name     string                  `json:"name"`
	Link     string                  `json:"link,omitempty"`
	Projects []string                `json:"projects"`
	Agents   []homeupgrade.PlanAgent `json:"agents"`
	// Description is "replace" when the Base's description still matches the
	// older type description and changes with it, "keep" when it was edited,
	// and omitted when the type description does not change.
	Description string `json:"description,omitempty"`
}

type providerUpgradeReviewView struct {
	Token        string                                   `json:"token"`
	ExpiresAt    time.Time                                `json:"expires_at"`
	PluginID     string                                   `json:"plugin_id"`
	IconPNG      string                                   `json:"icon_png,omitempty"`
	FromVersion  string                                   `json:"from_version"`
	ToVersion    string                                   `json:"to_version"`
	Roles        []providerUpgradeRoleView                `json:"roles"`
	Homes        []providerUpgradeHomeView                `json:"homes"`
	TrashedHomes int                                      `json:"trashed_homes,omitempty"`
	Skills       []string                                 `json:"skills"`
	Warnings     []string                                 `json:"warnings,omitempty"`
	DisplayWords []projecttemplates.HomeDisplayWordChange `json:"display_words,omitempty"`
	// Additions are what the newer release adds to each Home besides guidance,
	// one plain sentence each.
	Additions []string `json:"additions,omitempty"`
	// Dashboard is the newer release's full-page tab and everything it reads,
	// listed in full so the owner approves the changed list (plugin
	// dashboards PRD 39), and the columns it adds to the Files tab. It is the
	// same disclosure the install prompt shows.
	Dashboard *plugin.DashboardDisclosure `json:"dashboard,omitempty"`
	// DashboardPageChange says what the release does to that tab: added,
	// changed, removed, or empty when the installed release already has the
	// same tab, so the review never says a tab is added that is already there.
	DashboardPageChange string `json:"dashboard_page_change,omitempty"`
	// LaterVersion is the newest release when it is newer than this review's:
	// the upgrade moves one release at a time when two cannot be taken
	// together, so that one comes in its own review after this one
	// (tags-by-kind 2.1). It is not part of the plan.
	LaterVersion string `json:"later_version,omitempty"`
}

// providerUpgradeTagKindsAddition is the review's line for kinds a release
// brings to the tags field (tags-by-kind R31): "Tags get kinds: Genre, Type,
// Mood, with 19 starter words. Every song keeps its tags." Labels and words
// are the package's own text.
func providerUpgradeTagKindsAddition(kinds *homeupgrade.PlanTagKinds) string {
	label := strings.TrimSpace(kinds.FieldLabel)
	if label == "" {
		label = "Tags"
	}
	noun := strings.ToLower(strings.TrimSpace(kinds.Noun))
	if noun == "" {
		noun = "project"
	}
	words := fmt.Sprintf("%d starter words", kinds.Words)
	if kinds.Words == 1 {
		words = "1 starter word"
	}
	names := strings.Join(kinds.Kinds, ", ")
	switch {
	case kinds.Added:
		return label + " get kinds: " + names + ", with " + words + ". Every " + noun + " keeps its " + strings.ToLower(label) + "."
	case len(kinds.Kinds) > 0:
		return label + " get more kinds: " + names + ", and " + words + " in all. Every " + noun + " keeps its " + strings.ToLower(label) + "."
	}
	return label + " get " + words + " more. Every " + noun + " keeps its " + strings.ToLower(label) + "."
}

// providerUpgradeDashboardAdditions are the review's lines for a release that
// adds, changes or removes the plugin's full-page tab, the columns it adds to
// the Files tab, or both. page and tree are the plan's change to each part
// ("added", "changed", "removed" or ""), so a part the release leaves alone is
// not mentioned: a release that adds a tab beside columns it already had says
// only that it adds the tab. One part taking the other's place is one line.
func providerUpgradeDashboardAdditions(page, tree string, dashboard *plugin.DashboardDisclosure) []string {
	label, columns := "", ""
	listed := "Everything it reads is listed below."
	if dashboard != nil {
		label = strings.TrimSpace(dashboard.Label)
		switch hosts, screens := len(dashboard.Hosts) > 0, len(dashboard.Screens) > 0; {
		case hosts && screens:
			listed = "Everything it reads, every outside service it contacts and every screen of Ori's it may ask for is listed below."
		case hosts:
			listed = "Everything it reads and every outside service it contacts is listed below."
		case screens:
			listed = "Everything it reads and every screen of Ori's it may ask for is listed below."
		}
		if dashboard.FileTree != nil {
			columns = strings.Join(dashboard.FileTree.Columns, ", ")
		}
	}
	// named puts the tab's name after its mention, and the closing comma only
	// when the sentence goes on.
	named := func(mention, rest string) string {
		switch {
		case label == "":
			return mention + rest
		case strings.HasPrefix(rest, "."):
			return mention + ", “" + label + "”" + rest
		default:
			return mention + ", “" + label + "”," + rest
		}
	}
	switch {
	case tree == homeupgrade.DashboardRemoved && page == homeupgrade.DashboardAdded:
		// The page's own words follow in its section.
		return []string{named("Replaces its columns on the Files tab with a full-page tab", " on this Base. ") + listed}
	case page == homeupgrade.DashboardRemoved && tree == homeupgrade.DashboardAdded:
		return []string{"Replaces its full-page tab with columns on the Files tab on this Base: " + columns + ". " + plugin.FileTreeDisclosureSummary}
	}
	var lines []string
	// The columns are worded with their headings, that the Home opens on that
	// tab, and that Ori draws it (home-song-tree R6, R7).
	switch tree {
	case homeupgrade.DashboardAdded:
		lines = append(lines, "Adds columns to the Files tab on this Base: "+columns+". "+plugin.FileTreeDisclosureSummary)
	case homeupgrade.DashboardChanged:
		lines = append(lines, "Changes the columns it adds to the Files tab on this Base: "+columns+". "+plugin.FileTreeDisclosureSummary)
	case homeupgrade.DashboardRemoved:
		lines = append(lines, "Removes its columns from the Files tab. The tab stays.")
	}
	switch page {
	case homeupgrade.DashboardAdded:
		lines = append(lines, named("Adds a full-page tab", " to this Base. ")+listed)
	case homeupgrade.DashboardChanged:
		lines = append(lines, named("Changes its full-page tab", ". ")+listed)
	case homeupgrade.DashboardRemoved:
		lines = append(lines, "Removes its full-page tab.")
	}
	return lines
}

// providerUpgradeProfileAddition is the review's line for a release that adds
// a profile card: the card's own title, and that the upgrade itself looks for
// and reads nothing.
func providerUpgradeProfileAddition(title string) string {
	title = strings.TrimSpace(title)
	if title == "" {
		return "Adds a profile card to this Base. Nothing is detected or read until you open it."
	}
	article := "a"
	if strings.ContainsRune("AEIOUaeiou", rune(title[0])) {
		article = "an"
	}
	return "Adds " + article + " " + title + " card to this Base. Nothing is detected or read until you open it."
}

// providerUpgradeProjectCardAddition is the review's line for a release that
// adds the package's project-card words (PRD #792 FR10).
func providerUpgradeProjectCardAddition(plural string) string {
	plural = strings.ToLower(strings.TrimSpace(plural))
	if plural == "" {
		plural = "projects"
	}
	return "Adds the package's words for the " + plural + " card and roster. Nothing else changes."
}

// providerUpgradeProjectCardFieldAddition is the review's line for a field a
// release appends to the card: the package's own label and noun, and that
// nothing is filled in (home-songs-style).
func providerUpgradeProjectCardFieldAddition(field homeupgrade.PlanProjectCardField, noun string) string {
	label := strings.TrimSpace(field.Label)
	noun = strings.ToLower(strings.TrimSpace(noun))
	if noun == "" {
		noun = "project"
	}
	tail := " It stays empty until you fill it in."
	if field.Kind == projecttemplates.ProjectCardFieldTags {
		tail = " Nothing is set until you add some."
	}
	return "Adds the field “" + label + "” to each " + noun + "." + tail
}

// providerUpgradeProjectSheetAddition is the review's line for a release that
// adds the Home's sheet. It names the package's own plural for its projects and
// no column, and that the upgrade itself reads nothing.
func providerUpgradeProjectSheetAddition(plural string) string {
	plural = strings.ToLower(strings.TrimSpace(plural))
	if plural == "" {
		plural = "projects"
	}
	return "Adds the details of your " + plural + " that this Base's manager can ask an app's plugin to fill in. This update reads nothing."
}

// providerUpgradeResourceAddition is the review's line for a release that lets
// the Home have a resource workspace: the Home package's own label for it,
// that the upgrade creates and reads nothing, and what will be shared once
// the owner sets it up.
func providerUpgradeResourceAddition(label string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		label = "a resource workspace"
	}
	return "Adds " + label + " to this Base. Nothing is created or read until you set it up. " +
		"Once set up, assistants in this Base's projects can look up entries from sources you approve."
}

// providerUpgradeProjectTeamAddition is the review's line for a release that
// adds a team for songs made in other apps (plain-song-team R32): the apps by
// the host table's names, the team's assistant by its declared label, that
// songs keep the team they have, and that nothing is put on the map or hired
// by the update: "Adds a team for songs made in <apps>, with a <role> you can
// add later. …"
func providerUpgradeProjectTeamAddition(team homeupgrade.PlanProjectTeam) string {
	apps := "other apps"
	switch len(team.Apps) {
	case 0:
	case 1:
		apps = team.Apps[0]
	default:
		apps = strings.Join(team.Apps[:len(team.Apps)-1], ", ") + " and " + team.Apps[len(team.Apps)-1]
	}
	// The package's own word for its projects, as the other lines use it.
	noun := strings.ToLower(strings.TrimSpace(team.NounPlural))
	if noun == "" {
		noun = "projects"
	}
	line := "Adds a team for " + noun + " made in " + apps
	if len(team.RoleLabels) == 1 && strings.TrimSpace(team.RoleLabels[0]) != "" {
		line += ", with a " + strings.TrimSpace(team.RoleLabels[0]) + " you can add later"
	}
	return line + ". " + strings.ToUpper(noun[:1]) + noun[1:] + " keep the team they have, and nothing is put on the map until you press it."
}

type providerUpgradeCommitRequest struct {
	Token string `json:"token"`
}

// providerUpgradeAttemptView is what became of one review's commit: its
// operation, or, when it started none, the review's state (pending, expired
// or unknown).
type providerUpgradeAttemptView struct {
	Operation *providerUpgradeOperationView `json:"operation,omitempty"`
	Review    string                        `json:"review,omitempty"`
}

// providerUpgradeScope resolves the owner's Home and the package its pin names.
func (h *Handler) providerUpgradeScope(w http.ResponseWriter, r *http.Request) (string, *workspace.Workspace, bool) {
	unavailable := func() (string, *workspace.Workspace, bool) {
		_ = orihttp.RespondNotFound(w, "This Base has no package upgrade")
		return "", nil, false
	}
	if h == nil || h.workspaceTaskStore == nil || h.currentUserID == nil || h.homePackageUpgrades == nil {
		return unavailable()
	}
	owner, err := h.currentUserID(r.Context())
	if err != nil || strings.TrimSpace(owner) == "" {
		return unavailable()
	}
	id := strings.TrimSpace(r.PathValue("workspaceID"))
	station, err := h.workspaceTaskStore.Get(id)
	if err != nil || station == nil || station.ID != id || station.OwnerUserID != owner {
		return unavailable()
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.HomeProvider == nil || state.Key.Normalize().OwnerUserID != owner {
		return unavailable()
	}
	return owner, station, true
}

// providerUpgradeSummary reports whether a newer release of the Home's package
// is available, and the package's newest operation.
func (h *Handler) providerUpgradeSummary(ctx context.Context, owner string, station *workspace.Workspace) *providerUpgradeView {
	state := station.GetAssistantProgramState()
	if h == nil || h.homePackageUpgrades == nil || state == nil || state.HomeProvider == nil {
		return nil
	}
	return h.providerUpgradeStatus(ctx, owner, state.HomeProvider.PluginID, state.HomeProvider.PluginVersion)
}

// providerUpgradeStatus reads the cached availability of a newer release, which
// never resolves a source, and the package's newest operation.
func (h *Handler) providerUpgradeStatus(ctx context.Context, owner, pluginID, installedVersion string) *providerUpgradeView {
	view := &providerUpgradeView{PluginID: pluginID, InstalledVersion: installedVersion}
	if h.pluginUpdateSnapshot != nil {
		for _, update := range h.pluginUpdateSnapshot().Updates {
			if update.Name == pluginID && update.Available && update.AvailableVersion != installedVersion {
				view.Available, view.AvailableVersion = true, update.AvailableVersion
			}
		}
	}
	operation, err := h.homePackageUpgrades.Status(ctx, owner, pluginID)
	switch {
	case err != nil:
		logger.Warn("Home package upgrade status unavailable", logger.Fields{"plugin": pluginID, "error": err.Error()})
		view.StatusUnavailable = true
	case operation == nil:
	case operation.Active():
		view.Operation = providerUpgradeOperation(*operation)
	default:
		view.LastOperation = providerUpgradeOperation(*operation)
	}
	return view
}

// providerUpgradeHomeLink is the page of one of the owner's live Homes, built
// from the Home's own record. It is empty for a Home without a folder slug or
// one that is not the owner's; it never carries the workspace ID.
func (h *Handler) providerUpgradeHomeLink(owner, homeID string) string {
	if h == nil || h.workspaceTaskStore == nil {
		return ""
	}
	home, err := h.workspaceTaskStore.Get(homeID)
	if err != nil || home == nil {
		return ""
	}
	return ownerHomeLink(owner, home)
}

func ownerHomeLink(owner string, home *workspace.Workspace) string {
	slug := strings.TrimSpace(home.FolderSlug)
	if slug == "" || home.OwnerUserID != owner || home.Status == workspace.StatusTrashed || home.Status == workspace.StatusMissing {
		return ""
	}
	return "/workspaces/" + url.PathEscape(slug) + "/assistant"
}

func providerUpgradeOperation(operation homeupgrade.Operation) *providerUpgradeOperationView {
	return &providerUpgradeOperationView{
		ID: operation.ID, Status: operation.Status, FromVersion: operation.Plan.FromVersion, ToVersion: operation.Plan.ToVersion,
		Reason: operation.Outcome.Reason, Agents: operation.Outcome.Agents, UpdatedAt: operation.UpdatedAt,
	}
}

// GetAssistantProviderUpgrade is GET .../assistant-program/provider-upgrade.
func (h *Handler) GetAssistantProviderUpgrade(w http.ResponseWriter, r *http.Request) {
	owner, station, ok := h.providerUpgradeScope(w, r)
	if !ok {
		return
	}
	_ = orihttp.RespondSuccess(w, h.providerUpgradeSummary(r.Context(), owner, station))
}

// ReviewAssistantProviderUpgrade is POST .../assistant-program/provider-upgrade/review.
// It inspects the release the Plugins page would install and records the
// review; it installs and rebinds nothing.
func (h *Handler) ReviewAssistantProviderUpgrade(w http.ResponseWriter, r *http.Request) {
	owner, station, ok := h.providerUpgradeScope(w, r)
	if !ok {
		return
	}
	var request struct{}
	if !h.decodeAssistantProgramJSON(w, r, &request) {
		return
	}
	h.respondProviderUpgradeReview(w, r, owner, station.GetAssistantProgramState().HomeProvider.PluginID)
}

// respondProviderUpgradeReview reviews the upgrade of every Home the package
// backs, whichever page asked.
func (h *Handler) respondProviderUpgradeReview(w http.ResponseWriter, r *http.Request, owner, pluginID string) {
	review, err := h.homePackageUpgrades.Review(r.Context(), owner, pluginID)
	if err != nil {
		respondProviderUpgradeError(w, err, nil)
		return
	}
	plan := review.Plan
	view := providerUpgradeReviewView{
		Token: review.Token, ExpiresAt: review.ExpiresAt, PluginID: plan.PluginID,
		FromVersion: plan.FromVersion, ToVersion: plan.ToVersion, TrashedHomes: plan.TrashedHomes,
		Roles: []providerUpgradeRoleView{}, Homes: make([]providerUpgradeHomeView, 0, len(plan.Homes)),
		IconPNG: review.Trust.IconPNG,
		Skills:  append([]string{}, review.Trust.Skills...), Warnings: review.Trust.Warnings,
		Dashboard: review.Trust.Dashboard, DashboardPageChange: plan.DashboardPageChange,
	}
	for _, program := range plan.Programs {
		view.DisplayWords = append(view.DisplayWords, program.DisplayWords...)
		for _, change := range program.RolePrompts {
			view.Roles = append(view.Roles, providerUpgradeRoleView{RoleID: change.RoleID, Label: change.Label, Old: change.Old, New: change.New})
		}
		if program.AddedDefaultHomeName != "" {
			view.Additions = append(view.Additions, "Suggests “"+program.AddedDefaultHomeName+"” for new Bases. Existing names stay the same.")
		}
		if program.AddsHomeProfile {
			view.Additions = append(view.Additions, providerUpgradeProfileAddition(program.HomeProfileTitle))
		}
		if program.AddsStudioQuestions {
			view.Additions = append(view.Additions, "Adds Music Manager’s studio setup questions. Saved answers and permissions stay the same.")
		}
		if program.AddsProjectCard {
			view.Additions = append(view.Additions, providerUpgradeProjectCardAddition(program.ProjectCardNounPlural))
		}
		for _, field := range program.AddsProjectCardFields {
			view.Additions = append(view.Additions, providerUpgradeProjectCardFieldAddition(field, program.ProjectCardNoun))
		}
		if program.TagKinds != nil {
			view.Additions = append(view.Additions, providerUpgradeTagKindsAddition(program.TagKinds))
		}
		if program.AddsExperience {
			view.Additions = append(view.Additions, "Adds guided setup and a new Overview. Ori uses your saved priorities and session notes to suggest a next step privately. You review changes before saving.")
		}
		if program.AddsProjectSheet {
			view.Additions = append(view.Additions, providerUpgradeProjectSheetAddition(program.ProjectSheetNounPlural))
		}
		for _, attachment := range program.AddsResourceAttachments {
			view.Additions = append(view.Additions, providerUpgradeResourceAddition(attachment.Label))
		}
		if team := program.AddsProjectTeam; team != nil {
			view.Additions = append(view.Additions, providerUpgradeProjectTeamAddition(*team))
		}
	}
	// The tab and the Files columns are plugin-level, so each is one line for
	// the whole release; the "Full-page tab" section lists what the tab reads
	// in full.
	view.Additions = append(view.Additions,
		providerUpgradeDashboardAdditions(plan.DashboardPageChange, plan.DashboardTreeChange, review.Trust.Dashboard)...)
	if plan.IconChanged {
		line := "Updates the plugin icon."
		if view.IconPNG == "" {
			line = "Restores Ori’s default plugin icon."
		}
		view.Additions = append(view.Additions, line)
	}
	if h.pluginUpdateSnapshot != nil {
		for _, update := range h.pluginUpdateSnapshot().Updates {
			if order, ok := reviewedintegration.CompareVersions(update.AvailableVersion, plan.ToVersion); update.Name == pluginID &&
				update.Available && ok && order > 0 {
				view.LaterVersion = update.AvailableVersion
			}
		}
	}
	for _, home := range plan.Homes {
		projects := make([]string, 0, len(home.Projects))
		for _, project := range home.Projects {
			projects = append(projects, project.Name)
		}
		agents := append([]homeupgrade.PlanAgent{}, home.Agents...)
		view.Homes = append(view.Homes, providerUpgradeHomeView{
			Name: home.Name, Link: h.providerUpgradeHomeLink(owner, home.HomeID), Projects: projects, Agents: agents,
			Description: home.Description,
		})
	}
	_ = orihttp.RespondSuccess(w, view)
}

// CommitAssistantProviderUpgrade is POST .../assistant-program/provider-upgrade/commit.
func (h *Handler) CommitAssistantProviderUpgrade(w http.ResponseWriter, r *http.Request) {
	owner, station, ok := h.providerUpgradeScope(w, r)
	if !ok {
		return
	}
	h.respondProviderUpgradeCommit(w, r, owner, station.GetAssistantProgramState().HomeProvider.PluginID)
}

// respondProviderUpgradeCommit commits exactly the reviewed plan the token
// names; the service re-derives it and refuses one that changed.
func (h *Handler) respondProviderUpgradeCommit(w http.ResponseWriter, r *http.Request, owner, pluginID string) {
	var request providerUpgradeCommitRequest
	if !h.decodeAssistantProgramJSON(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.Token) == "" {
		_ = orihttp.RespondBadRequest(w, "Review the upgrade first")
		return
	}
	operation, err := h.homePackageUpgrades.Commit(r.Context(), owner, pluginID, request.Token)
	if err != nil {
		var view *providerUpgradeOperationView
		if operation.ID != "" {
			view = providerUpgradeOperation(operation)
		}
		respondProviderUpgradeError(w, err, view)
		return
	}
	_ = orihttp.RespondSuccess(w, providerUpgradeOperation(operation))
}

// OutcomeAssistantProviderUpgrade is POST .../assistant-program/provider-upgrade/outcome.
func (h *Handler) OutcomeAssistantProviderUpgrade(w http.ResponseWriter, r *http.Request) {
	owner, station, ok := h.providerUpgradeScope(w, r)
	if !ok {
		return
	}
	h.respondProviderUpgradeAttempt(w, r, owner, station.GetAssistantProgramState().HomeProvider.PluginID)
}

// respondProviderUpgradeAttempt answers a client that lost a commit's
// response. The token travels in the body, never in a URL, and the answer is
// only that review's own operation: reading it settles an interrupted
// operation as every upgrade read does, and never commits.
func (h *Handler) respondProviderUpgradeAttempt(w http.ResponseWriter, r *http.Request, owner, pluginID string) {
	var request providerUpgradeCommitRequest
	if !h.decodeAssistantProgramJSON(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.Token) == "" {
		_ = orihttp.RespondBadRequest(w, "Name the reviewed update")
		return
	}
	attempt, err := h.homePackageUpgrades.Attempt(r.Context(), owner, pluginID, request.Token)
	if err != nil {
		respondProviderUpgradeError(w, err, nil)
		return
	}
	view := providerUpgradeAttemptView{Review: attempt.Review}
	if attempt.Operation != nil {
		view.Operation, view.Review = providerUpgradeOperation(*attempt.Operation), ""
	}
	_ = orihttp.RespondSuccess(w, view)
}

var providerUpgradeMessages = map[string]string{
	"home_upgrade_no_homes":           "No Base uses this plugin, so it can be updated from the Plugins page.",
	"home_upgrade_current":            "No newer release of this plugin is available.",
	"home_upgrade_not_guidance_only":  "The newer release changes more than the Base's guidance, so it cannot be applied to existing Bases.",
	"home_upgrade_other_owner":        "Another person's Base uses this plugin, so it cannot be upgraded here.",
	"home_upgrade_pin_mismatch":       "A Base or linked project does not match the installed release. Nothing was changed.",
	"home_upgrade_mirrors_disagree":   "A Base or linked project's saved copies disagree. Nothing was changed.",
	"home_upgrade_repair_active":      "A project role repair is in progress. Finish it, then review the upgrade again.",
	"home_upgrade_active":             "Another upgrade of this plugin is in progress or needs attention.",
	"home_upgrade_review_stale":       "The review expired or something changed since. Review the upgrade again.",
	"home_upgrade_too_large":          "Too many Bases or linked projects to upgrade at once.",
	"home_upgrade_reconcile_required": "The upgrade stopped partway and needs attention. Nothing will be chosen automatically.",
	"home_upgrade_unavailable":        "The upgrade could not be completed. Nothing was changed; try again.",
}

func respondProviderUpgradeError(w http.ResponseWriter, err error, operation *providerUpgradeOperationView) {
	code := homeupgrade.Code(err)
	status := http.StatusConflict
	if code == "home_upgrade_unavailable" && operation == nil {
		status = http.StatusServiceUnavailable
	}
	if code == "home_upgrade_unavailable" && operation != nil && operation.Status == homeupgrade.StatusCancelled {
		code = "home_upgrade_cancelled"
	}
	message := providerUpgradeMessages[code]
	if message == "" {
		message = "The new release could not be installed. Nothing was changed; review the upgrade again."
	}
	apiErr := orihttp.NewAPIError(code, message)
	if operation != nil {
		apiErr = apiErr.WithDetails(operation)
	}
	if writeErr := orihttp.RespondAPIError(w, status, apiErr); writeErr != nil && !errors.Is(writeErr, http.ErrHandlerTimeout) {
		logger.Error("Failed to write response", logger.Fields{"error": writeErr})
	}
}

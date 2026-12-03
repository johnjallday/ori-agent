package web

import (
	"regexp"
	"strings"
	"testing"
)

// TestLoadTemplates_Parses confirms every embedded template parses cleanly.
// Catches malformed Go template syntax in the .tmpl files at test time
// rather than at runtime when a page is requested.
func TestLoadTemplates_Parses(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
}

func TestRenderPluginsIncludesAccessibleUpdateNoticeAndHelperOrder(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	html, err := r.RenderTemplate("plugins", TemplateData{Title: "Plugins - Ori Agent", CurrentPage: "plugins"})
	if err != nil {
		t.Fatalf("RenderTemplate(plugins) failed: %v", err)
	}
	for _, want := range []string{
		`id="pluginUpdateNotice"`,
		`role="status"`,
		`aria-live="polite"`,
		`aria-atomic="true"`,
		`id="pluginUpdateNoticeMarker"`,
		`id="pluginUpdateNoticeTitle"`,
		`id="pluginUpdateNoticeDetail"`,
		`href="/css/plugins.css"`,
		`id="pluginUpdateModal"`,
		`aria-labelledby="pluginUpdateModalLabel"`,
		`aria-describedby="pluginUpdateModalDescription"`,
		`id="pluginUpdateTrustBody"`,
		`id="pluginUpdateConfirm"`,
		`onclick="refreshPluginsPage()"`,
		`src="/js/modules/plugin-update-notifications.js"`,
		`src="/js/plugins.js"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered plugins page missing %q", want)
		}
	}
	helper := strings.Index(html, `src="/js/modules/plugin-update-notifications.js"`)
	page := strings.Index(html, `src="/js/plugins.js"`)
	if helper < 0 || page < 0 || helper > page {
		t.Fatalf("plugin update helper must load before plugins.js: helper=%d page=%d", helper, page)
	}
}

// Both entry points to the reviewed Home package upgrade load the one shared
// dialog and its styles, and every asset they name is actually served.
func TestRenderedUpgradeEntryPointsLoadTheSharedDialog(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	plugins, err := r.RenderTemplate("plugins", TemplateData{Title: "Plugins - Ori Agent", CurrentPage: "plugins"})
	if err != nil {
		t.Fatalf("RenderTemplate(plugins) failed: %v", err)
	}
	home, err := r.RenderTemplate("workspace-assistant", TemplateData{
		Title: "Assistant - Ori Agent",
		Extra: map[string]any{"WorkspaceID": "ws-1", "WorkspaceSlug": "project-one"},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(workspace-assistant) failed: %v", err)
	}
	const style = `href="/css/home-package-upgrade.css"`
	for page, html := range map[string]string{"plugins": plugins, "workspace-assistant": home} {
		if strings.Count(html, style) != 1 {
			t.Errorf("%s page must link the shared upgrade styles exactly once", page)
		}
	}
	// The Home's action announcements are for screen readers only; Bootstrap 5
	// has no .sr-only, so that class left them printed on the page.
	if !strings.Contains(home, `id="assistantProgramActionLive" class="visually-hidden"`) {
		t.Error("the Home page's action announcements must be visually hidden")
	}
	if strings.Count(plugins, `<script type="module" src="/js/modules/home-package-upgrade.js"></script>`) != 1 {
		t.Error("plugins page must load the shared upgrade dialog as a module exactly once")
	}
	for _, asset := range []string{"static/css/home-package-upgrade.css", "static/js/modules/home-package-upgrade.js"} {
		if _, err := Static.ReadFile(asset); err != nil {
			t.Errorf("shared upgrade asset %s is not served: %v", asset, err)
		}
	}
	source, err := Static.ReadFile("static/js/modules/assistant-program.js")
	if err != nil || !strings.Contains(string(source), `from './home-package-upgrade.js'`) {
		t.Errorf("the Home page module must import the shared upgrade dialog: %v", err)
	}
	dialog, err := Static.ReadFile("static/js/modules/home-package-upgrade.js")
	if err != nil || !strings.Contains(string(dialog), "window.HomePackageUpgrade =") {
		t.Errorf("the shared upgrade dialog must register the global plugins.js uses: %v", err)
	}
	page, err := Static.ReadFile("static/js/plugins.js")
	if err != nil || !strings.Contains(string(page), "window.HomePackageUpgrade") {
		t.Errorf("plugins.js must open the shared upgrade dialog: %v", err)
	}
}

func TestRenderProfileIncludesReviewableKnowledgeScopes(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	html, err := r.RenderTemplate("profile", TemplateData{Title: "What Ori knows - Ori Agent"})
	if err != nil {
		t.Fatalf("RenderTemplate(profile) failed: %v", err)
	}
	for _, want := range []string{
		`What Ori knows about you`,
		`id="userKnowledgeOverview"`,
		`id="userKnowledgeWorkspaceList"`,
		`id="userKnowledgeLearningList"`,
		`Excluded until you approve it`,
		`src="/js/modules/user-knowledge.js"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered profile page missing %q", want)
		}
	}
}

func TestRenderWorkspaceAssistantPassesUnquotedIdentityToModule(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	html, err := r.RenderTemplate("workspace-assistant", TemplateData{
		Title: "Assistant - Ori Agent",
		Extra: map[string]any{"WorkspaceID": "ws-1", "WorkspaceSlug": "project-one"},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(workspace-assistant) failed: %v", err)
	}
	for _, want := range []string{`workspaceId: "ws-1"`, `workspaceSlug: "project-one"`, `src="/js/utils/api-client.js"`} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered assistant page missing %q", want)
		}
	}
	if strings.Contains(html, `workspaceSlug: "\"project-one\""`) {
		t.Fatal("rendered assistant page passed JSON quotes as part of the workspace slug")
	}
	if strings.Count(html, `src="/js/utils/api-client.js"`) != 1 {
		t.Fatal("shared API must load exactly once on the standalone Home page")
	}
}

// TestRenderWorkspaceDetailSharedHosts confirms the workspace-detail page (now
// Command-only) carries the hidden shared-hosts container the Command view
// mounts live DOM into, plus the Command mount and the Members panel the
// Detachment surface reuses. The old Detailed subtree and its header identity
// elements are gone.
func TestRenderWorkspaceDetailSharedHosts(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	data := TemplateData{
		Title: "Workspace - Ori Agent",
		Extra: map[string]any{"WorkspaceID": "grp-123"},
	}
	html, err := r.RenderTemplate("workspace-detail", data)
	if err != nil {
		t.Fatalf("RenderTemplate(workspace-detail) failed: %v", err)
	}

	for _, want := range []string{
		`id="workspaceCommandView"`,
		`id="workspace-detail-shared-hosts"`,
		`id="workspace-detail-settings-panel"`,
		`id="workspace-detail-tasks-board"`,
		`id="workspace-detail-tools-card"`,
		`id="workspace-detail-members-panel"`,
		`id="workspace-detail-members-list"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered workspace-detail page missing %q", want)
		}
	}

	// The deleted Detailed view must be gone.
	for _, gone := range []string{
		`id="workspace-detail-view"`,
		`id="workspace-command-toggle"`,
		`id="workspaceDetailPanelBackdrop"`,
	} {
		if strings.Contains(html, gone) {
			t.Errorf("rendered workspace-detail page still contains deleted element %q", gone)
		}
	}
}

func TestWorkspaceDetailHasOneRuntimeCapabilityEntryPoint(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	html, err := r.RenderTemplate("workspace-detail", TemplateData{
		Title: "Workspace - Ori Agent",
		Extra: map[string]any{"WorkspaceID": "runtime-1"},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(workspace-detail) failed: %v", err)
	}
	if count := strings.Count(html, `id="setupWizardStatusChip"`); count != 1 {
		t.Fatalf("authoritative runtime capability entry points = %d, want 1", count)
	}
	for _, gone := range []string{
		`id="reaperReadinessChip"`,
		`id="reaperReadinessCard"`,
		`/js/modules/reaper-setup-card.js`,
		`id="reaperSetupCard"`,
	} {
		if strings.Contains(html, gone) {
			t.Errorf("workspace detail contains duplicate legacy runtime surface %q", gone)
		}
	}
}

// TestRenderTemplatesPage confirms the /templates page renders, carries the
// master/detail scaffold and lifecycle controls, and marks the Settings gear as
// its way in when CurrentPage is "templates".
func TestRenderTemplatesPage(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	data := TemplateData{Title: "Templates - Ori Agent", CurrentPage: "templates"}
	html, err := r.RenderTemplate("templates", data)
	if err != nil {
		t.Fatalf("RenderTemplate(templates) failed: %v", err)
	}

	for _, want := range []string{
		`id="tplList"`,
		`id="tplCreateBtn"`,
		`id="tplImportBtn"`,
		`id="tplDetail"`,
		`id="tplSetupQuest"`,
		`id="tplQuestHeading"`,
		`id="tplQuestOpen"`,
		`id="tplQuestOwnership"`,
		`id="tplQuestStatus"`,
		`id="tplQuestRetry"`,
		`id="tplReadOnlyText"`,
		`id="tplAgentsReadOnlyText"`,
		`id="tplEditTags"`,
		`id="tplNameModal"`,
		`id="tplFileTree"`,
		`id="tplEditorTextarea"`,
		`id="tplDirtyModal"`,
		`id="tplStarterTasksList"`,
		`id="tplStarterTaskAddBtn"`,
		`id="tplEditProjectEntryPath"`,
		`id="tplEditProjectEntryDefault"`,
		`id="tplToolsSkills"`,
		`id="tplToolsMcp"`,
		`id="tplToolsPlugins"`,
		`id="tplToolsSaveBtn"`,
		`/js/modules/templates-page.js`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered templates page missing %q", want)
		}
	}

	// Templates is reached through Settings, so the gear is the current destination.
	if !strings.Contains(openingTag(t, html, `id="navSettingsLink"`), `aria-current="page"`) {
		t.Errorf("Settings gear not marked current on the Templates page")
	}
}

func TestRenderCreateWorkspaceProjectOpenOption(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	html, err := r.RenderTemplate("index", GetDefaultData())
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}
	for _, want := range []string{
		`id="projectTemplateOpenAfterCreate"`,
		`id="projectTemplateOpenAfterCreateToggle"`,
		`Open project after creation`,
		`Uses your system's default app for this file type.`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered Create Workspace modal missing %q", want)
		}
	}
}

// createWorkspaceModalMarkup returns just the Create Workspace modal's markup
// from a rendered page, so wizard assertions — especially absence checks — can't
// be satisfied or broken by unrelated modals on the same page. The modal's footer
// create button is its last element, which makes a reliable end boundary.
func createWorkspaceModalMarkup(t *testing.T, page string) string {
	t.Helper()

	start := strings.Index(page, `id="addFolderModal"`)
	if start < 0 {
		t.Fatalf("rendered page does not contain the Create Workspace modal")
	}
	end := strings.Index(page[start:], `id="createFolderBtn"`)
	if end < 0 {
		t.Fatalf("Create Workspace modal is missing its create button; update this helper")
	}
	return page[start : start+end]
}

// TestRenderCreateWorkspaceWizardReviewContract pins the four-step Create mode
// shell: Blueprint → Details → Team → Review, each step numbered "of 4", with
// Team owning the editable roster surface and Review reading as a confirmation.
func TestRenderCreateWorkspaceWizardReviewContract(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	page, err := r.RenderTemplate("index", GetDefaultData())
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}
	// Scope every assertion to the Create Workspace modal. The page also renders
	// unrelated modals (onboarding has its own "Step N of 3" label), so a
	// page-wide absence check would couple this test to other components.
	html := createWorkspaceModalMarkup(t, page)

	for _, want := range []string{
		// Source setup borrows this shell but never enters ordinary creation.
		`id="sourceSetupDialogHost" class="source-setup-dialog-host" aria-label="Music folder setup" hidden`,
		`id="folderModalTitle" tabindex="-1"`,
		// Four ordered step sections.
		`id="wizardStep1"`,
		`id="wizardStep2"`,
		`id="wizardStep3"`,
		`id="wizardStep4"`,
		`aria-current="step"`,
		// Stepper labels and numbers.
		`data-step="4"`,
		`>Blueprint`,
		`>Details`,
		`>Team`,
		`>Review`,
		`Step 1 of 4`,
		`Step 2 of 4`,
		`Step 3 of 4`,
		`Step 4 of 4`,
		// Step headings: Team/Group Roster assembles, Review confirms.
		`Confirm your team`,
		`Ready to create?`,
		// Blueprint shows a read-only, plan-derived included-agent summary.
		`id="blueprintAgentSummary"`,
		`id="blueprintAgentSummaryText"`,
		`Included agents`,
		// Blueprint keeps selection, briefing, scaffold, add-ons, and Manage.
		`id="templatePicker"`,
		`id="projectTemplateManageLink"`,
		`id="templateBriefing"`,
		`id="templateBriefingScaffoldRow"`,
		`id="templateBriefingAddonsRow"`,
		// Details keeps the project-open preference. Runtime setup is disclosed
		// read-only on Review and never blocks creation.
		`id="projectTemplateOpenAfterCreate"`,
		// Team owns one role roster plus first-render suggestions and the full
		// saved-agent picker. Only Blank exposes an explicit agentless choice.
		`id="workspaceTeamLayout"`,
		`id="workspaceTeamReview"`,
		`id="workspaceRoleRoster"`,
		`id="workspaceTeamRoster"`,
		`id="workspaceTeamIssues"`,
		`id="workspaceBlankAgentlessChoice"`,
		`id="workspaceBlankAgentlessToggle"`,
		`id="workspaceSavedAgentSuggestions"`,
		`id="workspaceSavedAgentSuggestionsList"`,
		`id="existingAgentRosterPanel"`,
		`id="existingAgentRosterSearch"`,
		`id="workspaceTeamLiveRegion"`,
		`id="workspaceTeamBatchActions"`,
		`Resulting workspace team`,
		`Suggested for this workspace`,
		`Create without agents`,
		// Review keeps the read-only post-create setup preview.
		`id="workspaceSetupPreview"`,
		`aria-label="Close create workspace"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered Create Workspace wizard missing %q", want)
		}
	}
	for _, gone := range []string{
		"Select Blueprint",
		"Construct",
		"Template Agents",
		// Three-step remnants.
		"Step 1 of 3",
		"Step 2 of 3",
		"Step 3 of 3",
		"Review &amp; Create",
		"Choose Blueprint",
		"Workspace Details",
		// The Review mount that used to receive relocated Details controls: the
		// mutable readiness cards now stay on Details (FR29-FR31).
		`id="wizardStep3ReviewMount"`,
		`id="wizardStep4ReviewMount"`,
		// The duplicate REAPER-specific pre-create card was replaced by the
		// normalized blueprint setup preview.
		`id="reaperSetupCard"`,
		// The picker is permanent inline markup on Team, so it has no close
		// button and is never opened from a Review-step button.
		`id="closeExistingAgentRosterBtn"`,
		// Blueprint carries NO interactive agent surface (FR20): no map preview,
		// no create-all shortcut, and no reusable-agent setup form.
		`id="workspaceAgentMapPreview"`,
		`id="workspaceAgentMapNode"`,
		`id="workspaceAgentMapStatus"`,
		`id="workspaceAgentMapAvatarAction"`,
		`id="workspaceAgentMapCreateAll"`,
		`id="workspaceAgentMapSpecialists"`,
		`id="workspaceTemplateAgentSetup"`,
		`id="workspaceTemplateAgentSetupForm"`,
		`id="workspaceTemplateAgentSetupSave"`,
		// Agent setup now reuses the sibling Create New Agent modal instead of
		// rendering a second form or child view inside Create Workspace.
		`id="workspaceAgentSetupView"`,
		`id="workspaceAgentSetupFormHost"`,
		`id="workspaceAgentSetupBack"`,
		`id="workspaceAgentSetupSave"`,
		`Create all defaults`,
		`Save reusable agent`,
		// The roster is one list: no nested "Blueprint agents" card, no separate
		// saved-agent list, and no drop zone (FR33, FR63).
		`id="templateAgentReview"`,
		`id="templateAgentReviewMount"`,
		`id="templateAgentReviewList"`,
		`id="existingAgentTeamList"`,
		`id="workspaceTeamDropZone"`,
		`Blueprint agents`,
		`Make a workspace copy`,
		`Drop an existing agent here`,
	} {
		if strings.Contains(html, gone) {
			t.Errorf("rendered Create Workspace wizard contains stale markup/copy %q", gone)
		}
	}
}

func TestSharedAgentCreateFormIsCanonicalAndLoadsBeforeConsumers(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	pages := []string{"index", "workspace-detail", "workspace-task"}
	for _, page := range pages {
		html, err := r.RenderTemplate(page, TemplateData{
			Title: page + " - Ori Agent",
			Extra: map[string]any{"WorkspaceID": "ws-1", "TaskID": "task-1"},
		})
		if err != nil {
			t.Fatalf("RenderTemplate(%s) failed: %v", page, err)
		}

		for marker, want := range map[string]int{
			`id="addAgentModal"`:                     1,
			`id="addAgentModalTitleText"`:            1,
			`id="addAgentForm"`:                      1,
			`id="createAgentBtn"`:                    1,
			`id="cancelAgentBtn"`:                    1,
			`id="agentCreateDraftContext"`:           1,
			`id="agentCreateDraftSummary"`:           1,
			`id="agentCreateFormHost"`:               1,
			`id="agentCreateFormTemplate"`:           1,
			`src="/js/modules/agent-create-form.js"`: 1,
			// The Profile block (description, tags, favorite, appearance) is
			// standalone-only, so a blueprint draft never shows it, and its IDs
			// carry the agentCreate prefix so they cannot collide with a page's
			// own #agentDescription.
			`class="agent-create-profile agent-create-standalone-only"`: 1,
			`id="agentCreateDescription"`:                               1,
			`id="agentCreateTagsHost"`:                                  1,
			`id="agentCreateFavorite"`:                                  1,
			`id="agentCreateAppearanceSection"`:                         1,
			`id="agentCreateAppearanceHost"`:                            1,
		} {
			if got := strings.Count(html, marker); got != want {
				t.Errorf("page %s marker %q count = %d, want %d", page, marker, got, want)
			}
		}
		for _, fieldID := range []string{"agentName", "agentRole", "agentModel", "agentReasoning", "agentSystemPrompt"} {
			if got := strings.Count(html, `id="`+fieldID+`"`); got != 0 {
				t.Errorf("page %s preassigns shared field ID %q %d times; IDs must be mount-scoped", page, fieldID, got)
			}
		}

		helperAt := strings.Index(html, `/js/modules/agent-create-form.js`)
		for _, consumer := range []string{`/js/modules/agents.js`, `/js/modules/sessions.js`} {
			consumerAt := strings.Index(html, consumer)
			if consumerAt >= 0 && (helperAt < 0 || helperAt > consumerAt) {
				t.Errorf("page %s loads shared form helper after consumer %s", page, consumer)
			}
		}
	}
}

// TestCreateWorkspaceTeamDraftLoadsBeforeSessions guards the script-order
// dependencies for the Create Workspace wizard: sessions.js reads both draft
// helpers while binding the modal, so they must be deferred ahead of it on
// every page that renders the modal. Deferred scripts execute in document order.
func TestCreateWorkspaceTeamDraftLoadsBeforeSessions(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	// Every page whose layout includes session-modals.tmpl, which renders
	// components/workspaces/create-workspace-modal.tmpl. "index" covers
	// layout/base.tmpl, which owns its own script block.
	pages := []string{"index", "workspace-detail", "workspace-task"}
	helpers := []string{
		`/js/modules/create-workspace-team-draft.js`,
		`/js/modules/create-workspace-placement-draft.js`,
		// The operation context (build-mode eligibility, step rules) and the
		// assistant's build pane: build mode opens from the assistant's Ask
		// tab on every page, so every page that mounts the modal needs both.
		`/js/modules/workspace-creator-state.js`,
		`/js/modules/create-workspace-build-pane.js`,
	}
	const sessions = `/js/modules/sessions.js`

	for _, page := range pages {
		data := TemplateData{
			Title: page + " - Ori Agent",
			Extra: map[string]any{"WorkspaceID": "ws-1", "TaskID": "task-1"},
		}
		html, err := r.RenderTemplate(page, data)
		if err != nil {
			t.Fatalf("RenderTemplate(%s) failed: %v", page, err)
		}

		if !strings.Contains(html, `id="addFolderModal"`) {
			// If a page stops rendering the modal this assertion is moot; fail
			// loudly rather than silently passing a vacuous check.
			t.Fatalf("page %s no longer renders the Create Workspace modal; update this test", page)
		}

		sessionsAt := strings.Index(html, sessions)
		if sessionsAt < 0 {
			t.Errorf("page %s does not load %s", page, sessions)
			continue
		}
		for _, helper := range helpers {
			helperAt := strings.Index(html, helper)
			if helperAt < 0 {
				t.Errorf("page %s does not load %s", page, helper)
				continue
			}
			if helperAt > sessionsAt {
				t.Errorf("page %s loads %s after %s; draft helpers must come first",
					page, helper, sessions)
			}
		}
	}
}

// navbarMarkup returns the rendered top bar, from its opening tag to </nav>.
func navbarMarkup(t *testing.T, html string) string {
	t.Helper()
	start := strings.Index(html, `<nav class="navbar`)
	if start < 0 {
		t.Fatal("rendered page has no navbar")
	}
	end := strings.Index(html[start:], `</nav>`)
	if end < 0 {
		t.Fatal("the navbar is never closed")
	}
	return html[start : start+end]
}

// hiddenAttr matches a bare hidden attribute, not aria-hidden.
var hiddenAttr = regexp.MustCompile(`\shidden[\s>]`)

// openingTag returns the tag that carries marker, from its "<" to its ">".
func openingTag(t *testing.T, html, marker string) string {
	t.Helper()
	at := strings.Index(html, marker)
	if at < 0 {
		t.Fatalf("markup has no %s", marker)
	}
	start := strings.LastIndex(html[:at], "<")
	end := strings.Index(html[at:], ">")
	return html[start : at+end+1]
}

// The top bar is Home, Agents and a Settings gear on every page. Vaults joins
// only on demand, Action Center is reached from Home, and the gear is the
// current destination on Settings and every page its hub links to.
func TestNavbarCollapsesToHomeAgentsAndSettingsGear(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	for _, tc := range []struct {
		template, page string
		gearActive     bool
	}{
		{"index", "index", false},
		{"agents-roster", "agents", false},
		{"action-center", "action-center", false},
		{"vault", "vault", false},
		{"settings", "settings", true},
		{"skills", "skills", true},
		{"plugins", "plugins", true},
		{"profile", "profile", true},
	} {
		data := GetDefaultData()
		data.CurrentPage = tc.page
		html, err := r.RenderTemplate(tc.template, data)
		if err != nil {
			t.Fatalf("RenderTemplate(%s) failed: %v", tc.template, err)
		}
		nav := navbarMarkup(t, html)

		links := nav[strings.Index(nav, `<div class="ori-navbar-links">`):strings.Index(nav, `<div class="ori-navbar-utilities">`)]
		for _, want := range []string{`href="/"`, `id="navAgentsLink"`, `id="vaultLauncherButton"`} {
			if strings.Count(links, want) != 1 {
				t.Errorf("%s: link group should carry %s once", tc.template, want)
			}
		}
		if got := strings.Count(links, `<a`); got != 3 {
			t.Errorf("%s: link group has %d links, want Home, Agents and the Vaults launcher", tc.template, got)
		}
		for _, gone := range []string{`href="/action-center"`, `id="systemModelIndicator"`, `id="sidebarToggle"`, `navbar-sidebar-toggle`} {
			if strings.Contains(nav, gone) {
				t.Errorf("%s: top bar still carries %s", tc.template, gone)
			}
		}

		launcher := openingTag(t, links, `id="vaultLauncherButton"`)
		divider := openingTag(t, links, `id="vaultLauncherDivider"`)
		onVaultPage := tc.page == "vault"
		if hiddenAttr.MatchString(launcher) == onVaultPage || hiddenAttr.MatchString(divider) == onVaultPage {
			t.Errorf("%s: Vaults launcher hidden=%v, want hidden everywhere but the vault page", tc.template, !onVaultPage)
		}

		if strings.Count(nav, `id="navSettingsLink"`) != 1 {
			t.Fatalf("%s: top bar should carry exactly one Settings gear", tc.template)
		}
		gear := openingTag(t, nav, `id="navSettingsLink"`)
		for _, want := range []string{`href="/settings"`, `aria-label="Settings"`, `title="Settings"`} {
			if !strings.Contains(gear, want) {
				t.Errorf("%s: Settings gear is missing %s", tc.template, want)
			}
		}
		if strings.Contains(gear, `aria-current="page"`) != tc.gearActive {
			t.Errorf("%s: Settings gear current=%v, want %v", tc.template, !tc.gearActive, tc.gearActive)
		}
		if tc.gearActive && strings.Contains(links, `aria-current`) {
			t.Errorf("%s: a link is marked current on a Settings hub page", tc.template)
		}
		help := strings.Index(nav, `id="oriGuideLauncher"`)
		if at := strings.Index(nav, `id="navSettingsLink"`); help < 0 || at < help {
			t.Errorf("%s: the Settings gear should follow Help in the utilities row", tc.template)
		}
	}
}

// Settings is the hub for the configuration pages: a Tools & integrations group
// after Integrations links each one as a full page, the Plugins item carries the
// pending-changes badge, and the vault is reachable before its first record.
func TestSettingsLinksEveryHubPage(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	data := GetDefaultData()
	data.CurrentPage = "settings"
	data.Version = "v9.9.9-test"
	html, err := r.RenderTemplate("settings", data)
	if err != nil {
		t.Fatalf("RenderTemplate(settings) failed: %v", err)
	}

	integrations := strings.Index(html, `data-category="integrations"`)
	tools := strings.Index(html, `data-category="tools"`)
	storage := strings.Index(html, `data-category="data-storage"`)
	if integrations < 0 || tools < integrations || storage < tools {
		t.Fatalf("Tools & integrations should sit between Integrations and Data & Storage: %d %d %d", integrations, tools, storage)
	}
	group := html[tools:storage]
	if !strings.Contains(group, `>Tools &amp; integrations</h3>`) {
		t.Error("the hub group is not titled Tools & integrations")
	}
	for _, page := range []struct{ href, label string }{
		{"/skills", "Skills"}, {"/plugins", "Plugins"}, {"/mcp", "MCP Servers"},
		{"/templates", "Templates"}, {"/workflows", "Workflows"}, {"/models", "Models"},
		{"/usage", "Usage &amp; Costs"}, {"/review", "Review"}, {"/profile", "Profile"},
	} {
		link := openingTag(t, group, `href="`+page.href+`"`)
		for _, want := range []string{`class="settings-nav-item"`, `data-external-link="true"`, `title="Opens the ` + page.label + ` page"`} {
			if !strings.Contains(link, want) {
				t.Errorf("%s hub link is missing %s", page.href, want)
			}
		}
		item := group[strings.Index(group, `href="`+page.href+`"`):]
		item = item[:strings.Index(item, "</a>")]
		if !strings.Contains(item, `>`+page.label+`</span>`) || !strings.Contains(item, `settings-nav-item-open`) {
			t.Errorf("%s hub link needs its label and the trailing open-page arrow", page.href)
		}
	}
	if got := strings.Count(group, `class="settings-nav-item"`); got != 9 {
		t.Errorf("Tools & integrations has %d items, want 9", got)
	}
	if strings.Contains(group, `data-section=`) {
		t.Error("a hub item points at an in-page section; hub items open full pages")
	}

	plugins := group[strings.Index(group, `href="/plugins"`):]
	if !strings.Contains(plugins[:strings.Index(plugins, "</a>")], `data-plugins-badge hidden`) {
		t.Error("the Plugins hub item lost the pending-changes badge")
	}
	if !strings.Contains(html, `src="/js/modules/plugin-workspace-list.js"`) {
		t.Error("Settings does not load plugin-workspace-list.js, so the badge never fills")
	}

	vaultDirectory := html[strings.Index(html, `<section id="vault-directory"`):]
	vaultDirectory = vaultDirectory[:strings.Index(vaultDirectory, "</section>")]
	if !strings.Contains(openingTag(t, vaultDirectory, `id="openVaultsLink"`), `href="/vaults"`) {
		t.Error("Vault Directory has no Open vaults link to /vaults")
	}

	systemInfo := html[strings.Index(html, `<section id="system-info"`):]
	if !strings.Contains(systemInfo[:strings.Index(systemInfo, "</section>")], "v9.9.9-test") {
		t.Error("System Information no longer shows the version the sidebar used to show")
	}
}

// No page renders the retired sidebar, its hamburger, its resize handle or its
// scripts; the content column is the whole width below the top bar.
func TestNoPageRendersTheSidebar(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	for name := range r.templates {
		data := GetDefaultData()
		data.CurrentPage = name
		html, err := r.RenderTemplate(name, data)
		if err != nil {
			t.Fatalf("RenderTemplate(%s) failed: %v", name, err)
		}
		for _, gone := range []string{
			`id="sidebar"`, `id="sidebarToggle"`, `id="sidebarResizeHandle"`, `id="agentsList"`,
			`data-sidebar-default`, `/js/modules/sidebar.js`, `/js/modules/resizer.js`,
		} {
			if strings.Contains(html, gone) {
				t.Errorf("%s still renders %s", name, gone)
			}
		}
		if !strings.Contains(html, `/js/modules/navbar-offset.js`) {
			t.Errorf("%s does not load navbar-offset.js, so --navbar-offset never follows the bar", name)
		}
	}
}

func TestRenderAgentsCodexDetailPage(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	html, err := r.RenderTemplate("agents-codex-detail", TemplateData{Title: "Codex - Ori Agent"})
	if err != nil {
		t.Fatalf("RenderTemplate(agents-codex-detail) failed: %v", err)
	}

	for _, want := range []string{
		`id="codexDetailTitle"`,
		`id="codexSyncContent"`,
		`/js/modules/codex-sync.js`,
		`/js/agents-codex-detail.js`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered agents-codex-detail page missing %q", want)
		}
	}
}

// TestRenderHomeCockpitShell confirms the Home page renders the Map-first
// cockpit shell: one full-width workspace area holding Map and Tree as peer
// views, one stable Bootstrap context modal outside the cockpit grid, and the
// header-anchored Updates/Quests flyouts. Issue #366 retires the docked context
// rail while preserving its context body hooks inside the modal.
// PRD FR14-FR21, FR74; Issues #334 and #366.
func TestRenderHomeCockpitShell(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	data := TemplateData{
		Title:       "Ori Agent",
		CurrentPage: "index",
		Extra: map[string]any{
			"HomeCommandBridge": true,
			"WorkspaceCount":    3,
			"IsFirstRun":        false,
		},
	}
	html, err := r.RenderTemplate("index", data)
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}

	for _, want := range []string{
		// Cockpit shell.
		`id="homeCockpit"`,
		`id="cockpitWorkspaceArea"`,
		`data-cockpit-area-title`,
		`id="cockpitMap"`,
		`id="cockpitTree"`,
		`id="cockpitWorkspaceStatus"`,
		`id="cockpitContextModal"`,
		`class="modal-dialog modal-dialog-centered modal-dialog-scrollable"`,
		`id="cockpitContextModalLabel"`,
		`id="cockpitRailContext"`,
		`id="cockpitRailLive"`,
		// The Desk rail is the one view switcher: Files and Map (FR17, FR24;
		// merge-tree-into-files FR1-FR3).
		`data-desk-destination="tree"`,
		`data-desk-destination="map"`,
		// Map-only signal filters and the rail footer (FR31, FR88, FR101).
		`id="cockpitSignalFilters"`,
		`id="cockpitSummaryBtn"`,
		`id="cockpitCaptureBtn"`,
		`id="cockpitCaptureModal"`,
		// Updates: header-anchored flyout, never a rail column (Issue #334 FR1-FR25).
		`id="cockpitRailToggle"`,
		`aria-controls="cockpitUpdatesFlyout"`,
		`cockpit-flyout-toggle__label">Updates<`,
		`id="cockpitUpdatesFlyout"`,
		`id="cockpitUpdatesSummaryBtn"`,
		`aria-controls="cockpitContextModal">View summary</button>`,
		`aria-controls="cockpitContextModal" hidden>Summary</button>`,
		`id="cockpitUpdatesFlyoutBody"`,
		`id="homePluginUpdates"`,
		`id="homePluginUpdatesTitle"`,
		`id="homePluginUpdatesBody"`,
		`href="/plugins"`,
		// Quests: Progression's always-available compact entry point, adjacent
		// to Updates (Issue #334 FR26-FR40).
		`id="cockpitQuestsToggle"`,
		`aria-controls="cockpitQuestsFlyout"`,
		`cockpit-flyout-toggle__label">Quests<`,
		`data-role="quests-summary"`,
		`id="cockpitQuestsFlyout"`,
		// Ask Ori's work activity reaches Home through the one universal panel
		// rather than a Home-only rail state (Issue #350 FR39/FR68). The element
		// ids and the panel surface contract are unchanged, so all existing
		// routing, planning, and confirmation behaviour still applies.
		`data-home-assistant-surface="panel"`,
		`id="homeAssistantThinkingModal"`,
		`id="homeAssistantRoutingSummary"`,
		`id="homeAssistantConversation"`,
		`id="homeAssistantCard"`,
		// The one composer, from the universal panel.
		`id="oriGuideInput"`,
		// Create by name and explicit Workspace setup have distinct owners.
		`id="cockpitNewWorkspaceBtn"`,
		`data-bs-target="#nameWorkspaceModal"`,
		`id="nameWorkspaceModal"`,
		`id="cockpitCreateWorkspaceBtn"`,
		`data-bs-target="#addFolderModal"`,
		// The Personal Assistant drawer shows Today at the top of its one view.
		// The Daily Brief is read in My HQ; the drawer keeps a row that links
		// to it. Calendar and activity remain in Updates.
		`id="personalAssistantToday"`,
		`id="personalAssistantBriefRow"`,
		`id="homeCalendarOpsPortal"`,
		`id="homeRecentActivity"`,
		`id="questLog"`,
		// The Email Ops setup quest's quiet resume card mounts beside the quest
		// log and loads its own module (#455 FR 44-48).
		`id="emailSetupQuestCard"`,
		`/js/modules/email-setup-quest-card.js`,
		// Optional Personal HQ mounts survive the migration (FR115).
		`id="hqUpgradeMount"`,
		`id="hqEmailMount"`,
		`id="hqMailReviewMount"`,
		`id="hqFollowUpMount"`,
		`id="hqJournalMount"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("rendered Home page missing %q", want)
		}
	}

	// The retired Operations Board and its duplicate workspace overview must
	// not render below or beside the cockpit (FR22).
	//
	// Also listed: two controls retired for duplicating a surface the page
	// already had. cockpitRailViewBtn was a second Map/Tree toggle beside the
	// primary one in the workspace-area header; homeUpcomingTasks was a second
	// rendering of the scheduled-run data "Scheduled today" already shows, from
	// a second fetch of the same endpoint.
	for _, gone := range []string{
		`id="cockpitMoreWorkspaceBtn"`,
		`id="cockpitAssistedBuild"`,
		`id="homeDashboardSections"`,
		`id="homeRecentWorkspaces"`,
		`home-operations-board`,
		`class="home-command-layout"`,
		`aria-label="Operations board"`,
		`id="cockpitRailViewBtn"`,
		// Home's own command strip, retired by Issue #350: a second composer
		// beside the global Ask Ori launcher. Its input, send button, kicker,
		// and suggested chips all moved into the one universal panel.
		`id="homeAssistantInput"`,
		`id="homeAssistantForm"`,
		`id="homeAssistantSendBtn"`,
		`home-command-strip`,
		`home-command-kicker`,
		`id="homeUpcomingTasks"`,
		// Issue #334: the rail's own "Today" panel is retired. Issue #366 also
		// retires the docked shell and its layout-coupled open attribute.
		`id="cockpitRailToday"`,
		`id="cockpitRail"`,
		`data-rail-open=`,
		`cockpit-flyout-toggle__label">Today<`,
		// home-workspace-map-ui-refresh: Quick Capture is a dialog now, not a
		// row in the workspace area that pushed the map down.
		`id="cockpitCapturePanel"`,
		// The Daily Brief and its settings dialog live in My HQ's Daily Brief
		// station; Home has nothing left that opens the dialog.
		`id="homeDailyBrief"`,
		`id="homeDailyBriefSettingsModal"`,
	} {
		if strings.Contains(html, gone) {
			t.Errorf("rendered Home page still contains retired element %q", gone)
		}
	}

	for _, id := range []string{"cockpitContextModal", "cockpitContextModalLabel", "cockpitRailContext", "cockpitRailLive"} {
		if count := strings.Count(html, `id="`+id+`"`); count != 1 {
			t.Errorf("Home page renders %d copies of stable context id %q; want 1", count, id)
		}
	}
	modalAt := strings.Index(html, `id="cockpitContextModal"`)
	mapAt := strings.Index(html, `id="cockpitMap"`)
	if modalAt < mapAt {
		t.Errorf("context modal must be mounted after the cockpit Map (modalAt=%d mapAt=%d)", modalAt, mapAt)
	}

	// FR96: Ask Ori activity must NOT be a blocking modal over the cockpit.
	// The panel keeps the historical element id (dashboard.js addresses it by
	// that id), so the assertion is about the modal chrome, not the id.
	askAt := strings.Index(html, `id="homeAssistantThinkingModal"`)
	if askAt < 0 {
		t.Fatalf("Home page no longer renders the Ask Ori activity surface")
	}
	// Look at the element's own tag, not the whole page.
	tagStart := strings.LastIndex(html[:askAt], "<")
	tagEnd := strings.Index(html[askAt:], ">") + askAt
	askTag := html[tagStart:tagEnd]
	for _, forbidden := range []string{`class="modal`, `modal fade`, `data-bs-backdrop`} {
		if strings.Contains(askTag, forbidden) {
			t.Errorf("Ask Ori activity is still a blocking modal: tag contains %q\ntag: %s", forbidden, askTag)
		}
	}
	if !strings.Contains(askTag, `data-home-assistant-surface="panel"`) {
		t.Errorf("Ask Ori activity must declare the embedded panel surface; tag: %s", askTag)
	}
	if strings.Contains(html, `home-thinking-modal-content`) {
		t.Error("Home page still renders the thinking-modal dialog chrome")
	}
}

// TestHomeCockpitLoadsMapBeforeCoordinator pins the standing script-order
// requirement: workspace-map.js defines window.OriWorkspaceMap, and the cockpit
// coordinator calls OriWorkspaceMap.mount(...), so the map must load first
// (PRD FR123). Classic deferred scripts run before non-async module scripts,
// so source order here is the whole contract.
func TestHomeCockpitLoadsMapBeforeCoordinator(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	data := TemplateData{
		Title: "Ori Agent",
		Extra: map[string]any{"HomeCommandBridge": true, "WorkspaceCount": 0, "IsFirstRun": true},
	}
	html, err := r.RenderTemplate("index", data)
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}

	const (
		buildingArtJS  = `/js/modules/workspace-building-art.js`
		blueprintUIJS  = `/js/modules/project-templates-manage.js`
		mapJS          = `/js/modules/workspace-map.js`
		updateHelperJS = `/js/modules/plugin-update-notifications.js`
		cockpitJS      = `/js/modules/home-workspace-cockpit.js`
		homeUpdatesJS  = `/js/modules/home-plugin-updates.js`
	)
	buildingArtAt := strings.Index(html, buildingArtJS)
	blueprintUIAt := strings.Index(html, blueprintUIJS)
	mapAt := strings.Index(html, mapJS)
	helperAt := strings.Index(html, updateHelperJS)
	cockpitAt := strings.Index(html, cockpitJS)
	homeUpdatesAt := strings.Index(html, homeUpdatesJS)
	if buildingArtAt < 0 {
		t.Fatalf("Home page does not load %s", buildingArtJS)
	}
	if blueprintUIAt < 0 {
		t.Fatalf("Home page does not load %s", blueprintUIJS)
	}
	if mapAt < 0 {
		t.Fatalf("Home page does not load %s", mapJS)
	}
	if cockpitAt < 0 {
		t.Fatalf("Home page does not load %s", cockpitJS)
	}
	if helperAt < 0 {
		t.Fatalf("Home page does not load %s", updateHelperJS)
	}
	if homeUpdatesAt < 0 {
		t.Fatalf("Home page does not load %s", homeUpdatesJS)
	}
	if buildingArtAt > blueprintUIAt {
		t.Errorf("Home loads %s after %s; catalog artwork must be defined first", buildingArtJS, blueprintUIJS)
	}
	if buildingArtAt > mapAt {
		t.Errorf("Home loads %s after %s; map artwork must be defined first", buildingArtJS, mapJS)
	}
	if mapAt > cockpitAt {
		t.Errorf("Home loads %s after %s; the map must be defined first", mapJS, cockpitJS)
	}
	if helperAt > homeUpdatesAt {
		t.Errorf("Home loads %s after %s; the shared helper must be defined first", updateHelperJS, homeUpdatesJS)
	}
	if cockpitAt > homeUpdatesAt {
		t.Errorf("Home loads %s after %s; badge listeners must be wired first", cockpitJS, homeUpdatesJS)
	}

	// The map script must be a classic deferred script, not a module: module
	// scripts execute after ALL deferred classics, which would invert the
	// ordering this test just proved.
	if !strings.Contains(html, `<script defer src="`+buildingArtJS+`">`) {
		t.Errorf("%s must load as a classic deferred script to keep the ordering guarantee", buildingArtJS)
	}
	if !strings.Contains(html, `<script defer src="`+mapJS+`">`) {
		t.Errorf("%s must load as a classic deferred script to keep the ordering guarantee", mapJS)
	}
}

// TestEmailSetupQuestCardMountIsQuietAndSeparate pins the Email Ops resume
// card as a passive mount: server-rendered hidden, below Build My HQ's first
// mission, with no coachmark, autofocus, or modal trigger, and a Resume link
// that uses the setup-quest parameters rather than the Build-HQ `?quest=`
// value (#455 FR 44-48).
func TestEmailSetupQuestCardMountIsQuietAndSeparate(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}
	html, err := r.RenderTemplate("index", TemplateData{
		Title: "Ori Agent",
		Extra: map[string]any{"HomeCommandBridge": true, "WorkspaceCount": 0, "IsFirstRun": true},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}

	start := strings.Index(html, `<section id="emailSetupQuestCard"`)
	if start < 0 {
		t.Fatal("Home page does not mount the Email Ops setup quest card")
	}
	end := strings.Index(html[start:], `</section>`)
	if end < 0 {
		t.Fatal("Email Ops setup quest card section is not closed")
	}
	card := html[start : start+end]
	openTag := card[:strings.Index(card, ">")+1]

	if !strings.Contains(openTag, " hidden") {
		t.Errorf("card must render hidden until its status read says otherwise: %s", openTag)
	}
	for _, forbidden := range []string{"data-coachmark", "autofocus", "data-bs-toggle", "data-bs-target"} {
		if strings.Contains(card, forbidden) {
			t.Errorf("card must not claim focus or open anything by itself; found %q", forbidden)
		}
	}
	if !strings.Contains(card, `href="/?setup=quest&amp;source=host&amp;quest=email_ops_setup"`) {
		t.Error("Resume must link to the host setup quest URL")
	}
	if strings.Contains(card, "build-hq") || strings.Contains(card, "focus=personal-hq") {
		t.Error("card must not reuse the Build-HQ walkthrough's parameters")
	}

	firstMission := strings.Index(html, `id="questFirstMissionTitle"`)
	if firstMission < 0 || firstMission > start {
		t.Errorf("card must mount below the first mission (first mission at %d, card at %d)", firstMission, start)
	}
	if strings.Count(html, `id="emailSetupQuestCard"`) != 1 {
		t.Error("card must mount exactly once")
	}
}

// TestHomeCockpitStylesheetLoadsOnHomeOnly confirms the cockpit stylesheet is
// scoped to Home rather than shipped to every page.
func TestHomeCockpitStylesheetLoadsOnHomeOnly(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	const sheet = `/css/home-workspace-cockpit.css`

	home, err := r.RenderTemplate("index", TemplateData{
		Title: "Ori Agent",
		Extra: map[string]any{"HomeCommandBridge": true, "WorkspaceCount": 1},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}
	if !strings.Contains(home, sheet) {
		t.Errorf("Home page does not load %s", sheet)
	}

	other, err := r.RenderTemplate("agents-roster", TemplateData{Title: "Agents - Ori Agent"})
	if err != nil {
		t.Fatalf("RenderTemplate(agents-roster) failed: %v", err)
	}
	if strings.Contains(other, sheet) {
		t.Errorf("non-Home page should not load %s", sheet)
	}
}

// TestWorkspaceDetailFileJanitorContract pins the split between the compact
// card and the console (FR-100, FR-114, FR-115).
//
// Workspace Details carries ONE mount, which JavaScript fills with a summary.
// The review table, the settings form, and history belong to the console and
// exist nowhere else on the page. A second copy in the template would be a
// surface acting on the user's files while sitting stale and unseen behind the
// modal — which is precisely what a template can reintroduce silently, because
// no JavaScript test would notice markup it never rendered.
func TestWorkspaceDetailFileJanitorContract(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	html, err := r.RenderTemplate("workspace-detail", TemplateData{
		Title: "Workspace - Ori Agent",
		Extra: map[string]any{"WorkspaceID": "ws-1"},
	})
	if err != nil {
		t.Fatalf("RenderTemplate(workspace-detail) failed: %v", err)
	}

	if got := strings.Count(html, `id="fileJanitorMount"`); got != 1 {
		t.Errorf("File Janitor mount count = %d, want exactly 1", got)
	}

	// The console builds itself on <body> at open time, so the template must
	// not pre-place a host that could be styled, focused, or found while empty.
	if strings.Contains(html, `id="fileJanitorConsole"`) {
		t.Error("the console host must be created by the controller, not the template")
	}

	// Nothing in the template may pre-render the surfaces the console owns.
	for _, forbidden := range []string{
		`id="fileJanitorBatch"`,
		`id="fileJanitorSettingsHost"`,
		`id="fileJanitorHistoryHost"`,
		`id="fileJanitorConfirmHost"`,
	} {
		if strings.Contains(html, forbidden) {
			t.Errorf("workspace-detail must not contain %s; it belongs to the console", forbidden)
		}
	}

	// The controller and the one overlay coordinator are both loaded. Without
	// the coordinator the console would open with no single-modal rule and no
	// inert background.
	for _, want := range []string{
		`/js/modules/file-janitor-console.js`,
		`/js/modules/file-janitor-picture.js`,
		`/js/modules/file-janitor-receipt.js`,
		`/js/modules/file-janitor-connections.js`,
		`/js/modules/workspace-overlay-coordinator.js`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("workspace-detail must load %s", want)
		}
	}

	// The retired module name must not linger in a second script tag.
	if strings.Contains(html, "downloads-janitor.js") {
		t.Error("downloads-janitor.js was renamed; a stale script tag would 404")
	}
}

// TestRenderHomeCarriesPersonalHQBuildModal guards issue #322.
//
// personal-hq-onboarding.js binds the Build My HQ flow by element id, and its
// modal lookup returns null when the markup is absent — which produced a button
// that did nothing at all: no console error, no request. The markup originally
// lived in workspace-hub.tmpl, reachable only from pages/workspaces.tmpl, and
// went dark the moment `/workspaces` started redirecting to Home.
//
// Home loads the script, so Home must carry the modal. Every id asserted here
// is one the script actually reads; dropping any of them silently breaks a
// field rather than the whole dialog.
func TestRenderHomeCarriesPersonalHQBuildModal(t *testing.T) {
	r := NewTemplateRenderer()
	if err := r.LoadTemplates(); err != nil {
		t.Fatalf("LoadTemplates failed: %v", err)
	}

	html, err := r.RenderTemplate("index", GetDefaultData())
	if err != nil {
		t.Fatalf("RenderTemplate(index) failed: %v", err)
	}

	for _, want := range []string{
		`id="hqBuildModal"`,
		`id="hqBuildName"`,
		`id="hqBuildTimezone"`,
		`id="hqBuildWorkspaceRoot"`,
		`id="hqBuildWorkspaceRootBrowseBtn"`,
		`id="hqBuildWorkspaceRootStatus"`,
		`id="hqBuildAdvancedToggle"`,
		`id="hqBuildAdvanced"`,
		`id="hqBuildTime"`,
		`id="hqBuildScope"`,
		`id="hqBuildIncludeFuture"`,
		`id="hqBuildNotify"`,
		`id="hqBuildError"`,
		`id="hqBuildSubmitBtn"`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("Home is missing %s — the Build My HQ flow binds to it (#322)", want)
		}
	}

	// The script that binds all of the above must actually load here, otherwise
	// the modal is inert markup and this test proves nothing.
	if !strings.Contains(html, "/js/modules/personal-hq-onboarding.js") {
		t.Error("Home must load personal-hq-onboarding.js to wire the modal above")
	}

	// Exactly one definition: a second copy would give getElementById an
	// ambiguous target and let the two dialogs drift apart.
	if n := strings.Count(html, `id="hqBuildModal"`); n != 1 {
		t.Errorf(`Home renders id="hqBuildModal" %d times, want exactly 1`, n)
	}
}

package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type libraryOfferResolverFunc func(context.Context, string, string, string) (string, string, error)

func (fn libraryOfferResolverFunc) PortfolioRoot(ctx context.Context, userID, offerID, homeID string) (string, string, error) {
	return fn(ctx, userID, offerID, homeID)
}

type libraryTestPicker struct{ path string }

func (p libraryTestPicker) Available() bool { return true }
func (p libraryTestPicker) Choose(context.Context, string) (string, bool, error) {
	return p.path, true, nil
}

// libraryCancelPicker is a chooser the user dismisses.
type libraryCancelPicker struct{}

func (libraryCancelPicker) Available() bool { return true }
func (libraryCancelPicker) Choose(context.Context, string) (string, bool, error) {
	return "", false, nil
}

// libraryNoPicker is a host that cannot open a native chooser at all.
type libraryNoPicker struct{}

func (libraryNoPicker) Available() bool { return false }
func (libraryNoPicker) Choose(context.Context, string) (string, bool, error) {
	return "", false, errors.New("no dialog on this host")
}

func libraryAction(t *testing.T, handler func(http.ResponseWriter, *http.Request), homeID, rootID, body string) (int, map[string]any) {
	t.Helper()
	request := assistantProgramRequest(http.MethodPost, "/library/action", homeID, body)
	request.SetPathValue("rootID", rootID)
	response := httptest.NewRecorder()
	handler(response, request)
	result := map[string]any{}
	if response.Code == http.StatusOK {
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatalf("decode %s: %v", response.Body.String(), err)
		}
	}
	return response.Code, result
}

func TestAssistantLibraryActions_ExactInstalledProviderAndReviewedConsent(t *testing.T) {
	handler, store, station, project := assistantPortfolioHTTPFixture(t)
	handler.currentUserID = func(context.Context) (string, error) { return station.OwnerUserID, nil }
	state := station.GetAssistantProgramState()
	home := projecttemplates.AssistantProgramHome{
		SchemaVersion: 1, Version: 1, ID: state.Key.ProgramID,
		StationName: "Portfolio Home", DefaultPrimaryName: "Guide", HireTitle: "Staff guide",
		Roles: []projecttemplates.AssistantProgramHomeRole{{ID: "guide", Label: "Guide", Required: true,
			Primary: true, SystemPrompt: "Coordinate reviewed Home work.", Skills: []string{"music-project-management"}}},
		Stages: []workspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
		Reflection: workspace.AssistantReflectionConfig{MinimumProjects: 3, CadenceHours: 168,
			MaxProjects: 8, MaxEventsPerProject: 8, MaxCandidates: 8, MaxEvidence: 8, Rubric: "Use approved evidence."},
		AllowedProjectAttachments: []projecttemplates.AssistantProgramAllowedProjectAttachment{{
			ProviderPluginID: "reaper-plugin", BlueprintID: "reaper-song", ProjectTeamID: "reaper-song-team",
			ProjectTeamSchemaVersion: 1, MinProjectTeamVersion: 1, MaxProjectTeamVersion: 1,
		}},
	}
	if err := projecttemplates.NormalizeAssistantProgramHome(&home); err != nil {
		t.Fatal(err)
	}
	owner := workspace.AssistantProgramHomeOwner{
		PluginID: state.Key.PluginID, PluginVersion: "0.1.0", ProgramID: state.Key.ProgramID,
		HomeSchemaVersion: 1, HomeVersion: 1, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(home),
		PluginGeneration: 4, ComponentFingerprint: strings.Repeat("a", 64),
	}
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeProvider = &owner
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	installed := plugin.InstalledPlugin{
		Name: owner.PluginID, Version: owner.PluginVersion, Enabled: true, Generation: owner.PluginGeneration,
		Skills: []string{"music-project-management"}, ComponentFingerprint: owner.ComponentFingerprint, InstalledAt: station.CreatedAt.Add(-time.Minute),
		WorkspaceSurfaces: &plugin.SurfaceContribution{
			SchemaVersion: 1, Name: owner.PluginID, Version: owner.PluginVersion,
			Protocol:              plugin.ProtocolRange{Min: 1, Max: 1},
			RequiresHostFeatures:  []string{plugin.HostFeatureIndependentProgramHomesV1},
			AssistantProgramHomes: []projecttemplates.AssistantProgramHome{home},
		},
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed}})
	t.Run("converted workspace can use a newly installed plugin but not a later reinstall", func(t *testing.T) {
		converted := workspace.AssistantProgramState{HomeProvider: &owner, ConversionReceipt: strings.Repeat("c", 64), ConvertedAt: station.CreatedAt.Add(time.Hour)}
		candidate := installed
		candidate.InstalledAt = station.CreatedAt.Add(time.Minute)
		if !libraryInstallationMatches(station, &converted, &owner, []plugin.InstalledPlugin{candidate}) {
			t.Fatal("installation reviewed before conversion rejected")
		}
		candidate.InstalledAt = converted.ConvertedAt.Add(time.Second)
		if libraryInstallationMatches(station, &converted, &owner, []plugin.InstalledPlugin{candidate}) {
			t.Fatal("reinstall inherited converted Home's library access")
		}
	})
	// A real pre-library reviewed Home handoff leaves a receipt; it does not
	// grant the initialized library access to the private child Ticket.
	linkedProject, err := store.Get(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	handoffInput := workspace.AssistantPortfolioHandoffInput{Title: "Private child Ticket title", State: workspace.TicketStateBacklog}
	handoffService := workspace.NewAssistantPortfolioService(store)
	handoffReview, err := handoffService.ReviewHandoff(station.ID, linkedProject.GetAssistantProjectLink().ID, handoffInput)
	if err != nil {
		t.Fatal(err)
	}
	handoffReceipt, err := handoffService.CommitHandoff(station.ID, handoffReview.Token, "before-library", handoffInput)
	if err != nil {
		t.Fatal(err)
	}
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID,
		ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	if !handler.assistantLibraryProviderEvidence(scope, station) {
		fresh, _ := store.Get(station.ID)
		if !handler.assistantLibraryProviderEvidence(scope, fresh) {
			t.Fatal("exact installed package and Home fingerprint did not match")
		}
	}
	rootPath := filepath.Join(t.TempDir(), "Songs")
	if err := os.MkdirAll(filepath.Join(rootPath, "Track"), 0o750); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(rootPath, "Track", "Track.rpp")
	deeper := filepath.Join(rootPath, "Track", "Extra")
	if err := os.Mkdir(deeper, 0o750); err != nil {
		t.Fatal(err)
	}
	deepMarker := filepath.Join(deeper, "Extra.rpp")
	if err := os.WriteFile(deepMarker, []byte("test-only deep marker"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(marker, []byte("test-only marker"), 0o600); err != nil {
		t.Fatal(err)
	}
	rootPath, _ = filepath.EvalSymlinks(rootPath)
	handler.ConfigureAssistantLibraryRoots(libraryTestPicker{rootPath}, pathselection.NewStore(),
		filejanitor.RootGuards{DataDir: t.TempDir()})
	if handler.assistantLibraryRoots == nil {
		t.Fatal("host failed to wire native picker")
	}
	handler.SetAssistantLibraryPortfolioResolver(libraryOfferResolverFunc(func(_ context.Context, user, offer, homeID string) (string, string, error) {
		if user != station.OwnerUserID || homeID != station.ID || offer != "saved-offer" {
			return "", "", projectlibrary.ErrUnavailable
		}
		info, err := os.Lstat(rootPath)
		if err != nil {
			return "", "", err
		}
		identity, err := projectlibrary.DirectoryIdentity(info)
		return rootPath, identity, err
	}))
	t.Run("a Base set up any other way shows no Map set-up card", func(t *testing.T) {
		req := assistantProgramRequest(http.MethodGet, "/library/base-setup", station.ID, "")
		res := httptest.NewRecorder()
		handler.GetAssistantLibraryBaseSetup(res, req)
		var body map[string]any
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &body) != nil || body["open"] != false || len(body) != 1 {
			t.Fatalf("base-setup without a record = %d %s", res.Code, res.Body.String())
		}
		if _, err := projectlibrary.NewStore(store).Read(scope); !errors.Is(err, projectlibrary.ErrNotInitialized) {
			t.Fatal("reading the set-up initialized the shelf")
		}
	})
	if status, _ := libraryAction(t, handler.ReviewAssistantLibraryInitialize, project.ID, "", `{}`); status != http.StatusNotFound {
		t.Fatalf("linked project URL initialized owner catalog: %d", status)
	}
	if status, _ := libraryAction(t, handler.ReviewAssistantLibraryInitialize, station.ID, "", `{}`); status != http.StatusOK {
		t.Fatalf("initialize review = %d", status)
	}
	_, initReview := libraryAction(t, handler.ReviewAssistantLibraryInitialize, station.ID, "", `{}`)
	initToken, _ := initReview["token"].(string)
	if initToken == "" {
		t.Fatalf("missing reviewed initialization token: %+v", initReview)
	}
	if status, _ := libraryAction(t, handler.CommitAssistantLibraryInitialize, station.ID, "",
		`{"review_token":"`+initToken+`","idempotency_key":"init-http","confirm":true}`); status != http.StatusOK {
		t.Fatalf("reviewed initialize = %d", status)
	}
	// Dismissing the chooser and a host with no chooser are different answers,
	// and neither is a lost selection. Swap the picker in and back out; the rest
	// of the flow keeps the original one.
	pickRaw := func() (int, map[string]any) {
		response := httptest.NewRecorder()
		handler.PickAssistantLibraryRoot(response, assistantProgramRequest(http.MethodPost, "/library/roots/pick", station.ID, `{}`))
		body := map[string]any{}
		_ = json.Unmarshal(response.Body.Bytes(), &body)
		return response.Code, body
	}
	handler.ConfigureAssistantLibraryRoots(libraryCancelPicker{}, pathselection.NewStore(), filejanitor.RootGuards{DataDir: t.TempDir()})
	if status, body := pickRaw(); status != http.StatusOK || body["cancelled"] != true || body["selection_token"] != nil {
		t.Fatalf("dismissing the chooser was not a plain cancellation: %d %+v", status, body)
	}
	handler.ConfigureAssistantLibraryRoots(libraryNoPicker{}, pathselection.NewStore(), filejanitor.RootGuards{DataDir: t.TempDir()})
	if status, body := pickRaw(); status != http.StatusConflict || body["reason"] != "picker_unavailable" ||
		!strings.Contains(strings.ToLower(body["error"].(string)), "picker") {
		t.Fatalf("a host with no chooser did not say so: %d %+v", status, body)
	}
	handler.ConfigureAssistantLibraryRoots(libraryTestPicker{rootPath}, pathselection.NewStore(),
		filejanitor.RootGuards{DataDir: t.TempDir()})
	if status, _ := libraryAction(t, handler.PickAssistantLibraryOfferRoot, station.ID, "", `{"offer_id":"foreign-offer"}`); status != http.StatusConflict {
		t.Fatalf("foreign offer provided root authority: %d", status)
	}
	pickedStatus, picked := libraryAction(t, handler.PickAssistantLibraryOfferRoot, station.ID, "", `{"offer_id":"saved-offer"}`)
	pickToken, _ := picked["selection_token"].(string)
	if pickedStatus != http.StatusOK || pickToken == "" {
		t.Fatalf("native picker: %d %+v", pickedStatus, picked)
	}
	doc, err := projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	readHandoffs := func(homeID, catalogID, query string) (int, string) {
		request := assistantProgramRequest(http.MethodGet, "/library/projects/"+catalogID+"/handoff-receipts"+query, homeID, "")
		request.SetPathValue("entryID", catalogID)
		response := httptest.NewRecorder()
		handler.ListAssistantStudioHandoffReceipts(response, request)
		return response.Code, response.Body.String()
	}
	linkedEntry := ""
	for _, entry := range doc.Entries {
		if entry.Link != nil && entry.Link.WorkspaceID == project.ID {
			linkedEntry = entry.ID
		}
	}
	if linkedEntry == "" {
		t.Fatal("reviewed library initialization lost exact project link")
	}
	if code, body := readHandoffs(station.ID, linkedEntry, ""); code != http.StatusOK ||
		!strings.Contains(body, handoffReceipt.TicketID) || strings.Contains(body, handoffInput.Title) ||
		strings.Contains(body, rootPath) {
		t.Fatalf("owner receipt list leaked private child Ticket or root: %d %s", code, body)
	}
	for _, denied := range []struct {
		homeID, entryID, query string
		code                   int
	}{
		{project.ID, linkedEntry, "", http.StatusNotFound},
		{station.ID, project.ID, "", http.StatusNotFound},
		{station.ID, linkedEntry, "?ticket_id=" + handoffReceipt.TicketID, http.StatusBadRequest},
	} {
		if code, body := readHandoffs(denied.homeID, denied.entryID, denied.query); code != denied.code {
			t.Fatalf("foreign or path-bearing receipt read: %d %s", code, body)
		}
	}
	if status, _ := libraryAction(t, handler.ReviewAssistantLibraryRoot, station.ID, "",
		`{"selection_token":"`+pickToken+`","if_revision":`+strconv.FormatInt(doc.Revision, 10)+`,"path":"/tmp/foreign"}`); status != http.StatusBadRequest {
		t.Fatalf("typed path accepted by root review: %d", status)
	}
	status, rootReview := libraryAction(t, handler.ReviewAssistantLibraryRoot, station.ID, "",
		`{"selection_token":"`+pickToken+`","if_revision":`+strconv.FormatInt(doc.Revision, 10)+`}`)
	if status != http.StatusOK || rootReview["root_path"] != rootPath {
		t.Fatalf("root review did not disclose exact source: %d %+v", status, rootReview)
	}
	rootToken, _ := rootReview["token"].(string)
	if status, _ := libraryAction(t, handler.CommitAssistantLibraryRoot, station.ID, "",
		`{"review_token":"`+rootToken+`","idempotency_key":"root-http","confirm":false}`); status != http.StatusBadRequest {
		t.Fatalf("unconfirmed root granted: %d", status)
	}
	changed := installed
	changed.ComponentFingerprint = strings.Repeat("b", 64)
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{changed}})
	if status, _ := libraryAction(t, handler.CommitAssistantLibraryRoot, station.ID, "",
		`{"review_token":"`+rootToken+`","idempotency_key":"root-http","confirm":true}`); status != http.StatusConflict {
		t.Fatalf("changed fingerprint granted root: %d", status)
	}
	reinstalled := installed
	reinstalled.InstalledAt = station.CreatedAt.Add(time.Minute) // same fingerprint/generation, new install epoch
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{reinstalled}})
	if status, _ := libraryAction(t, handler.CommitAssistantLibraryRoot, station.ID, "",
		`{"review_token":"`+rootToken+`","idempotency_key":"root-http","confirm":true}`); status != http.StatusConflict {
		t.Fatalf("same-content reinstall inherited an old root review: %d", status)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed}})
	status, rootResult := libraryAction(t, handler.CommitAssistantLibraryRoot, station.ID, "",
		`{"review_token":"`+rootToken+`","idempotency_key":"root-http","confirm":true}`)
	rootID, _ := rootResult["root_id"].(string)
	if status != http.StatusOK || rootID == "" {
		t.Fatalf("reviewed root commit: %d %+v", status, rootResult)
	}
	// Before the grant the offer named no approved root; afterwards the same
	// offer reports the root that already covers it, so the guided flow can go
	// straight to that root's scan review instead of a refused duplicate grant.
	if _, present := picked["existing_root_id"]; present {
		t.Fatalf("an unapproved folder claimed an existing root: %+v", picked)
	}
	againStatus, again := libraryAction(t, handler.PickAssistantLibraryOfferRoot, station.ID, "", `{"offer_id":"saved-offer"}`)
	if againStatus != http.StatusOK || again["existing_root_id"] != rootID || again["selection_token"] == "" {
		t.Fatalf("approved folder not recognised on a second pick: %d %+v", againStatus, again)
	}
	if encoded, _ := json.Marshal(again); strings.Contains(string(encoded), rootPath) {
		t.Fatalf("pick-offer leaked the folder path: %s", encoded)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if status, _ := libraryAction(t, handler.ReviewAssistantLibraryScan, station.ID, "foreign-root",
		`{"if_revision":`+strconv.FormatInt(doc.Revision, 10)+`}`); status != http.StatusNotFound {
		t.Fatalf("foreign root ID was not hidden: %d", status)
	}
	status, scanReview := libraryAction(t, handler.ReviewAssistantLibraryScan, station.ID, rootID,
		`{"if_revision":`+strconv.FormatInt(doc.Revision, 10)+`}`)
	scanToken, _ := scanReview["token"].(string)
	if status != http.StatusOK || scanToken == "" || scanReview["includes_scan"] != true {
		t.Fatalf("scan review: %d %+v", status, scanReview)
	}
	status, scan := libraryAction(t, handler.CommitAssistantLibraryScan, station.ID, rootID,
		`{"review_token":"`+scanToken+`","idempotency_key":"scan-http","confirm":true}`)
	if status != http.StatusOK || scan["status"] != "complete" || scan["entries_seen"].(float64) < 1 {
		t.Fatalf("scoped metadata scan: %d %+v", status, scan)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil || len(doc.Entries) < 1 {
		t.Fatalf("scan not persisted: %+v %v", doc, err)
	}
	entryID := doc.Entries[0].ID
	activationEntryID := ""
	for _, entry := range doc.Entries {
		for _, observation := range entry.Observations {
			if observation.RelativeFolder == "Track" {
				activationEntryID = entry.ID
			}
		}
	}
	if activationEntryID == "" {
		t.Fatal("scanned Track was not cataloged")
	}
	folderStore, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	handler.SetWorkspaceStore(folderStore) // production supplies the canonical disk-folder resolver
	readActivation := func(homeID, id, query string) (int, string) {
		request := assistantProgramRequest(http.MethodGet, "/library/projects/"+id+"/activation"+query, homeID, "")
		request.SetPathValue("entryID", id)
		response := httptest.NewRecorder()
		handler.GetAssistantLibraryActivation(response, request)
		return response.Code, response.Body.String()
	}
	if code, _ := readActivation(project.ID, activationEntryID, ""); code != http.StatusNotFound {
		t.Fatalf("child project URL inspected Home eligibility: %d", code)
	}
	if code, _ := readActivation(station.ID, "absent", ""); code != http.StatusNotFound {
		t.Fatalf("foreign catalog entry inspected setup: %d", code)
	}
	if code, _ := readActivation(station.ID, activationEntryID, "?path=/tmp/foreign"); code != http.StatusNotFound {
		t.Fatalf("query path reached setup inspector: %d", code)
	}
	if code, body := readActivation(station.ID, activationEntryID, ""); code != http.StatusOK ||
		!strings.Contains(body, `"state":"project_provider_unavailable"`) || strings.Contains(body, rootPath) {
		t.Fatalf("inert missing-REAPER status: %d %s", code, body)
	}
	if current, readErr := projectlibrary.NewStore(store).Read(scope); readErr != nil || current.Revision != doc.Revision {
		t.Fatalf("eligibility mutated library revision: %d %v", current.Revision, readErr)
	}
	projectTeam := &projecttemplates.AssistantProjectDeclaration{
		SchemaVersion: 1, Version: 1, ID: "reaper-song-team",
		Home: projecttemplates.AssistantProjectHomeReference{ProviderPluginID: scope.ProviderID,
			ProgramID: scope.ProgramID, HomeSchemaVersion: 1, MinHomeVersion: 1, MaxHomeVersion: 1},
		Roles: []projecttemplates.AssistantProjectRole{{ID: "reaper-assistant", Label: "REAPER Assistant"}},
	}
	reaper := plugin.InstalledPlugin{Name: "reaper-plugin", Version: "0.9.0", Enabled: true, Generation: 1,
		ComponentFingerprint: strings.Repeat("b", 64), InstalledAt: station.CreatedAt.Add(-time.Minute),
		WorkspaceSurfaces: &plugin.SurfaceContribution{Protocol: plugin.ProtocolRange{Min: 1, Max: 1},
			RequiresHostFeatures: []string{plugin.HostFeatureIndependentProgramHomesV1}},
		ResolvedBlueprints: []plugin.ResolvedBlueprint{{ID: "reaper-song", QualifiedID: "plugin:reaper-plugin:reaper-song", Version: 10,
			Template: projecttemplates.Template{ID: "plugin:reaper-plugin:reaper-song",
				PluginOwner: &workspace.PluginTemplateOwner{PluginID: "reaper-plugin", PluginVersion: "0.9.0",
					BlueprintID: "reaper-song", BlueprintVersion: 10},
				GroupRequirement: &projecttemplates.GroupRequirement{SchemaVersion: projecttemplates.SplitGroupRequirementSchemaVersion,
					Policy: projecttemplates.GroupPolicyRequired, AssistantProjectID: projectTeam.ID},
				AssistantProject: projectTeam,
				ProjectConnection: &projecttemplates.ProjectConnectionDeclaration{SchemaVersion: 1,
					SupportedModes: []projecttemplates.ProjectConnectionMode{projecttemplates.ProjectConnectionExistingProject},
					AttachExisting: &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".rpp"}}}},
		}},
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed, reaper}})
	if code, body := readActivation(station.ID, activationEntryID, ""); code != http.StatusOK ||
		!strings.Contains(body, `"state":"review_available"`) || !strings.Contains(body, `"project_files":["Track.rpp"]`) ||
		!strings.Contains(body, `"project_role_labels":["REAPER Assistant"]`) || strings.Contains(body, rootPath) {
		t.Fatalf("reviewable project eligibility: %d %s", code, body)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed}})
	studio := func(handle http.HandlerFunc, homeID, catalogID, sessionID, body string) (int, string) {
		method := http.MethodPost
		if body == "" {
			method = http.MethodGet
		}
		request := assistantProgramRequest(method, "/library/studio", homeID, body)
		request.SetPathValue("entryID", catalogID)
		request.SetPathValue("sessionID", sessionID)
		response := httptest.NewRecorder()
		handle(response, request)
		return response.Code, response.Body.String()
	}
	goalBody := `{"if_entry_revision":1,"goal":{"goal":"Listen to Album-3","desired_outcome":"Choose a vocal take","time_minutes":30}}`
	if code, _ := studio(handler.ReviewAssistantStudioGoal, project.ID, activationEntryID, "", goalBody); code != http.StatusNotFound {
		t.Fatalf("linked project URL created a Home session: %d", code)
	}
	if code, _ := studio(handler.ReviewAssistantStudioGoal, station.ID, activationEntryID, "", `{"if_entry_revision":1,"goal":{"goal":"a","goal":"b"}}`); code != http.StatusBadRequest {
		t.Fatalf("duplicate JSON key accepted in goal: %d", code)
	}
	code, reviewedGoal := studio(handler.ReviewAssistantStudioGoal, station.ID, activationEntryID, "", goalBody)
	var goalReview projectlibrary.SessionReview
	if json.Unmarshal([]byte(reviewedGoal), &goalReview) != nil || code != http.StatusOK || goalReview.Token == "" {
		t.Fatalf("review goal: %d %s", code, reviewedGoal)
	}
	if code, body := studio(handler.ListAssistantStudioSessions, station.ID, activationEntryID, "", ""); code != http.StatusOK ||
		!strings.Contains(body, `"provider_read_only":false`) || !strings.Contains(body, `"total":0`) {
		t.Fatalf("review must not become accepted history: %d %s", code, body)
	}
	commitGoal := `{"if_entry_revision":1,"goal":{"goal":"Listen to Album-3","desired_outcome":"Choose a vocal take","time_minutes":30},"review_token":"` + goalReview.Token + `","idempotency_key":"http-goal","confirm":true}`
	code, savedGoal := studio(handler.CommitAssistantStudioGoal, station.ID, activationEntryID, "", commitGoal)
	if code != http.StatusOK || !strings.Contains(savedGoal, `"state":"accepted"`) || !strings.Contains(savedGoal, `"author":"local"`) {
		t.Fatalf("accepted user goal: %d %s", code, savedGoal)
	}
	if code, replay := studio(handler.CommitAssistantStudioGoal, station.ID, activationEntryID, "", commitGoal); code != http.StatusOK || !strings.Contains(replay, `"replay":true`) {
		t.Fatalf("goal replay: %d %s", code, replay)
	}
	shareBody := `{"if_session_revision":1,"if_fields_revision":0,"recap":{"recap":"Unverified project claim","share_linked_project":true}}`
	if code, _ := studio(handler.ReviewAssistantStudioRecap, station.ID, activationEntryID, goalReview.Session.ID, shareBody); code != http.StatusConflict {
		t.Fatalf("catalog-only Home accepted a client share flag: %d", code)
	}
	if code, _ := studio(handler.ReviewAssistantStudioRecap, project.ID, activationEntryID, goalReview.Session.ID, shareBody); code != http.StatusNotFound {
		t.Fatalf("child URL reviewed another Home's project share: %d", code)
	}
	recapBody := `{"if_session_revision":1,"if_fields_revision":0,"recap":{"recap":"Listened to the chorus","next_action":"Record scratch vocal","update_project_next_action":true}}`
	code, reviewedRecap := studio(handler.ReviewAssistantStudioRecap, station.ID, activationEntryID, goalReview.Session.ID, recapBody)
	var recapReview projectlibrary.SessionReview
	if json.Unmarshal([]byte(reviewedRecap), &recapReview) != nil || code != http.StatusOK || recapReview.Token == "" {
		t.Fatalf("review recap: %d %s", code, reviewedRecap)
	}
	commitRecap := `{"if_session_revision":1,"if_fields_revision":0,"recap":{"recap":"Listened to the chorus","next_action":"Record scratch vocal","update_project_next_action":true},"review_token":"` + recapReview.Token + `","idempotency_key":"http-recap","confirm":true}`
	if code, saved := studio(handler.CommitAssistantStudioRecap, station.ID, activationEntryID, goalReview.Session.ID, commitRecap); code != http.StatusOK || !strings.Contains(saved, `"next_action":"Record scratch vocal"`) {
		t.Fatalf("atomic reviewed recap: %d %s", code, saved)
	}
	if code, replay := studio(handler.CommitAssistantStudioRecap, station.ID, activationEntryID, goalReview.Session.ID, commitRecap); code != http.StatusOK || !strings.Contains(replay, `"replay":true`) {
		t.Fatalf("recap replay: %d %s", code, replay)
	}
	if code, _ := studio(handler.ReviewAssistantStudioRecap, station.ID, activationEntryID, "foreign-session", recapBody); code != http.StatusNotFound {
		t.Fatalf("foreign session ID inspected: %d", code)
	}
	if code, body := studio(handler.GetAssistantStudioSession, station.ID, activationEntryID, goalReview.Session.ID, ""); code != http.StatusOK || !strings.Contains(body, `"recap":"Listened to the chorus"`) {
		t.Fatalf("owner full session detail: %d %s", code, body)
	}
	if code, _ := studio(handler.GetAssistantStudioSession, station.ID, entryID, goalReview.Session.ID, ""); code != http.StatusNotFound {
		t.Fatalf("another catalog entry read this session: %d", code)
	}
	resume := func(homeID string) (int, string) {
		response := httptest.NewRecorder()
		handler.GetAssistantStudioResume(response, assistantProgramRequest(http.MethodGet, "/library/resume", homeID, ""))
		return response.Code, response.Body.String()
	}
	if code, _ := resume(project.ID); code != http.StatusNotFound {
		t.Fatalf("child project URL read Home resume: %d", code)
	}
	if code, body := resume(station.ID); code != http.StatusOK ||
		!strings.Contains(body, `"project_next_action":"Record scratch vocal"`) ||
		!strings.Contains(body, `"recap":"Listened to the chorus"`) || strings.Contains(body, rootPath) {
		t.Fatalf("bounded Home resume: %d %s", code, body)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{})
	if code, body := studio(handler.ListAssistantStudioSessions, station.ID, activationEntryID, "", ""); code != http.StatusOK ||
		!strings.Contains(body, `"provider_read_only":true`) || !strings.Contains(body, `"recap":"Listened to the chorus"`) {
		t.Fatalf("historical sessions must be readable after provider loss: %d %s", code, body)
	}
	if code, body := studio(handler.ReviewAssistantStudioGoal, station.ID, activationEntryID, "", goalBody); code != http.StatusConflict {
		t.Fatalf("provider loss should still refuse a review: %d %s", code, body)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed}})
	fieldRevision := doc.Entries[0].Fields.Revision
	patch := `{"stage":"mixing","next_action":"Print stems","priority":0}`
	reviewBody := `{"if_fields_revision":` + strconv.FormatInt(fieldRevision, 10) + `,"patch":` + patch + `}`
	fieldRequest := assistantProgramRequest(http.MethodPost, "/library/fields/review", station.ID, reviewBody)
	fieldRequest.SetPathValue("entryID", entryID)
	fieldRecorder := httptest.NewRecorder()
	handler.ReviewAssistantLibraryFields(fieldRecorder, fieldRequest)
	var fieldReview map[string]any
	if err := json.Unmarshal(fieldRecorder.Body.Bytes(), &fieldReview); err != nil || fieldRecorder.Code != http.StatusOK {
		t.Fatalf("manual review: %d %+v %v", fieldRecorder.Code, fieldReview, err)
	}
	fieldToken, _ := fieldReview["token"].(string)
	commitBody := `{"if_fields_revision":` + strconv.FormatInt(fieldRevision, 10) + `,"patch":` + patch + `,"review_token":"` + fieldToken + `","idempotency_key":"fields-http","confirm":true}`
	for i := 0; i < 2; i++ {
		commit := assistantProgramRequest(http.MethodPost, "/library/fields/commit", station.ID, commitBody)
		commit.SetPathValue("entryID", entryID)
		result := httptest.NewRecorder()
		handler.CommitAssistantLibraryFields(result, commit)
		if result.Code != http.StatusOK || !strings.Contains(result.Body.String(), `"next_action":"Print stems"`) ||
			!strings.Contains(result.Body.String(), `"replay":`+strconv.FormatBool(i != 0)) {
			t.Fatalf("reviewed field edit/replay %d: %d %s", i, result.Code, result.Body.String())
		}
	}
	// Bulk edits (library-upkeep FR17): owner-only, strict, stage/status/
	// priority only, per-song outcomes and an exact replay.
	bulk := func(homeID, body string) (int, string) {
		t.Helper()
		response := httptest.NewRecorder()
		handler.CommitAssistantLibraryBulkFields(response, assistantProgramRequest(http.MethodPost,
			"/library/projects/fields/bulk", homeID, body))
		return response.Code, response.Body.String()
	}
	bulkRevision := strconv.FormatInt(fieldRevision+1, 10)
	bulkBody := `{"entries":[{"entry_id":"` + entryID + `","if_fields_revision":` + bulkRevision + `},` +
		`{"entry_id":"missing-song","if_fields_revision":0}],"patch":{"status":"active"},"idempotency_key":"bulk-http"}`
	for name, body := range map[string]string{
		"other field":    `{"entries":[{"entry_id":"` + entryID + `","if_fields_revision":1}],"patch":{"next_action":"x"},"idempotency_key":"b1"}`,
		"no songs":       `{"entries":[],"patch":{"status":"active"},"idempotency_key":"b2"}`,
		"duplicate song": `{"entries":[{"entry_id":"a","if_fields_revision":0},{"entry_id":"a","if_fields_revision":0}],"patch":{"status":"active"},"idempotency_key":"b3"}`,
		"no key":         `{"entries":[{"entry_id":"a","if_fields_revision":0}],"patch":{"status":"active"}}`,
		"unknown field":  `{"entries":[{"entry_id":"a","if_fields_revision":0}],"patch":{"status":"active"},"idempotency_key":"b4","confirm":true}`,
		"empty patch":    `{"entries":[{"entry_id":"a","if_fields_revision":0}],"patch":{},"idempotency_key":"b5"}`,
	} {
		if code, response := bulk(station.ID, body); code != http.StatusBadRequest {
			t.Fatalf("bulk %s: %d %s", name, code, response)
		}
	}
	if code, _ := bulk(project.ID, bulkBody); code != http.StatusNotFound {
		t.Fatalf("linked project URL edited the Home's songs: %d", code)
	}
	for i := 0; i < 2; i++ {
		code, response := bulk(station.ID, bulkBody)
		if code != http.StatusOK || !strings.Contains(response, `"status":"active"`) ||
			!strings.Contains(response, `{"entry_id":"missing-song","reason":"not_found"}`) ||
			!strings.Contains(response, `"replay":`+strconv.FormatBool(i != 0)) {
			t.Fatalf("bulk edit/replay %d: %d %s", i, code, response)
		}
	}
	// The same revision again is now stale: skipped, not overwritten.
	staleBody := strings.Replace(bulkBody, `"bulk-http"`, `"bulk-http-2"`, 1)
	if code, response := bulk(station.ID, staleBody); code != http.StatusOK ||
		!strings.Contains(response, `"reason":"revision_changed"`) || !strings.Contains(response, `"updated":[]`) {
		t.Fatalf("stale bulk edit: %d %s", code, response)
	}
	if contents, err := os.ReadFile(marker); err != nil || string(contents) != "test-only marker" {
		t.Fatalf("source file changed: %q %v", contents, err)
	}
	// A bound Manager can suggest a Home note but cannot confirm it. The
	// owner-only HTTP routes must recheck current proposal and use exactly
	// the same field review/commit receipts as the manual editor above.
	if err := store.Update(station.ID, func(home *workspace.Workspace) error {
		home.AgentInstances = append(home.AgentInstances, workspace.AgentInstance{ID: "http-manager", Name: "Guide", RoleID: "guide"})
		state := home.GetAssistantProgramState()
		state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{{
			RoleID: "guide", AgentInstanceID: "http-manager", AgentName: "Guide",
		}}}
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveWorkspaceAgent(station.ID, "Guide", &agent.Agent{}); err != nil {
		t.Fatal(err)
	}
	proposalStore := projectlibrary.NewStore(store).WithProviderEvidence(handler.assistantLibraryProviderEvidence)
	current, err := proposalStore.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	var proposalFieldsRevision int64
	for _, row := range current.Entries {
		if row.ID == entryID {
			proposalFieldsRevision = row.Fields.Revision
		}
	}
	proposal, replay, err := proposalStore.ProposeNextAction(projectlibrary.ManagerAuthority{
		HomeID: station.ID, AgentInstanceID: "http-manager", AgentName: "Guide",
	}, entryID, proposalFieldsRevision, "Check the chorus edit", "Untrusted artist note", "http-manager-suggestion")
	if err != nil || replay {
		t.Fatalf("bound Manager proposal: %+v %v %v", proposal, replay, err)
	}
	proposalList := httptest.NewRecorder()
	handler.ListAssistantLibraryProposals(proposalList, assistantProgramRequest(http.MethodGet, "/library/proposals", station.ID, ""))
	if proposalList.Code != http.StatusOK || !strings.Contains(proposalList.Body.String(), `"status":"ready"`) ||
		!strings.Contains(proposalList.Body.String(), "Check the chorus edit") {
		t.Fatalf("owner could not list an inert Manager suggestion: %d %s", proposalList.Code, proposalList.Body.String())
	}
	proposalID := proposal.ID
	proposeReview := func(w http.ResponseWriter, r *http.Request) {
		r.SetPathValue("proposalID", proposalID)
		handler.ReviewAssistantLibraryProposal(w, r)
	}
	proposeCommit := func(w http.ResponseWriter, r *http.Request) {
		r.SetPathValue("proposalID", proposalID)
		handler.CommitAssistantLibraryProposal(w, r)
	}
	if code, _ := libraryAction(t, proposeReview, project.ID, "", `{}`); code != http.StatusNotFound {
		t.Fatalf("child workspace accessed Home proposal review: %d", code)
	}
	if code, _ := libraryAction(t, proposeReview, station.ID, "", `{"next_action":"Forged from browser"}`); code != http.StatusBadRequest {
		t.Fatalf("browser changed stored suggestion in owner review: %d", code)
	}
	if code, _ := libraryAction(t, proposeCommit, station.ID, "", `{"confirm":true,"review_token":"forged","idempotency_key":"forged","patch":{"next_action":"Forged"}}`); code != http.StatusBadRequest {
		t.Fatalf("browser supplied a different proposal patch: %d", code)
	}
	if code, _ := libraryAction(t, proposeCommit, station.ID, "", `{"confirm":true,"review_token":"forged","idempotency_key":"forged"}`); code != http.StatusConflict {
		t.Fatalf("forged owner commit accepted: %d", code)
	}
	code, ownerReview := libraryAction(t, proposeReview, station.ID, "", `{}`)
	if code != http.StatusOK || ownerReview["before"].(map[string]any)["next_action"] != "Print stems" ||
		ownerReview["after"].(map[string]any)["next_action"] != "Check the chorus edit" {
		t.Fatalf("owner field review was not proposal-derived: %d %+v", code, ownerReview)
	}
	if code, _ := libraryAction(t, proposeCommit, station.ID, "", `{"confirm":false,"review_token":"`+ownerReview["token"].(string)+`","idempotency_key":"http-proposal"}`); code != http.StatusBadRequest {
		t.Fatalf("unconfirmed proposal committed: %d", code)
	}
	for i := 0; i < 2; i++ {
		code, result := libraryAction(t, proposeCommit, station.ID, "", `{"confirm":true,"review_token":"`+ownerReview["token"].(string)+`","idempotency_key":"http-proposal"}`)
		if code != http.StatusOK || result["replay"] != (i != 0) ||
			result["fields"].(map[string]any)["next_action"] != "Check the chorus edit" {
			t.Fatalf("owner proposal commit/replay %d: %d %+v", i, code, result)
		}
	}
	rootsResponse := httptest.NewRecorder()
	handler.ListAssistantLibraryRoots(rootsResponse,
		assistantProgramRequest(http.MethodGet, "/library/roots?offset=0", station.ID, ""))
	if rootsResponse.Code != http.StatusOK || !strings.Contains(rootsResponse.Body.String(), rootPath) ||
		!strings.Contains(rootsResponse.Body.String(), `"has_scopes":true`) ||
		!strings.Contains(rootsResponse.Body.String(), `"last_scan"`) || len(rootsResponse.Body.Bytes()) > 128<<10 {
		t.Fatalf("bounded owner roots: %d %s", rootsResponse.Code, rootsResponse.Body.String())
	}
	scopeList := func(homeID, rootID, query string) (int, map[string]any, int) {
		request := assistantProgramRequest(http.MethodGet, "/library/scopes?"+query, homeID, "")
		request.SetPathValue("rootID", rootID)
		response := httptest.NewRecorder()
		handler.ListAssistantLibraryScanScopes(response, request)
		var body map[string]any
		if response.Code == http.StatusOK {
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
		}
		return response.Code, body, response.Body.Len()
	}
	beforeScopes, err := projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	query := "if_revision=" + strconv.FormatInt(beforeScopes.Revision, 10)
	if code, _, _ := scopeList(project.ID, rootID, query); code != http.StatusNotFound {
		t.Fatalf("foreign project inspected scopes: %d", code)
	}
	if code, _, _ := scopeList(station.ID, "foreign-root", query); code != http.StatusNotFound {
		t.Fatalf("foreign root inspected scopes: %d", code)
	}
	for _, invalid := range []string{"", query + "&offset=-1", query + "&if_revision=2", query + "&path=Track"} {
		if code, _, _ := scopeList(station.ID, rootID, invalid); code != http.StatusBadRequest {
			t.Fatalf("malformed scope page %q: %d", invalid, code)
		}
	}
	code, scopePage, size := scopeList(station.ID, rootID, query)
	if code != http.StatusOK || size >= 128<<10 || scopePage["total"].(float64) < 2 {
		t.Fatalf("known scopes not bounded and readable: %d %+v size=%d", code, scopePage, size)
	}
	var deepScope string
	for _, item := range scopePage["rows"].([]any) {
		choice := item.(map[string]any)
		if choice["relative_folder"] == filepath.Join("Track", "Extra") {
			deepScope = choice["id"].(string)
		}
		if _, exposed := choice["file_identity"]; exposed {
			t.Fatal("scope page disclosed private filesystem identity")
		}
	}
	if deepScope == "" {
		t.Fatalf("deeper verified scope missing: %+v", scopePage)
	}
	if code, _ := libraryAction(t, handler.ReviewAssistantLibraryScan, station.ID, rootID,
		`{"if_revision":`+strconv.FormatInt(beforeScopes.Revision, 10)+`,"scope_id":"../typed-path"}`); code != http.StatusConflict {
		t.Fatalf("typed relative path accepted as scope: %d", code)
	}
	code, deeperReview := libraryAction(t, handler.ReviewAssistantLibraryScan, station.ID, rootID,
		`{"if_revision":`+strconv.FormatInt(beforeScopes.Revision, 10)+`,"scope_id":"`+deepScope+`"}`)
	if code != http.StatusOK || deeperReview["relative_folder"] != filepath.Join("Track", "Extra") {
		t.Fatalf("follow-up review did not name selected folder: %d %+v", code, deeperReview)
	}
	if code, _, _ := scopeList(station.ID, rootID, query); code != http.StatusConflict {
		t.Fatalf("stale scope page accepted after a review: %d", code)
	}
	reviewedButNotScanned, err := projectlibrary.NewStore(store).Read(scope)
	if err != nil || len(reviewedButNotScanned.Entries) != 2 {
		t.Fatalf("scope listing or review scanned without approval: %+v %v", reviewedButNotScanned, err)
	}
	code, scopedScan := libraryAction(t, handler.CommitAssistantLibraryScan, station.ID, rootID,
		`{"review_token":"`+deeperReview["token"].(string)+`","scope_id":"`+deepScope+`","idempotency_key":"scoped-http","confirm":true}`)
	if code != http.StatusOK || scopedScan["status"] != "complete" {
		t.Fatalf("selected follow-up was not scanned: %d %+v", code, scopedScan)
	}
	if data, err := os.ReadFile(deepMarker); err != nil || string(data) != "test-only deep marker" {
		t.Fatalf("follow-up changed source content: %q %v", data, err)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil || len(doc.Entries) != 3 {
		t.Fatalf("follow-up did not add only the deeper song: %+v %v", doc, err)
	}
	var queueCatalogIDs []string
	for _, entry := range doc.Entries {
		if entry.Link == nil {
			queueCatalogIDs = append(queueCatalogIDs, entry.ID)
		}
	}
	if len(queueCatalogIDs) < 2 {
		t.Fatalf("queue fixture needs two catalog-only entries: %+v", doc.Entries)
	}
	queueIDs, err := json.Marshal(queueCatalogIDs[:2])
	if err != nil {
		t.Fatal(err)
	}
	queueBody := `{"ids":` + string(queueIDs) + `,"request_key":"owner-queue"}`
	if code, _ := libraryAction(t, handler.StartAssistantLibraryQueue, project.ID, "", queueBody); code != http.StatusNotFound {
		t.Fatalf("child URL wrote Home queue: %d", code)
	}
	code, started := libraryAction(t, handler.StartAssistantLibraryQueue, station.ID, "", queueBody)
	queueResult, _ := started["queue"].(map[string]any)
	queueID, _ := queueResult["id"].(string)
	if code != http.StatusOK || queueID == "" {
		t.Fatalf("owner queue start: %d %+v", code, started)
	}
	getQueue := httptest.NewRecorder()
	handler.GetAssistantLibraryQueue(getQueue, assistantProgramRequest(http.MethodGet, "/library/queue", station.ID, ""))
	if getQueue.Code != http.StatusOK || !strings.Contains(getQueue.Body.String(), queueID) {
		t.Fatalf("owner queue read: %d %s", getQueue.Code, getQueue.Body.String())
	}
	queueAction := func(fn func(http.ResponseWriter, *http.Request), body string) int {
		t.Helper()
		request := assistantProgramRequest(http.MethodPost, "/library/queue/"+queueID, station.ID, body)
		request.SetPathValue("queueID", queueID)
		response := httptest.NewRecorder()
		fn(response, request)
		return response.Code
	}
	if code := queueAction(handler.ProgressAssistantLibraryQueue, `{"entry_id":"`+queueCatalogIDs[0]+`","action":"connected","if_revision":1,"request_key":"forged-child"}`); code != http.StatusConflict {
		t.Fatalf("HTTP caller fabricated connected child: %d", code)
	}
	if code := queueAction(handler.DiscardAssistantLibraryQueue, `{"if_revision":1,"request_key":"discard","confirm":false}`); code != http.StatusBadRequest {
		t.Fatalf("queue discard without owner confirmation: %d", code)
	}
	if code := queueAction(handler.DiscardAssistantLibraryQueue, `{"if_revision":1,"request_key":"discard","confirm":true}`); code != http.StatusOK {
		t.Fatalf("owner could not discard navigation-only queue: %d", code)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if code, _, _ := scopeList(station.ID, rootID, "if_revision="+strconv.FormatInt(doc.Revision, 10)+"&offset=100"); code != http.StatusOK {
		t.Fatalf("out-of-page read should be inert: %d", code)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	// The one-press Base set-up drives the Map's Find songs in process: the
	// tree review discloses exactly what the Map card shows, and its commit
	// lists the whole tree once (base-setup-one-press).
	treeHome, _ := store.Get(station.ID)
	wantScope, wantLimit := projectlibrary.TreeScanDisclosure(treeHome.GetAssistantProgramState().GetSongDetailsConsent())
	tree, err := handler.ReviewPortfolioTreeScan(station.OwnerUserID, station.ID, rootID)
	if err != nil || tree.RootID != rootID || tree.RootPath != rootPath || !tree.IncludesScan || tree.ScopeID != "" ||
		tree.Scope != wantScope || tree.MaxEntries != wantLimit || tree.InterruptsPriorScan || tree.Token == "" {
		t.Fatalf("tree review = %+v, %v", tree, err)
	}
	if _, err := handler.ReviewPortfolioTreeScan("someone-else", station.ID, rootID); err == nil {
		t.Fatal("another owner reviewed a listing of this Base")
	}
	listed, err := handler.CommitPortfolioTreeScan(context.Background(), station.OwnerUserID, station.ID, rootID, tree.Token, "tree-seam")
	if err != nil || listed.Status != "complete" || listed.Listed < 2 || listed.Partial {
		t.Fatalf("tree listing = %+v, %v", listed, err)
	}
	replayed, err := handler.CommitPortfolioTreeScan(context.Background(), station.OwnerUserID, station.ID, rootID, tree.Token, "tree-seam")
	if err != nil || replayed != listed {
		t.Fatalf("a repeated commit must replay, never list twice: %+v, %v", replayed, err)
	}
	// A one-press set-up's Map card reads where it stands from the Base, follows
	// only a root this Base has connected, and ends for good when dismissed.
	baseSetup := func(handle func(http.ResponseWriter, *http.Request), method, body string) (int, map[string]any) {
		request := assistantProgramRequest(method, "/library/base-setup", station.ID, body)
		response := httptest.NewRecorder()
		handle(response, request)
		out := map[string]any{}
		_ = json.Unmarshal(response.Body.Bytes(), &out)
		return response.Code, out
	}
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeSetup = workspace.NewHomeSetupProgress("Songs", time.Now())
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if code, view := baseSetup(handler.GetAssistantLibraryBaseSetup, http.MethodGet, ""); code != 200 || view["open"] != true || view["stage"] != "connect" || view["folder"] != "Songs" || view["path"] != nil {
		t.Fatalf("set-up before its root = %d %+v", code, view)
	}
	if code, _ := baseSetup(handler.RecordAssistantLibraryBaseSetupRoot, http.MethodPost, `{"root_id":"not-this-bases"}`); code != http.StatusNotFound {
		t.Fatalf("a root this Base never connected was followed: %d", code)
	}
	code, view := baseSetup(handler.RecordAssistantLibraryBaseSetupRoot, http.MethodPost, `{"root_id":"`+rootID+`"}`)
	if code != 200 || view["stage"] != "result" || view["path"] != rootPath || view["songs"].(float64) < 2 {
		t.Fatalf("set-up after its listing = %d %+v", code, view)
	}
	if code, view := baseSetup(handler.DismissAssistantLibraryBaseSetup, http.MethodPost, `{}`); code != 200 || view["open"] != false {
		t.Fatalf("dismissed set-up = %d %+v", code, view)
	}
	if code, view := baseSetup(handler.GetAssistantLibraryBaseSetup, http.MethodGet, ""); code != 200 || view["open"] != false {
		t.Fatalf("a dismissed set-up came back: %d %+v", code, view)
	}
	if code, _ := baseSetup(handler.DismissAssistantLibraryBaseSetup, http.MethodPost, `{}`); code != 200 {
		t.Fatalf("dismissing twice = %d", code)
	}
	doc, err = projectlibrary.NewStore(store).Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{reinstalled}})
	if _, err := handler.assistantLibraryRoots.VerifyConnectedRoot(scope, rootID); !errors.Is(err, projectlibrary.ErrUnavailable) {
		t.Fatalf("same-content reinstall regained an approved root: %v", err)
	}
	if status, _ := libraryAction(t, handler.ReviewAssistantLibraryScan, station.ID, rootID,
		`{"if_revision":`+strconv.FormatInt(doc.Revision, 10)+`}`); status != http.StatusConflict {
		t.Fatalf("same-content reinstall could start a scan: %d", status)
	}
	if saved, err := projectlibrary.NewStore(store).Read(scope); err != nil || len(saved.Entries) != len(doc.Entries) {
		t.Fatalf("provider reinstall hid historical projects: %+v %v", saved, err)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{installed}})
	status, revoke := libraryAction(t, handler.ReviewAssistantLibraryRevoke, station.ID, rootID,
		`{"if_revision":`+strconv.FormatInt(doc.Revision, 10)+`}`)
	revokeToken, _ := revoke["token"].(string)
	if status != http.StatusOK || revokeToken == "" || revoke["entry_count"] != float64(2) {
		t.Fatalf("revoke impact: %d %+v", status, revoke)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{}) // Revocation remains available without provider.
	status, revoked := libraryAction(t, handler.CommitAssistantLibraryRevoke, station.ID, rootID,
		`{"review_token":"`+revokeToken+`","idempotency_key":"revoke-http","confirm":true}`)
	if status != http.StatusOK || revoked["root_id"] != rootID {
		t.Fatalf("providerless root revocation: %d %+v", status, revoked)
	}
}

func TestAssistantLibraryActions_StrictRequestJSON(t *testing.T) {
	handler, _, station, _ := assistantPortfolioHTTPFixture(t)
	handler.currentUserID = func(context.Context) (string, error) { return station.OwnerUserID, nil }
	for _, input := range []string{`{"selection_token":"one","selection_token":"two","if_revision":1}`,
		`{"selection_token":"x","if_revision":1}{}`, `null`, `[]`, `{"path":"/tmp/x"}`,
		strings.Repeat("x", maxLibraryActionBytes+1)} {
		code, _ := libraryAction(t, handler.ReviewAssistantLibraryRoot, station.ID, "", input)
		if code != http.StatusBadRequest {
			t.Fatalf("unsafe JSON %q accepted with status %d", input[:min(len(input), 60)], code)
		}
	}
}

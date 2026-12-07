package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// fileTreeHome is songDetailsHome whose pinned package declares a sheet and a
// file tree (Last saved, Tempo, Length, Tracks, newest save first). The Home's
// pin is moved to the declaration with the sheet, as an accepted upgrade would.
func fileTreeHome(t *testing.T, mutate func(*plugin.InstalledPlugin)) (*Handler, *workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	handler, store, station := songDetailsHome(t)
	installed, err := handler.installedPluginLister.List()
	if err != nil || len(installed) != 1 {
		t.Fatalf("installed = %+v, %v", installed, err)
	}
	home := installed[0]
	surfaces := *home.WorkspaceSurfaces
	declaration := projecttemplates.CloneAssistantProgramHome(surfaces.AssistantProgramHomes[0])
	low, high, few, many := 1.0, 960.0, 0.0, 10000.0
	declaration.ProjectSheet = &homesheet.Declaration{SchemaVersion: 1, Columns: []homesheet.Column{
		{ID: "tempo_bpm", Type: homesheet.TypeNumber, Limits: &homesheet.Limits{Min: &low, Max: &high}, ConsentGroup: homesheet.GroupDetails},
		{ID: "tempo_varies", Type: homesheet.TypeFlag, ConsentGroup: homesheet.GroupDetails},
		{ID: "length_seconds", Type: homesheet.TypeNumber, Limits: &homesheet.Limits{Min: &few, Max: &high}, ConsentGroup: homesheet.GroupDetails},
		{ID: "track_count", Type: homesheet.TypeInteger, Limits: &homesheet.Limits{Min: &few, Max: &many}, ConsentGroup: homesheet.GroupDetails},
	}}
	surfaces.AssistantProgramHomes = []projecttemplates.AssistantProgramHome{declaration}
	surfaces.RequiresHostFeatures = append(append([]string(nil), surfaces.RequiresHostFeatures...), plugin.HostFeatureHomeSheetV1, plugin.HostFeaturePluginDashboardTreeV1)
	surfaces.Dashboard = &plugin.ContributedDashboard{FileTree: &plugin.DashboardFileTree{
		Columns: []plugin.DashboardTreeColumn{
			{ID: "last_saved", Label: "Last saved"}, {ID: "tempo_bpm", Label: "Tempo"},
			{ID: "length_seconds", Label: "Length"}, {ID: "track_count", Label: "Tracks"},
		},
		Sort: &plugin.DashboardTreeSort{Column: "last_saved", Direction: "desc"},
	}}
	home.WorkspaceSurfaces = &surfaces
	if mutate != nil {
		mutate(&home)
	}
	handler.SetInstalledPluginLister(assistantInstalledPluginLister{installed: []plugin.InstalledPlugin{home}})
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.HomeProvider.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(declaration)
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return handler, store, station
}

func readFilesMarks(t *testing.T, handler *Handler, homeID string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetHomeMapFolders(response, assistantProgramRequest(http.MethodGet, "/map-folders?files=1", homeID, ""))
	var body map[string]any
	if response.Code == http.StatusOK {
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
	}
	return response, body
}

func treeColumnIDs(t *testing.T, body map[string]any) []string {
	t.Helper()
	tree, ok := body["tree"].(map[string]any)
	if !ok {
		t.Fatalf("no tree in %v", body)
	}
	var ids []string
	for _, column := range tree["columns"].([]any) {
		ids = append(ids, column.(map[string]any)["id"].(string)+"="+column.(map[string]any)["kind"].(string))
	}
	return ids
}

// R1, R5, R13: the Home's pinned, enabled release declares a tree, so the
// marks answer names its columns with the shelf's kinds and the opening sort.
// The songs' numbers are not on it: they come with the song rows, a page at a
// time (home-songs-first), so no one answer holds every song's values.
func TestFilesMarks_ADeclaredTreeComesWithItsColumns(t *testing.T) {
	handler, store, station := fileTreeHome(t, nil)
	if err := workspace.NewSongDetailsConsents(store).Grant(station.ID, "offer"); err != nil {
		t.Fatal(err)
	}
	response, body := readFilesMarks(t, handler, station.ID)
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body)
	}
	if got := strings.Join(treeColumnIDs(t, body), ","); got != "last_saved=last_saved,tempo_bpm=tempo,length_seconds=length,track_count=track_count" {
		t.Fatalf("columns = %s", got)
	}
	sort := body["tree"].(map[string]any)["sort"].(map[string]any)
	if sort["column"] != "last_saved" || sort["direction"] != "desc" {
		t.Fatalf("sort = %v", sort)
	}
	if _, ok := body["values"]; ok || body["values_unavailable"] != nil {
		t.Fatalf("values = %v", body)
	}
	// What a row's Open and the line under the tree need rides the same read.
	// This fixture's provider is not a reviewed app Home, so it names no app.
	if _, ok := body["words"].(map[string]any); !ok || body["read_only"] == nil || body["project_app"] != nil {
		t.Fatalf("open facts = %v %v %v", body["words"], body["read_only"], body["project_app"])
	}
}

// R14: with the song-details switch off the tree shows Name and Last saved,
// and a sort by a hidden column falls back to name order.
func TestFilesMarks_TheSwitchOffLeavesOnlyLastSaved(t *testing.T) {
	handler, _, station := fileTreeHome(t, nil)
	_, body := readFilesMarks(t, handler, station.ID)
	if got := strings.Join(treeColumnIDs(t, body), ","); got != "last_saved=last_saved" {
		t.Fatalf("columns with the switch off = %s", got)
	}
	handler, _, station = fileTreeHome(t, func(installed *plugin.InstalledPlugin) {
		installed.WorkspaceSurfaces.Dashboard.FileTree.Sort = &plugin.DashboardTreeSort{Column: "tempo_bpm", Direction: "asc"}
	})
	if _, body := readFilesMarks(t, handler, station.ID); body["tree"].(map[string]any)["sort"] != nil {
		t.Fatalf("sorted by a hidden column: %v", body["tree"])
	}
}

// R32, R35: the page opens on Files for a Home whose pinned, enabled release
// declares a tree, decided from the declaration; never for another workspace.
func TestHomeDeclaresFileTree_OnlyTheTreesOwnHome(t *testing.T) {
	handler, store, station := fileTreeHome(t, nil)
	home, err := store.Get(station.ID)
	if err != nil || !handler.HomeDeclaresFileTree(home) {
		t.Fatalf("the tree's Home does not open on it: %v", err)
	}
	if handler.HomeDeclaresFileTree(&workspace.Workspace{ID: "plain", Kind: "group"}) || handler.HomeDeclaresFileTree(nil) {
		t.Fatal("a workspace that is not a Home opens on a tree")
	}
	off, offStore, offStation := fileTreeHome(t, func(installed *plugin.InstalledPlugin) { installed.Enabled = false })
	offHome, _ := offStore.Get(offStation.ID)
	if off.HomeDeclaresFileTree(offHome) {
		t.Fatal("a Home whose plugin is off opens on a tree")
	}
}

// A release that declares a page beside its tree keeps the tree exactly as it
// is alone: the same columns on Files, and the Home still opens on Files. The
// page is another tab; it never takes the tree's place.
func TestFilesMarks_APageBesideTheTreeLeavesTheTreeAsItWas(t *testing.T) {
	withPage := func(installed *plugin.InstalledPlugin) {
		surfaces := installed.WorkspaceSurfaces
		surfaces.RequiresHostFeatures = append(surfaces.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardPageAndTreeV1)
		surfaces.Dashboard.Label, surfaces.Dashboard.EntryAsset = "Songs", "dashboard/index.html"
		surfaces.Dashboard.Reads = []string{"home.projects", "home.sheet"}
	}
	handler, store, station := fileTreeHome(t, withPage)
	if err := workspace.NewSongDetailsConsents(store).Grant(station.ID, "offer"); err != nil {
		t.Fatal(err)
	}
	response, body := readFilesMarks(t, handler, station.ID)
	if response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body)
	}
	if got := strings.Join(treeColumnIDs(t, body), ","); got != "last_saved=last_saved,tempo_bpm=tempo,length_seconds=length,track_count=track_count" {
		t.Fatalf("columns = %s", got)
	}
	sort := body["tree"].(map[string]any)["sort"].(map[string]any)
	if sort["column"] != "last_saved" || sort["direction"] != "desc" {
		t.Fatalf("sort = %v", sort)
	}
	home, err := store.Get(station.ID)
	if err != nil || !handler.HomeDeclaresFileTree(home) {
		t.Fatalf("the Home no longer opens on Files: %v", err)
	}
}

// R8, R41 and Files elsewhere: a disabled release, a release with no tree, or
// a Home pinned to an older release gets exactly today's answer.
func TestFilesMarks_NoTreeIsTodaysAnswer(t *testing.T) {
	for name, mutate := range map[string]func(*plugin.InstalledPlugin){
		"plugin turned off":        func(installed *plugin.InstalledPlugin) { installed.Enabled = false },
		"no tree declared":         func(installed *plugin.InstalledPlugin) { installed.WorkspaceSurfaces.Dashboard = nil },
		"Home on an older release": func(installed *plugin.InstalledPlugin) { installed.Version = "0.2.0" },
	} {
		t.Run(name, func(t *testing.T) {
			handler, _, station := fileTreeHome(t, mutate)
			response, body := readFilesMarks(t, handler, station.ID)
			if response.Code != http.StatusOK || body["tree"] != nil || body["values"] != nil {
				t.Fatalf("%d %s", response.Code, response.Body)
			}
		})
	}
}

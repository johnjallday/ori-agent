package server

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
)

// Only the stored number and flag facts map onto sheet columns; a names
// column (track names, markers) is never given a value.
func TestDashboardSheetCellsCarryOnlyStoredNumbers(t *testing.T) {
	facts := &projectlibrary.SongFacts{TempoBPM: 92, TempoVaries: true, LengthSeconds: 201.5, TrackCount: 14}
	for id, check := range map[string]func(workspacedashboard.SheetCell) bool{
		"tempo_bpm":      func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 92 },
		"length_seconds": func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 201.5 },
		"track_count":    func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 14 },
		"tempo_varies":   func(c workspacedashboard.SheetCell) bool { return c.Flag != nil && *c.Flag },
	} {
		cell, known := songFactCell(homesheet.Column{ID: id}, facts)
		if !known || !check(cell) {
			t.Fatalf("%s cell = %+v known=%v", id, cell, known)
		}
		if empty, known := songFactCell(homesheet.Column{ID: id}, nil); !known || empty.Number != nil || empty.Flag != nil {
			t.Fatalf("%s with no facts = %+v", id, empty)
		}
	}
	for _, private := range []string{"track_names", "markers"} {
		if _, known := songFactCell(homesheet.Column{ID: private, ConsentGroup: homesheet.GroupNames}, facts); known {
			t.Fatalf("%s mapped to a value", private)
		}
	}
}

// A Home whose project library has not been set up is "no projects yet", not
// an error, and nothing is queried.
func TestDashboardHomeReaderAnswersUninitializedHomes(t *testing.T) {
	home := &workspace.Workspace{ID: "home-1", OwnerUserID: "local", Kind: "group"}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"},
	})
	reader := dashboardHomeReader{library: projectlibrary.NewStore(nil)}
	projects, err := reader.Projects(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || projects.Initialized || len(projects.Projects) != 0 {
		t.Fatalf("projects = %+v, %v", projects, err)
	}
	sheet, err := reader.SheetRows(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || sheet.Initialized || len(sheet.Rows) != 0 {
		t.Fatalf("sheet = %+v, %v", sheet, err)
	}
	// The tags field is never asked for while there is no library to read.
	reader.tagsField = func(projectlibrary.Scope) string {
		t.Fatal("the Home's tags field was read for a Home with no library")
		return ""
	}
	labels, err := reader.Labels(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || labels.Initialized || len(labels.Rows) != 0 {
		t.Fatalf("labels = %+v, %v", labels, err)
	}
	if labels, err := (dashboardHomeReader{}).Labels(context.Background(), home, workspacedashboard.HomePage{Limit: 25}); err != nil || labels.Initialized {
		t.Fatalf("labels without a library = %+v, %v", labels, err)
	}
}

// labelsHome is a Home whose library lists two songs, as a scan leaves them;
// one holds two tags in the package's "tags" field.
func labelsHome(t *testing.T) (*workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	const homeID = "home-1"
	key := workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"}
	now := time.Now().UTC().Truncate(time.Second)
	zeros := strings.Repeat("0", 64)
	song := func(id string, tags ...string) projectlibrary.Entry {
		entry := projectlibrary.Entry{ID: id, Revision: 1, Fields: projectlibrary.Fields{DisplayName: id},
			Observations: []projectlibrary.Observation{{RootID: "songs", RelativeFolder: "Albums/" + id, FileIdentity: "folder:" + id,
				Format: "reaper", Alternates: []string{id + ".rpp"}, Availability: "available", ScanID: "listed",
				ScannedAt: now, FileModifiedAt: now}}}
		if len(tags) > 0 {
			entry.Fields.Extra = map[string][]string{"tags": tags}
		}
		return entry
	}
	encoded, err := json.Marshal(projectlibrary.Document{
		SchemaVersion: projectlibrary.SchemaVersion, OwnerUserID: key.OwnerUserID, HomeID: homeID,
		ProviderID: key.PluginID, ProgramID: key.ProgramID, Revision: 2,
		Operations: []projectlibrary.OperationReceipt{{Key: "labels-init", Action: "initialize", Digest: zeros,
			ConsequenceID: homeID, Revision: 1, RecordedAt: now}},
		Roots: []projectlibrary.Root{{ID: "songs", Path: t.TempDir(), FileIdentity: "songs", Revision: 1, ApprovedAt: now}},
		Scans: []projectlibrary.Scan{{ID: "listed", RootID: "songs", RootRevision: 1, RootDigest: zeros, ResultDigest: zeros,
			Status: "complete", StartedAt: now, FinishedAt: &now}},
		Entries: []projectlibrary.Entry{song("slow", "hiphop", "melodic"), song("fast")},
	})
	if err != nil {
		t.Fatal(err)
	}
	home := &workspace.Workspace{ID: homeID, Name: "Home", OwnerUserID: key.OwnerUserID, Kind: "group"}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{Key: key, ProjectLibrary: encoded})
	store := workspace.NewInMemoryStore()
	if err := store.Save(home); err != nil {
		t.Fatal(err)
	}
	saved, err := store.Get(homeID)
	if err != nil {
		t.Fatal(err)
	}
	return store, saved
}

// With a library, Labels reads each project's tags with the tags field the
// Home's package answers for the Home's own scope, in the same rows as
// Projects. With no field, or no package to ask, the rows carry no tags.
func TestDashboardHomeReaderLabelsReadTagsWithTheHomesOwnField(t *testing.T) {
	store, home := labelsHome(t)
	library := projectlibrary.NewStore(store)
	page := workspacedashboard.HomePage{Limit: 25}
	tagsOf := func(labels workspacedashboard.HomeLabelsPage) map[string][]string {
		t.Helper()
		if !labels.Initialized || len(labels.Rows) != 2 {
			t.Fatalf("labels = %+v", labels)
		}
		tags := map[string][]string{}
		for _, row := range labels.Rows {
			if row.Name != row.ID || strings.ContainsAny(row.Group, `/\`) {
				t.Fatalf("row = %+v", row)
			}
			tags[row.ID] = row.Tags
		}
		return tags
	}

	var asked []projectlibrary.Scope
	reader := dashboardHomeReader{library: library, tagsField: func(scope projectlibrary.Scope) string {
		asked = append(asked, scope)
		return "tags"
	}}
	labels, err := reader.Labels(context.Background(), home, page)
	if err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(labels); !slices.Equal(got["slow"], []string{"hiphop", "melodic"}) || len(got["fast"]) != 0 {
		t.Fatalf("tags = %+v", got)
	}
	want := projectlibrary.Scope{OwnerUserID: "local", HomeID: home.ID, ProviderID: "dashboard-demo", ProgramID: "demo-home"}
	if len(asked) != 1 || asked[0] != want {
		t.Fatalf("the tags field was asked for %+v, want the Home's own scope once", asked)
	}
	// The same projects, in the same order, as the Projects read lists.
	projects, err := reader.Projects(context.Background(), home, page)
	if err != nil || len(projects.Projects) != len(labels.Rows) {
		t.Fatalf("projects = %+v, %v", projects, err)
	}
	for index, project := range projects.Projects {
		if project.ID != labels.Rows[index].ID {
			t.Fatalf("row %d: project %q, labels %q", index, project.ID, labels.Rows[index].ID)
		}
	}

	// A package with no tags field, and no package to ask: rows, no tags.
	for name, without := range map[string]dashboardHomeReader{
		"no field":   {library: library, tagsField: func(projectlibrary.Scope) string { return "" }},
		"no package": newDashboardHomeReader(library, nil),
	} {
		labels, err := without.Labels(context.Background(), home, page)
		if err != nil {
			t.Fatal(err)
		}
		if got := tagsOf(labels); len(got["slow"]) != 0 || len(got["fast"]) != 0 {
			t.Fatalf("%s: tags = %+v", name, got)
		}
	}
}

// HasProject is the test Ori's own screen for a project applies: the Home's
// library holds it. An id from nowhere, one that is not an id at all, a Home
// with no library yet and a reader with no library each hold nothing, and none
// of them is an error.
func TestDashboardHomeReaderHasOnlyTheProjectsTheHomeLists(t *testing.T) {
	store, home := labelsHome(t)
	reader := dashboardHomeReader{library: projectlibrary.NewStore(store)}
	for id, want := range map[string]bool{
		"slow": true, "fast": true,
		"forgotten": false, "": false, "../slow": false, "slow ": false, "Slow": false,
	} {
		found, err := reader.HasProject(context.Background(), home, id)
		if err != nil || found != want {
			t.Fatalf("HasProject(%q) = %v, %v; want %v", id, found, err, want)
		}
	}
	// A Home whose library has not been set up holds no project.
	bare := &workspace.Workspace{ID: "home-2", OwnerUserID: "local", Kind: "group"}
	bare.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"},
	})
	if found, err := reader.HasProject(context.Background(), bare, "slow"); err != nil || found {
		t.Fatalf("a Home with no library = %v, %v", found, err)
	}
	if found, err := (dashboardHomeReader{}).HasProject(context.Background(), home, "slow"); err != nil || found {
		t.Fatalf("a reader with no library = %v, %v", found, err)
	}
	// Looking a project up changes nothing.
	before, _ := store.Get(home.ID)
	if _, err := reader.HasProject(context.Background(), home, "slow"); err != nil {
		t.Fatal(err)
	}
	after, _ := store.Get(home.ID)
	if string(before.GetAssistantProgramState().ProjectLibrary) != string(after.GetAssistantProgramState().ProjectLibrary) {
		t.Fatal("looking a project up changed the library")
	}
}

// fakePackageWords answers as a Home's installed package would.
type fakePackageWords struct{ field string }

func (fakePackageWords) HomeSheet(projectlibrary.Scope) *homesheet.Declaration { return nil }
func (f fakePackageWords) HomeTagsField(projectlibrary.Scope) string           { return f.field }

// The reader the server installs asks the Home's package for its tags field:
// the session handler is that package's voice, and a page's tags depend on it.
func TestTheInstalledHomeReaderAsksThePackageForItsTagsField(t *testing.T) {
	var _ homePackageWords = (*sessionhttp.Handler)(nil)
	store, home := labelsHome(t)
	reader := newDashboardHomeReader(projectlibrary.NewStore(store), fakePackageWords{field: "tags"})
	if reader.sheet == nil || reader.tagsField == nil {
		t.Fatal("the reader was built without the package's sheet or tags field")
	}
	labels, err := reader.Labels(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || len(labels.Rows) != 2 {
		t.Fatalf("labels = %+v, %v", labels, err)
	}
	tagged := 0
	for _, row := range labels.Rows {
		tagged += len(row.Tags)
	}
	if tagged != 2 {
		t.Fatalf("the installed reader carried %d tags, want the song's two", tagged)
	}
	if bare := newDashboardHomeReader(nil, nil); bare.sheet != nil || bare.tagsField != nil {
		t.Fatal("a reader with no package to ask was given one")
	}
	// The limit a labels row is cut to is the library's own limit on a song.
	if workspacedashboard.MaxLabelTags != projectlibrary.MaxTags {
		t.Fatalf("a labels row carries %d tags, a song holds %d", workspacedashboard.MaxLabelTags, projectlibrary.MaxTags)
	}
}

// fakeFills is a Home's package that also answers how its filling stands.
type fakeFills struct {
	fakePackageWords
	glance projectlibrary.FillGlance
	asked  []projectlibrary.Scope
}

func (f *fakeFills) HomeFill(scope projectlibrary.Scope) projectlibrary.FillGlance {
	f.asked = append(f.asked, scope)
	return f.glance
}

// The filling's read is the fill runner's glance, through the session
// handler, copied field for field. A Home with no library, or a server with
// no one to ask, is quiet and asks nobody.
func TestTheHomeReaderAnswersTheFillingFromTheRunnersGlance(t *testing.T) {
	var _ homeFills = (*sessionhttp.Handler)(nil)
	_, home := labelsHome(t)
	fills := &fakeFills{glance: projectlibrary.FillGlance{State: projectlibrary.GlanceWaiting, Rows: 3,
		Last: &projectlibrary.FillGlanceLast{Rows: 4, Filled: 2, Empty: 1, Unread: 1}}}
	reader := newDashboardHomeReader(nil, fills)
	got, err := reader.Fill(context.Background(), home)
	want := workspacedashboard.HomeFill{State: workspacedashboard.FillStateWaiting, Rows: 3,
		Last: &workspacedashboard.HomeFillLast{Rows: 4, Filled: 2, Empty: 1, Unread: 1}}
	if err != nil || got.State != want.State || got.Rows != want.Rows || got.Last == nil || *got.Last != *want.Last {
		t.Fatalf("fill = %+v, %v", got, err)
	}
	if len(fills.asked) != 1 || fills.asked[0].HomeID != home.ID || fills.asked[0].OwnerUserID != home.OwnerUserID {
		t.Fatalf("asked for %+v", fills.asked)
	}
	fills.glance = projectlibrary.FillGlance{State: projectlibrary.GlanceNeedsOwner, Reason: projectlibrary.FillNoModel}
	if got, _ := reader.Fill(context.Background(), home); got.State != workspacedashboard.FillStateNeedsOwner || got.Reason != "no_model" || got.Last != nil {
		t.Fatalf("needs the owner = %+v", got)
	}
	quiet := workspacedashboard.HomeFill{State: workspacedashboard.FillStateNone}
	if got, err := newDashboardHomeReader(nil, fakePackageWords{}).Fill(context.Background(), home); err != nil || got != quiet {
		t.Fatalf("no one to ask = %+v, %v", got, err)
	}
	bare := &workspace.Workspace{ID: "home-2", OwnerUserID: "local", Kind: "group"}
	bare.SetAssistantProgramState(&workspace.AssistantProgramState{Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"}})
	fills.asked = nil
	if got, err := reader.Fill(context.Background(), bare); err != nil || got != quiet || len(fills.asked) != 0 {
		t.Fatalf("no library = %+v, %v, asked %d", got, err, len(fills.asked))
	}
	// The codes are the same words on both sides of the server.
	for glance, wire := range map[string]string{
		projectlibrary.GlanceNone: workspacedashboard.FillStateNone, projectlibrary.GlanceOffer: workspacedashboard.FillStateOffer,
		projectlibrary.GlanceWaiting: workspacedashboard.FillStateWaiting, projectlibrary.GlanceRunning: workspacedashboard.FillStateRunning,
		projectlibrary.GlanceNeedsOwner: workspacedashboard.FillStateNeedsOwner,
	} {
		if glance != wire {
			t.Errorf("state %q is sent as %q", glance, wire)
		}
	}
	reasons := []string{projectlibrary.FillNoModel, projectlibrary.FillNoAssistant, projectlibrary.FillAssistantMissing,
		projectlibrary.FillPluginUpdate, projectlibrary.FillPackageUpdate}
	if !slices.Equal(reasons, workspacedashboard.FillReasons()) {
		t.Fatalf("reasons %v are sent as %v", reasons, workspacedashboard.FillReasons())
	}
}

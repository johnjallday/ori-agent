package folderdigest

import (
	"slices"
	"testing"
)

const (
	musicBase    = "music-project-management"
	musicProgram = "music-producer-assistant"
)

// The table says, per file type, which app a Base's songs open in, with the
// identity and check macOS must confirm (open-in-live R1 to R4, R11).
func TestOpenAppForFileChoosesEachSongsAppByItsFileType(t *testing.T) {
	first, ok := OpenAppForFile(musicBase, musicProgram, "Song.RPP")
	if !ok || first.Name != "REAPER" || first.Format != "reaper" || first.Extension != ".rpp" ||
		first.BundleID != "com.cockos.reaper" || first.TeamID != "Y3T58622SG" ||
		first.Check != AppCheckFull || first.Copies != CopiesOne || !slices.Equal(first.Bundles, []string{"REAPER.app", "REAPER64.app"}) {
		t.Fatalf("the Base's first app changed: %+v", first)
	}
	live, ok := OpenAppForFile(musicBase, musicProgram, "Set.ALS")
	if !ok || live.Name != "Ableton Live" || live.Format != "ableton" || live.Extension != ".als" ||
		live.BundleID != "com.ableton.live" || live.TeamID != "MWR434WD94" ||
		live.Check != AppCheckProgram || live.Copies != CopiesNewest || !slices.Equal(live.Bundles, []string{"Ableton Live*.app"}) {
		t.Fatalf("Live's entry: %+v", live)
	}
	for _, file := range []string{"Song.logicx", "Beat.flp", "Session.ptx", ".", "", "Song.rpp.bak", "Set.als.asd", "Set"} {
		if a, ok := OpenAppForFile(musicBase, musicProgram, file); ok {
			t.Fatalf("%q opened in %+v", file, a)
		}
	}
	for _, scope := range [][2]string{{"other-provider", musicProgram}, {musicBase, "other-program"}, {"", ""}} {
		if a, ok := OpenAppForFile(scope[0], scope[1], "Set.als"); ok || BaseOpensSongs(scope[0], scope[1]) {
			t.Fatalf("another Base %v opened %+v", scope, a)
		}
	}
	if !BaseOpensSongs(musicBase, musicProgram) {
		t.Fatal("the music Base opens no songs")
	}
	live.Bundles[0] = "Other.app"
	if again, _ := OpenAppForFile(musicBase, musicProgram, "Set.als"); again.Bundles[0] != "Ableton Live*.app" {
		t.Fatal("a caller changed the table's folder names")
	}
}

// Live's entry unlocks the open and nothing else (R5): every other lookup
// still answers with the Base's first app only, as before this entry.
func TestAnOpenEntryUnlocksNothingElse(t *testing.T) {
	home, ok := ProjectAppForHome(musicBase, musicProgram)
	if !ok || home.Name != "REAPER" {
		t.Fatalf("the Base's reader app: %+v %v", home, ok)
	}
	if IsTargetedProjectFile("Set.als") || !IsTargetedProjectFile("Song.rpp") {
		t.Fatal("which attachments are stamped changed")
	}
	if home.AcceptsFile("Set.als") {
		t.Fatal("the reader app accepts a set")
	}
	for _, row := range capabilityRows {
		for _, tool := range row.Tools {
			if tool.open != (openPolicy{}) && tool.resume != (resumePolicy{}) {
				t.Fatalf("%s carries both an open and a reader policy", tool.ToolName)
			}
		}
	}
}

func TestOpenAppSelectionRefusesAmbiguityAndIncompletePolicies(t *testing.T) {
	policy := openPolicy{HomePluginID: "art-home", ProgramID: "portfolio", BundleID: "example.sketch", TeamID: "TESTTEAM01", Check: AppCheckProgram, Copies: CopiesNewest}
	row := func(p openPolicy) CapabilityRow {
		return CapabilityRow{
			Markers: []Marker{{Kind: MarkerGlob, Name: "*.draw", ProjectFormat: "drawing"}},
			Tools:   []Tool{{Match: ToolByExtension, Value: ".draw", ToolName: "Sketch Fixture", AppBundles: []string{"Sketch*.app"}, open: p}},
		}
	}
	match := func(rows ...CapabilityRow) []openEntry {
		var found []openEntry
		for _, entry := range openApps(rows) {
			if entry.HomePluginID == "art-home" && entry.ProgramID == "portfolio" && entry.app.AcceptsFile("Ink.DRAW") {
				found = append(found, entry)
			}
		}
		return found
	}
	if got := match(row(policy)); len(got) != 1 || got[0].app.Format != "drawing" || got[0].app.Check != AppCheckProgram || got[0].app.Copies != CopiesNewest {
		t.Fatalf("another app could not use the same path: %+v", got)
	}
	if got := match(row(policy), row(policy)); len(got) != 2 {
		t.Fatal("two entries for one file type were merged")
	}
	for name, broken := range map[string]openPolicy{
		"no Base":              {ProgramID: "portfolio", BundleID: "example.sketch", TeamID: "TESTTEAM01"},
		"a requirement":        {HomePluginID: "art-home", ProgramID: "portfolio", BundleID: `example" or anchor apple`, TeamID: "TESTTEAM01"},
		"a short team":         {HomePluginID: "art-home", ProgramID: "portfolio", BundleID: "example.sketch", TeamID: "TEAM"},
		"an unknown check":     {HomePluginID: "art-home", ProgramID: "portfolio", BundleID: "example.sketch", TeamID: "TESTTEAM01", Check: "none"},
		"an unknown copy rule": {HomePluginID: "art-home", ProgramID: "portfolio", BundleID: "example.sketch", TeamID: "TESTTEAM01", Copies: "any"},
	} {
		if got := match(row(broken)); len(got) != 0 {
			t.Fatalf("%s was accepted: %+v", name, got)
		}
	}
	both := row(policy)
	both.Tools[0].resume = resumePolicy{HomePluginID: "art-home", ProgramID: "portfolio", ManagerRole: "curator", HomeSince: "1.0.0", ReaderPluginID: "sketch-plugin", ServiceID: "sketch-reader", ProjectRole: "illustrator", ReaderSince: "1.1.0", BlueprintSince: 2, BundleID: "example.sketch", TeamID: "TESTTEAM01"}
	if got := match(both); len(got) != 0 {
		t.Fatal("a tool with both policies opened")
	}
	folder := row(policy)
	folder.Markers[0].ProjectBundle = true
	if got := match(folder); len(got) != 0 {
		t.Fatal("a project folder type opened in an app")
	}
	noFolders := row(policy)
	noFolders.Tools[0].AppBundles = nil
	if got := match(noFolders); len(got) != 0 {
		t.Fatal("an app with no folder names opened")
	}
}

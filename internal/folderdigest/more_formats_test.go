package folderdigest

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

// The one backup-folder rule, from the table (fl-studio-pro-tools-songs 14 to
// 16): the app's folder name, its project files inside, and where it sits.
func TestIsBackupFolder_TheTableNamesEachAppsBackupFolder(t *testing.T) {
	held := func(formats ...string) map[string]bool {
		out := map[string]bool{}
		for _, format := range formats {
			out[format] = true
		}
		return out
	}
	for _, tc := range []struct {
		name         string
		folder       string
		held, parent map[string]bool
		backup       bool
	}{
		{"Live's backup inside a Live song folder", "Backup", held("ableton"), held("ableton"), true},
		{"any case", "BACKUP", held("ableton"), held("ableton", "reaper"), true},
		{"Live sets in a Backup beside the songs", "Backup", held("ableton"), nil, false},
		{"Live's name with another app's projects", "Backup", held("reaper"), held("ableton"), false},
		{"a Backup with no project file", "Backup", nil, held("ableton"), false},
		{"Pro Tools' backups inside a session folder", "Session File Backups", held("pro-tools"), held("pro-tools"), true},
		{"Pro Tools' name beside the sessions", "Session File Backups", held("pro-tools"), nil, false},
		{"Pro Tools' name inside a Live song folder", "Session File Backups", held("pro-tools"), held("ableton"), false},
		{"FL Studio's backup beside the songs", "Backup", held("fl-studio"), nil, true},
		{"FL Studio's backup inside a song folder", "Backup", held("fl-studio"), held("fl-studio"), true},
		{"FL Studio's backup with a set saved in it too", "Backup", held("fl-studio", "ableton"), nil, true},
		{"FL Studio projects in another name", "Backups", held("fl-studio"), nil, false},
		{"REAPER has no backup folder", "Backup", held("reaper"), held("reaper"), false},
	} {
		if got := IsBackupFolder(tc.folder, tc.held, tc.parent); got != tc.backup {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.backup)
		}
	}
}

// The first look agrees with the Base's scans, also on the count that decides
// the Set up Base card: FL Studio's backup beside four songs is no fifth.
func TestScan_BackupFoldersAreNoProjectsInTheFirstLook(t *testing.T) {
	write := func(root string, files ...string) {
		for _, file := range files {
			path := filepath.Join(root, filepath.FromSlash(file))
			if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("never read"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	now := time.Now()
	projects := t.TempDir()
	write(projects, "A/A.flp", "B/B.flp", "C/C.flp", "D/D.flp", "Backup/A (autosave).flp", "Backup/B (autosave).flp")
	result, err := Scan(projects, Options{})
	if err != nil {
		t.Fatal(err)
	}
	for _, candidate := range result.Subfolders() {
		if candidate.Name == "Backup" && (!candidate.Backup || IsProject(candidate, now)) {
			t.Fatalf("FL Studio's backup folder is a project: %+v", candidate)
		}
	}
	if portfolio := Decide(result, now).Portfolio; portfolio != nil {
		t.Fatalf("four songs and a backup folder make a Base: %+v", portfolio)
	}
	write(projects, "E/E.flp")
	if result, err = Scan(projects, Options{}); err != nil {
		t.Fatal(err)
	}
	if portfolio := Decide(result, now).Portfolio; portfolio == nil || portfolio.Projects != 5 {
		t.Fatalf("five songs: %+v", portfolio)
	}

	song := t.TempDir()
	write(song, "Song.als", "Backup/Song [2026-12-01 101010].als", "Backup/Song [2026-12-02 101010].als")
	if result, err = Scan(song, Options{}); err != nil {
		t.Fatal(err)
	}
	verdict := Decide(result, now)
	if verdict.Kind != KindProject || len(verdict.Projects) != 1 || !verdict.Projects[0].IsRoot {
		t.Fatalf("a Live song folder with its backups: %+v", verdict)
	}
}

// FL Studio projects and Pro Tools sessions are two more formats of the host
// table, after the three a Base already listed, with the table's words and
// nothing else: no reviewed integration, no app Ori opens, no app it reports
// as installed (fl-studio-pro-tools-songs requirements 1, 2, 4 to 6, 11, 13).
func TestTable_FLStudioAndProToolsAreTheLastTwoFormats(t *testing.T) {
	var formats []string
	for _, option := range ProjectFormatOptions() {
		formats = append(formats, option.ID)
	}
	if want := []string{"reaper", "logic", "ableton", "fl-studio", "pro-tools"}; !slices.Equal(formats, want) {
		t.Fatalf("formats in table order: %v, want %v", formats, want)
	}
	for _, tc := range []struct {
		format, label, app, fileType, tool string
	}{
		{"fl-studio", "FL Studio project", "FL Studio", ".flp", "fl-studio"},
		{"pro-tools", "Pro Tools session", "Pro Tools", ".ptx", "pro-tools"},
	} {
		if got := ProjectFormatLabel(tc.format); got != tc.label {
			t.Errorf("%s label %q, want %q", tc.format, got, tc.label)
		}
		if got := ProjectFormatAppName(tc.format); got != tc.app {
			t.Errorf("%s app %q, want %q", tc.format, got, tc.app)
		}
		if fileType, bundle, ok := ProjectFormatFileType(tc.format); !ok || bundle || fileType != tc.fileType {
			t.Errorf("%s file type %q bundle=%v ok=%v", tc.format, fileType, bundle, ok)
		}
		if got := ToolNameForFileType(tc.fileType); got != tc.app {
			t.Errorf("%s names %q", tc.fileType, got)
		}
		if got := ProjectFormatForTool(tc.tool); got != tc.format {
			t.Errorf("tool %s format %q", tc.tool, got)
		}
		if key, ok := IntegrationKeyForProjectFormat(tc.format); ok || key != "" {
			t.Errorf("%s offered integration %q", tc.format, key)
		}
		if shape := ShapeForExtension(tc.fileType); shape != ShapeAudio {
			t.Errorf("%s shape %q", tc.fileType, shape)
		}
		tool, ok := ToolByID(tc.tool)
		if !ok || len(tool.AppBundles) != 0 || len(tool.AppNames) != 0 || tool.open != (openPolicy{}) || tool.resume != (resumePolicy{}) {
			t.Errorf("tool %s carries an app folder, an app name or a policy: %+v", tc.tool, tool)
		}
	}
	for _, name := range []string{"Session.ptf", "Session.pts", "Beat.flp.bak"} {
		if m, ok := MatchMarker(name, false); ok {
			t.Errorf("%s matched %+v", name, m)
		}
	}
	for _, name := range []string{"Beat.flp", "Session.ptx"} {
		if m, ok := MatchMarker(name, true); ok {
			t.Errorf("a folder named %s matched %+v", name, m)
		}
	}
	for _, tool := range InstallableTools() {
		if tool.ToolID == "fl-studio" || tool.ToolID == "pro-tools" {
			t.Fatalf("%s can be reported as installed", tool.ToolID)
		}
	}
	if ReviewedAppName() != "REAPER" {
		t.Fatalf("the reviewed app changed: %q", ReviewedAppName())
	}
}

// The first look takes an FL Studio or a Pro Tools folder as one project of
// the audio shape, as it takes a Live folder.
func TestScan_FLStudioAndProToolsFoldersAreProjects(t *testing.T) {
	root := t.TempDir()
	for _, file := range []string{"Beat/Beat.flp", "Beat/Beat v2.flp", "Session/Session.ptx", "Old/Session.ptf"} {
		path := filepath.Join(root, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("never read"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	result, err := Scan(root, Options{})
	if err != nil {
		t.Fatal(err)
	}
	formats := map[string]string{}
	for _, candidate := range result.Subfolders() {
		if candidate.Marker != nil {
			formats[candidate.Name] = candidate.Marker.ProjectFormat
		}
		if candidate.Projects() != 1 {
			t.Fatalf("%s counts %d projects", candidate.Name, candidate.Projects())
		}
	}
	if formats["Beat"] != "fl-studio" || formats["Session"] != "pro-tools" || formats["Old"] != "" {
		t.Fatalf("first-look formats: %v", formats)
	}
}

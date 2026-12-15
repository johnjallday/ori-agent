package folderdigest

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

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

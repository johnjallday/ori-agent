package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// scanFixture is Quick setup over a synthetic home. A path that ends in "/" is
// a folder.
func scanFixture(t *testing.T, paths ...string) (*Handler, string) {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	home := canonicalAnchorTestDir(t)
	t.Setenv("HOME", home)
	t.Setenv("ORI_DATA_DIR", canonicalAnchorTestDir(t))
	t.Setenv("ORI_APPLICATIONS_DIR", canonicalAnchorTestDir(t))
	for _, path := range append([]string{"Documents/", "Downloads/", "Desktop/"}, paths...) {
		full := filepath.Join(home, path)
		dir := filepath.Dir(full)
		if strings.HasSuffix(path, "/") {
			dir = full
		}
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if dir != full {
			if err := os.WriteFile(full, nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	names := map[string]string{"documents": "Documents", "downloads": "Downloads", "desktop": "Desktop"}
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{
		Store:           folderagent.NewStore(h.workspaceStore.GetFolderPath),
		HomeRoot:        func() (string, error) { return home, nil },
		KnownFolderRoot: func(key string) (string, error) { return filepath.EvalSymlinks(filepath.Join(home, names[key])) },
		ActiveHQ: func(_ context.Context, owner string) string {
			if owner == userprofile.LocalUserID {
				return "hq"
			}
			return ""
		},
	}))
	return h, home
}

type scanAnswer struct {
	Folders []everydayFolder
	Scan    everydayScan
	Failed  bool
}

func readScan(t *testing.T, body *bytes.Buffer) scanAnswer {
	t.Helper()
	var last scanAnswer
	dec := json.NewDecoder(body)
	for dec.More() {
		last = scanAnswer{}
		if err := dec.Decode(&last); err != nil {
			t.Fatal(err)
		}
	}
	return last
}

func everydayLookAcross(t *testing.T, h *Handler) scanAnswer {
	t.Helper()
	w := everydayPost(h, `{"hq":"hq","action":"scan"}`)
	answer := readScan(t, w.Body)
	if w.Code != 200 || answer.Failed || len(answer.Folders) < 3 || answer.Scan.Token == "" {
		t.Fatalf("scan: %d %+v", w.Code, answer)
	}
	return answer
}

func (a scanAnswer) row(t *testing.T, name string) everydayFolder {
	t.Helper()
	return rowNamed(t, a.Folders, name)
}

func rowNamed(t *testing.T, rows []everydayFolder, name string) everydayFolder {
	t.Helper()
	for _, row := range rows {
		if row.Name == name || row.Key == name {
			return row
		}
	}
	t.Fatalf("no row %q in %+v", name, rows)
	return everydayFolder{}
}

func addFound(t *testing.T, h *Handler, token string, rows ...everydayFolder) []everydayFolder {
	t.Helper()
	selected := map[string]string{}
	for _, row := range rows {
		selected[row.Key] = row.Review
	}
	body, err := json.Marshal(everydayRequest{HQ: "hq", Action: "setup", Selected: selected, Scan: token})
	if err != nil {
		t.Fatal(err)
	}
	w := everydayPost(h, string(body))
	var result struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatalf("setup: %d %s", w.Code, w.Body)
	}
	return result.Folders
}

func workspaceCount(t *testing.T, h *Handler) int {
	t.Helper()
	ids, err := h.workspaceStore.List()
	if err != nil {
		t.Fatal(err)
	}
	return len(ids)
}

func TestEverydayScanListsWhatItFoundAndCreatesNothing(t *testing.T) {
	h, home := scanFixture(t, "Music/a.rpp", "Music/b.rpp", "Notes/.obsidian/", "Code/api/go.mod", "Taxes 2025/x.pdf", "junk/x", "Documents/Songs/c.rpp", "Library/x", "<b>odd/go.mod")
	// The host's own Workspace Directory is not a place, whatever it is called.
	if err := os.MkdirAll(filepath.Join(home, "Ori Workspaces", "x"), 0o750); err != nil {
		t.Fatal(err)
	}
	before := len(h.agentStore.ListAgents())
	got := everydayLookAcross(t, h)
	if len(got.Scan.Hints) < 3 || got.Scan.Hints[0].Evidence != "I found 3 REAPER projects." {
		t.Fatalf("unexpected workspace hints: %+v", got.Scan.Hints)
	}
	for i, key := range everydayKeys {
		if got.Folders[i].Key != key || got.Folders[i].Review == "" {
			t.Fatalf("the three come first: %+v", got.Folders[i])
		}
	}
	for name, want := range map[string]string{"Music": "2 REAPER projects", "Notes": "1 Obsidian vault", "Code": "1 software project", "Songs": "1 REAPER project", "documents": "1 REAPER project", "<b>odd": "1 software project"} {
		row := got.row(t, name)
		if row.Holds != want || row.Review == "" || row.Problem != "" {
			t.Errorf("%s: %+v", name, row)
		}
	}
	if len(got.Folders) != 8 || got.Scan.Nothing != 2 || !slices.Contains(got.Scan.LeftOut, "Library") {
		t.Fatalf("rows %d, scan %+v", len(got.Folders), got.Scan)
	}
	if last := got.Folders[len(got.Folders)-1]; last.Name != "Songs" || !last.Ticked {
		t.Errorf("a place in the home folder comes first: %+v", last)
	}
	if workspaceCount(t, h) != 0 || len(h.agentStore.ListAgents()) != before {
		t.Fatal("a scan created something")
	}
	// The review is what it was: the three, and nothing a scan saw.
	for _, row := range everydayReview(t, h) {
		if row.Holds != "" || row.Note != "" || row.Name != "" {
			t.Fatalf("review: %+v", row)
		}
	}
}

func TestEverydayScanRecommendsFiveAndNeverDownloads(t *testing.T) {
	h, _ := scanFixture(t, "A/go.mod", "B/go.mod", "C/go.mod", "D/go.mod", "Downloads/Unpacked/go.mod")
	got := everydayLookAcross(t, h)
	if got.row(t, "Unpacked").Ticked || !got.row(t, "D").Ticked {
		t.Fatalf("ticks: %+v", got.Folders)
	}
	h, _ = scanFixture(t, "A/go.mod", "B/go.mod", "C/go.mod", "D/go.mod", "E/go.mod", "F/go.mod", "G/go.mod")
	ticked := func(a scanAnswer) (names []string) {
		for _, row := range a.Folders {
			if row.Ticked {
				names = append(names, row.Name)
			}
		}
		return names
	}
	first := ticked(everydayLookAcross(t, h))
	if len(first) != 5 || !slices.Equal(first, ticked(everydayLookAcross(t, h))) {
		t.Fatalf("recommended %v", first)
	}
}

// A tick goes to a place that can take it, and neither a refused nor a connected
// place is crowded off the list.
func TestEverydayScanRecommendsAndCutsAmongPlacesThatCanBeAdded(t *testing.T) {
	paths := []string{"Blocked/go.mod", "Blocked/workspace.json", "Locked/x"}
	for i := range everydayFound + 3 {
		paths = append(paths, fmt.Sprintf("Code %02d/go.mod", i))
	}
	h, home := scanFixture(t, paths...)
	// The oldest comes last in the ranking, and has a workspace.
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(filepath.Join(home, "Code 00", "go.mod"), old, old); err != nil {
		t.Fatal(err)
	}
	soon := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(home, "Blocked", "go.mod"), soon, soon); err != nil {
		t.Fatal(err)
	}
	created, err := h.CreateFolderAgentWorkspace(t.Context(), FolderAgentWorkspaceRequest{Name: "Old", AnchorPath: filepath.Join(home, "Code 00"), AgentName: "Old lead"})
	if err != nil {
		t.Fatal(err)
	}
	if os.Getuid() != 0 {
		if err := os.Chmod(filepath.Join(home, "Locked"), 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(filepath.Join(home, "Locked"), 0o700) })
	}
	got := everydayLookAcross(t, h)
	count := func() (free int, ticked []everydayFolder) {
		for _, row := range got.Folders[3:] {
			if row.Review != "" {
				free++
			}
			if row.Ticked {
				ticked = append(ticked, row)
			}
		}
		return free, ticked
	}
	free, ticked := count()
	if free != everydayFound || got.Scan.More != 2 || len(ticked) != everydayTicked {
		t.Fatalf("free %d, more %d, ticked %d", free, got.Scan.More, len(ticked))
	}
	if got.row(t, "Code 00").WorkspaceID != created.ID || got.row(t, "Blocked").Ticked {
		t.Fatalf("connected or blocked: %+v %+v", got.row(t, "Code 00"), got.row(t, "Blocked"))
	}
	if os.Getuid() != 0 && got.row(t, "Locked").Problem == "" {
		t.Fatal("the refused folder has no guidance")
	}
	// The next look recommends the next five, not the ones already added.
	addFound(t, h, got.Scan.Token, ticked...)
	got = everydayLookAcross(t, h)
	if _, again := count(); len(again) != everydayTicked || again[0].WorkspaceID != "" {
		t.Fatalf("recommended after the adds: %+v", again)
	}
}

func TestEverydayFoundPlaceReplacedDuringTheScan(t *testing.T) {
	h, home := scanFixture(t, "Code/go.mod")
	h.surveyHome = func(ctx context.Context, root string, opts folderdigest.SurveyOptions) (folderdigest.Survey, error) {
		survey, err := folderdigest.SurveyHome(ctx, root, opts)
		path := filepath.Join(home, "Code")
		if renameErr := errors.Join(os.Rename(path, path+"-old"), os.Mkdir(path, 0o750)); renameErr != nil {
			t.Error(renameErr)
		}
		return survey, err
	}
	got := everydayLookAcross(t, h)
	row := got.row(t, "Code")
	if row.Review != "" || row.Ticked || !strings.Contains(row.Problem, "moved or changed") {
		t.Fatalf("the replacement stands for the folder that was read: %+v", row)
	}
}

func TestEverydayFoundPlaceInAGroupIsStillConnected(t *testing.T) {
	h, _ := scanFixture(t, "Music/a.rpp")
	got := everydayLookAcross(t, h)
	added := rowNamed(t, addFound(t, h, got.Scan.Token, got.row(t, "Music")), "Music")
	group, err := h.createFromTemplate(t.Context(), createWorkspaceRequest{Kind: "group", Name: "Band", UnstaffedGroup: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.anchorStore().Update(added.WorkspaceID, func(ws *workspace.Workspace) error { ws.ParentID = group; return nil }); err != nil {
		t.Fatal(err)
	}
	if ws, err := h.workspaceStore.Get(added.WorkspaceID); err != nil || ws.ParentID != group {
		t.Fatalf("not in the group: %v", err)
	}
	if row := everydayLookAcross(t, h).row(t, "Music"); row.WorkspaceID != added.WorkspaceID || row.Problem != "" || row.Review != "" {
		t.Fatalf("grouped: %+v", row)
	}
}

func TestEverydayScanSaysWhenAStopCanReachIt(t *testing.T) {
	h, _ := scanFixture(t)
	first, _, _ := strings.Cut(everydayPost(h, `{"hq":"hq","action":"scan"}`).Body.String(), "\n")
	if first != `{"started":true}` {
		t.Fatalf("first line: %s", first)
	}
}

func TestEverydayFoundPlaceIsAddedAsAnEverydayFolderIs(t *testing.T) {
	h, home := scanFixture(t, "Music/a.rpp", "Documents/Songs/b.rpp", "Taxes 2025/x")
	agents := len(h.agentStore.ListAgents())
	got := everydayLookAcross(t, h)
	music, songs, documents := got.row(t, "Music"), got.row(t, "Songs"), got.Folders[0]
	rows := addFound(t, h, got.Scan.Token, music, songs, documents)
	if workspaceCount(t, h) != 3 || len(h.agentStore.ListAgents()) != agents {
		t.Fatalf("added %d workspaces, agents %v", workspaceCount(t, h), h.agentStore.ListAgents())
	}
	for _, name := range []string{"Music", "Songs", "documents"} {
		row := rowNamed(t, rows, name)
		if !row.Added || row.Problem != "" {
			t.Fatalf("%s: %+v", name, row)
		}
		for _, store := range []interface {
			Get(string) (*workspace.Workspace, error)
		}{h.workspaceStore, h.anchorStore()} {
			ws, err := store.Get(row.WorkspaceID)
			if err != nil {
				t.Fatal(err)
			}
			if !ws.IsAnchored() || ws.EntryAgentName() != "" || len(ws.AgentInstances) != 0 || len(ws.Tasks) != 0 ||
				len(ws.MCPBindings) != 1 || ws.MCPBindings[0].Enabled || !ws.MCPBindings[0].ExplicitAccess || !h.NeedsManagerSetup(ws) {
				t.Fatalf("%s is set up differently: %+v", name, ws)
			}
			if ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID()); err != nil || ref.Path != row.Path {
				t.Fatalf("%s is not on its own folder: %v", name, err)
			}
		}
	}
	added := rowNamed(t, rows, "Music")
	if added.HireReview == "" || added.LookReview != "" {
		t.Fatalf("no open role, or a look before a manager: %+v", added)
	}
	if ws, err := h.workspaceStore.Get(added.WorkspaceID); err != nil || ws.Name != "Music" {
		t.Fatalf("name: %v", err)
	}
	// A lost response, sent again.
	if again := rowNamed(t, addFound(t, h, got.Scan.Token, music), "Music"); again.WorkspaceID != added.WorkspaceID || !again.Added || workspaceCount(t, h) != 3 {
		t.Fatalf("retry added twice: %+v", again)
	}
	// Another scan, and one after a restart.
	for range 2 {
		next := everydayLookAcross(t, h).row(t, "Music")
		if next.Key != music.Key || next.WorkspaceID != added.WorkspaceID || next.Review != "" || next.Problem != "" || next.HireReview != added.HireReview {
			t.Fatalf("not already connected: %+v", next)
		}
		h.everydayScans = everydayScans{}
	}
	if entries, err := os.ReadDir(filepath.Join(home, "Music")); err != nil || len(entries) != 1 {
		t.Fatal("the folder was written to")
	}
}

func TestEverydayFoundPlaceTakesANumberedName(t *testing.T) {
	long := strings.Repeat("long name ", 20) + "end"
	h, _ := scanFixture(t, "Songs/a.rpp", "Documents/Songs/b.rpp", long+"/go.mod", "음악/go.mod")
	got := everydayLookAcross(t, h)
	names := map[string]bool{}
	for _, row := range addFound(t, h, got.Scan.Token, got.Folders[3:]...)[3:] {
		if !row.Added {
			t.Fatalf("not added: %+v", row)
		}
		ws, err := h.workspaceStore.Get(row.WorkspaceID)
		if err != nil {
			t.Fatal(err)
		}
		names[ws.Name] = true
	}
	if len(names) != 4 || !names["Songs"] || !names["Songs 2"] {
		t.Fatalf("names: %v", names)
	}
}

func TestEverydayFoundPlaceNeedsTheResultItCameFrom(t *testing.T) {
	h, home := scanFixture(t, "Music/a.rpp")
	first := everydayLookAcross(t, h)
	music := first.row(t, "Music")
	refused := func(what string, rows []everydayFolder) {
		t.Helper()
		row := rowNamed(t, rows, music.Key)
		if row.WorkspaceID != "" || !strings.Contains(row.Problem, "Look again") || row.Path != "" || workspaceCount(t, h) != 0 {
			t.Fatalf("%s: %+v", what, row)
		}
	}
	refused("no result named", addFound(t, h, "", music))
	refused("an invented result", addFound(t, h, "invented", music))
	second := everydayLookAcross(t, h)
	if again := second.row(t, "Music"); again.Key != music.Key || again.Review != music.Review {
		t.Fatal("the same folder has another key or review")
	}
	refused("the result before Look again", addFound(t, h, first.Scan.Token, music))
	h.everydayScans = everydayScans{}
	refused("a result from before a restart", addFound(t, h, second.Scan.Token, music))

	third := everydayLookAcross(t, h)
	invented := everydayFolder{Key: "found-" + strings.Repeat("0", 24), Review: music.Review}
	if row := rowNamed(t, addFound(t, h, third.Scan.Token, invented), invented.Key); row.Problem == "" || workspaceCount(t, h) != 0 {
		t.Fatalf("an invented key: %+v", row)
	}
	wrong := music
	wrong.Review = strings.Repeat("a", 64)
	if row := rowNamed(t, addFound(t, h, third.Scan.Token, wrong), music.Key); row.Problem == "" || workspaceCount(t, h) != 0 {
		t.Fatalf("a wrong review: %+v", row)
	}
	for _, body := range []string{
		`{"hq":"hq","action":"setup","scan":"` + third.Scan.Token + `","selected":{"` + filepath.Join(home, "Music") + `":"` + music.Review + `"}}`,
		`{"hq":"hq","action":"scan","path":"` + home + `"}`,
		`{"hq":"hq","action":"scan","scan":"x"}`,
		`{"hq":"hq","action":"scan","selected":{"documents":"` + music.Review + `"}}`,
		`{"hq":"other","action":"scan"}`,
		`{"hq":"other","action":"stop"}`,
	} {
		if everydayPost(h, body).Code < 400 {
			t.Errorf("accepted %s", body)
		}
	}
	// A hire for a place that was found and never added names no workspace.
	agents := len(h.agentStore.ListAgents())
	w := everydayPost(h, `{"hq":"hq","action":"hire","hires":{"`+music.Key+`":{"workspace_id":"x","review":"`+music.Review+`","name":"A"}}}`)
	var hired struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &hired) != nil {
		t.Fatalf("hire: %d %s", w.Code, w.Body)
	}
	if row := rowNamed(t, hired.Folders, music.Key); row.HireProblem == "" || row.Manager != "" || len(h.agentStore.ListAgents()) != agents || workspaceCount(t, h) != 0 {
		t.Fatalf("hired for a place with no workspace: %+v", row)
	}
}

func TestEverydayFoundPlaceReplacedBeforeOrDuringTheAdd(t *testing.T) {
	for _, late := range []bool{false, true} {
		h, home := scanFixture(t, "Music/a.rpp", "Code/go.mod")
		got := everydayLookAcross(t, h)
		change := func() {
			path := filepath.Join(home, "Music")
			if err := os.Rename(path, path+"-old"); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if err := os.MkdirAll(path, 0o750); err != nil {
				t.Fatal(err)
			}
		}
		rows := []everydayFolder{got.row(t, "Music")}
		if late {
			h.store = anchorChangedOnCreateStore{HybridStore: h.store, afterCreate: change}
		} else {
			change()
			rows = append(rows, got.row(t, "Code"))
		}
		result := addFound(t, h, got.Scan.Token, rows...)
		if row := rowNamed(t, result, rows[0].Key); row.WorkspaceID != "" || row.Problem == "" {
			t.Fatalf("late %v: accepted a replacement: %+v", late, row)
		}
		if !late && !rowNamed(t, result, "Code").Added {
			t.Fatal("the other ticked row was not added")
		}
		if late && workspaceCount(t, h) != 0 {
			t.Fatal("kept a workspace on the changed folder")
		}
	}
	// Gone, and turned into a link to the same directory.
	h, home := scanFixture(t, "Music/a.rpp", "Code/go.mod")
	got := everydayLookAcross(t, h)
	music := filepath.Join(home, "Music")
	if err := os.Rename(music, music+"-moved"); err != nil {
		t.Fatal(err)
	}
	if row := rowNamed(t, addFound(t, h, got.Scan.Token, got.row(t, "Music")), got.row(t, "Music").Key); row.WorkspaceID != "" || !strings.Contains(row.Problem, "Look again") {
		t.Fatalf("missing: %+v", row)
	}
	if err := os.Symlink(music+"-moved", music); err != nil {
		t.Fatal(err)
	}
	if row := rowNamed(t, addFound(t, h, got.Scan.Token, got.row(t, "Music")), got.row(t, "Music").Key); row.WorkspaceID != "" || row.Problem == "" {
		t.Fatalf("a link: %+v", row)
	}
}

func TestEverydayFoundPlaceKeepsTheChoosersRules(t *testing.T) {
	h, home := scanFixture(t, "Music/a.rpp", "Portable/go.mod", "Portable/workspace.json", "Holds/go.mod", "Foreign/go.mod")
	created, err := h.CreateFolderAgentWorkspace(t.Context(), FolderAgentWorkspaceRequest{Name: "Studio", AnchorPath: filepath.Join(home, "Music"), AgentName: "My producer"})
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := h.CreateFolderAgentWorkspace(t.Context(), FolderAgentWorkspaceRequest{Name: "Theirs", AnchorPath: filepath.Join(home, "Foreign"), AgentName: "Their agent"})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.workspaceStore.Update(foreign.ID, func(ws *workspace.Workspace) error { ws.OwnerUserID = "other"; return nil }); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORI_DATA_DIR", filepath.Join(home, "Holds", "data"))
	got := everydayLookAcross(t, h)
	if row := got.row(t, "Music"); row.WorkspaceID != created.ID || row.Review != "" || row.Problem != "" {
		t.Errorf("a folder that has a workspace: %+v", row)
	}
	for _, name := range []string{"Portable", "Holds", "Foreign"} {
		if row := got.row(t, name); row.Problem == "" || row.Review != "" || row.WorkspaceID != "" {
			t.Errorf("%s: %+v", name, row)
		}
	}
}

func TestEverydayScanRefusedFoldersSaySo(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root ignores folder modes")
	}
	h, home := scanFixture(t, "Locked/a.rpp")
	for _, name := range []string{"Desktop", "Locked"} {
		path := filepath.Join(home, name)
		if err := os.Chmod(path, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(path, 0o700) })
	}
	got := everydayLookAcross(t, h)
	for _, name := range []string{"desktop", "Locked"} {
		row := got.row(t, name)
		if !strings.Contains(row.Problem, "does not have permission to read") || row.Review != "" || row.Note != "" || row.Ticked {
			t.Errorf("%s: %+v", name, row)
		}
	}
	if !slices.ContainsFunc(got.Scan.LeftOut, func(s string) bool { return strings.HasPrefix(s, "2 folders") && strings.HasSuffix(s, "refused") }) {
		t.Errorf("left out: %v", got.Scan.LeftOut)
	}
	for _, name := range []string{"Desktop", "Locked"} {
		if err := os.Chmod(filepath.Join(home, name), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	got = everydayLookAcross(t, h)
	if row := got.row(t, "Locked"); row.Review == "" || row.Holds != "1 REAPER project" || got.Folders[2].Note != "Nothing in it yet." {
		t.Errorf("allowed again: %+v", row)
	}
}

// heldSurvey runs the real survey once released, or ends when it is cancelled.
func heldSurvey(started chan<- struct{}, release <-chan struct{}) surveyFunc {
	return func(ctx context.Context, home string, opts folderdigest.SurveyOptions) (folderdigest.Survey, error) {
		started <- struct{}{}
		select {
		case <-release:
		case <-ctx.Done():
		}
		return folderdigest.SurveyHome(ctx, home, opts)
	}
}

func scanInBackground(h *Handler) <-chan *httptest.ResponseRecorder {
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- everydayPost(h, `{"hq":"hq","action":"scan"}`) }()
	return done
}

func waitFor[T any](t *testing.T, what string, ch <-chan T) T {
	t.Helper()
	select {
	case got := <-ch:
		return got
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out: %s", what)
		panic("unreachable")
	}
}

func TestEverydayScanHoldsUpNothingAndCanBeStopped(t *testing.T) {
	h, _ := scanFixture(t, "Music/a.rpp")
	started := make(chan struct{}, 4)
	h.surveyHome = heldSurvey(started, nil)
	done := scanInBackground(h)
	waitFor(t, "scan start", started)

	// Quick setup's other requests go through while it runs.
	added := make(chan []everydayFolder, 1)
	review := everydayReview(t, h)[0].Review
	go func() { added <- everydaySetup(t, h, map[string]string{"documents": review}) }()
	if rows := waitFor(t, "a setup during the scan", added); !rows[0].Added {
		t.Fatalf("setup: %+v", rows[0])
	}
	if w := everydayPost(h, `{"hq":"hq","action":"stop"}`); w.Code != 204 {
		t.Fatalf("stop: %d", w.Code)
	}
	answer := readScan(t, waitFor(t, "the stopped scan", done).Body)
	if answer.Scan.End != "stopped" || answer.Scan.Nothing != 0 || len(answer.Folders) != 3 || answer.Folders[0].WorkspaceID == "" {
		t.Fatalf("stopped before anything was found: %+v", answer)
	}
}

func TestEverydayScanIsReplacedNeverStacked(t *testing.T) {
	h, _ := scanFixture(t, "Music/a.rpp")
	started := make(chan struct{}, 4)
	release := make(chan struct{})
	h.surveyHome = heldSurvey(started, release)
	first := scanInBackground(h)
	waitFor(t, "first scan", started)
	second := scanInBackground(h)
	if answer := readScan(t, waitFor(t, "the replaced scan", first).Body); !answer.Failed {
		t.Fatalf("a replaced scan answered: %+v", answer)
	}
	waitFor(t, "second scan", started)
	close(release)
	answer := readScan(t, waitFor(t, "the second scan", second).Body)
	if answer.Scan.End != "" || !rowNamed(t, addFound(t, h, answer.Scan.Token, answer.row(t, "Music")), "Music").Added {
		t.Fatalf("the replacement: %+v", answer)
	}
}

func TestEverydayScanEndsWithThePageAndTheServer(t *testing.T) {
	h, _ := scanFixture(t, "Music/a.rpp")
	started := make(chan struct{}, 4)
	h.surveyHome = heldSurvey(started, nil)
	ctx, leave := context.WithCancel(t.Context())
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		w := httptest.NewRecorder()
		h.HandleEverydayFolders(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"hq":"hq","action":"scan"}`)).WithContext(ctx), userprofile.LocalUserID)
		done <- w
	}()
	waitFor(t, "scan start", started)
	leave()
	waitFor(t, "the page went away", done)
	if len(h.everydayScans.running) != 0 || len(h.everydayScans.held) != 0 {
		t.Fatal("a scan nobody is looking at left something behind")
	}

	stopping := scanInBackground(h)
	waitFor(t, "scan start", started)
	h.StopFolderScans()
	if answer := readScan(t, waitFor(t, "the server stopped", stopping).Body); !answer.Failed {
		t.Fatalf("answered while stopping: %+v", answer)
	}
	if w := everydayPost(h, `{"hq":"hq","action":"scan"}`); w.Code != 503 {
		t.Fatalf("a scan began on a stopping server: %d", w.Code)
	}
}

func TestEverydayScanFailureAndAnotherHQ(t *testing.T) {
	h, _ := scanFixture(t)
	h.surveyHome = func(context.Context, string, folderdigest.SurveyOptions) (folderdigest.Survey, error) {
		return folderdigest.Survey{}, errors.New("the home folder could not be listed")
	}
	if w := everydayPost(h, `{"hq":"hq","action":"scan"}`); !readScan(t, w.Body).Failed || strings.Contains(w.Body.String(), "could not be listed") {
		t.Fatal("a failed scan did not say so")
	}
	hq := "hq"
	service := folderagent.NewService(folderagent.Deps{
		HomeRoot:        func() (string, error) { return canonicalAnchorTestDir(t), nil },
		KnownFolderRoot: func(string) (string, error) { return "", os.ErrNotExist },
		ActiveHQ:        func(context.Context, string) string { return hq },
	})
	h.SetFolderManagerService(service)
	h.surveyHome = func(context.Context, string, folderdigest.SurveyOptions) (folderdigest.Survey, error) {
		hq = "another"
		return folderdigest.Survey{}, nil
	}
	if w := everydayPost(h, `{"hq":"hq","action":"scan"}`); !readScan(t, w.Body).Failed || len(h.everydayScans.held) != 0 {
		t.Fatal("a scan outlived its HQ")
	}
}

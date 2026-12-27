package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/settingshttp"
	"github.com/johnjallday/ori-agent/internal/settingsreset"
)

func TestStartFreshReopensVerifiedChoicesOnlyBeforeSetup(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the filename index is macOS only")
	}
	lease, err := resetstate.Acquire(t.TempDir())
	requireResetNoError(t, err)
	t.Cleanup(func() { requireResetNoError(t, lease.Close()) })
	root := lease.Path()
	t.Setenv("ORI_DATA_DIR", root)
	requireResetNoError(t, onboarding.ResetSearchLanding(root))
	setup := onboarding.NewManager(filepath.Join(root, "app_state.json"))
	reset := settingshttp.NewResetHandler(setup, nil, root)
	reset.SetCoordinator(settingsreset.NewCoordinator(lease, nil, nil))
	s := &Server{
		resetLease: lease, resetWork: lease.WorkGate(), fileSearch: &filesearch.Service{},
		Core:     &CoreSystemFacade{ConfigManager: config.NewManager(filepath.Join(root, "settings.json"))},
		Storage:  &StorageSystemFacade{OnboardingMgr: setup},
		Handlers: &HandlerFacade{Reset: reset},
	}
	mux := http.NewServeMux()
	registerResetRoutes(mux, s)
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		if !s.maybeSearchLanding(w, r) {
			w.WriteHeader(http.StatusNoContent) // fall through to the ordinary app
		}
	})
	const local, remote = "127.0.0.1:43210", "192.0.2.5:1010"
	get := func(path, peer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil)
		req.RemoteAddr = peer
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	var status string
	// Relocate the frozen receipts to the disposable lease. Only read them,
	// never invoke recovery or open the paths they describe.
	for _, name := range []string{"selected-four-categories-completed", "start-fresh-blocked", "start-fresh-completed"} {
		raw, err := os.ReadFile(filepath.Join("..", "settingsreset", "testdata", "journal-v1-"+name+".json"))
		requireResetNoError(t, err)
		raw = bytes.ReplaceAll(raw, []byte("/ori-installation-compat-fixture"), []byte(root))
		requireResetNoError(t, lease.Replace(resetstate.OperationRecord, raw))
		op, err := settingsreset.CurrentRecoveryOperation(t.Context(), lease)
		requireResetNoError(t, err)
		page := get("/", local)
		if name != "start-fresh-completed" {
			if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), "Start with one folder.") {
				t.Fatalf("%s changed the landing page: %d", name, page.Code)
			}
			continue
		}
		status = "/api/reset/operations/" + op.ID
		if page.Code != http.StatusSeeOther || page.Header().Get("Location") != settingsreset.ResetStatusPath+"?operation="+op.ID || page.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("missing uncached redirect to verified receipt: %d %v", page.Code, page.Header())
		}
	}
	if get("/?setup=1", local).Code != http.StatusNoContent || get("/", remote).Code != http.StatusNoContent {
		t.Fatal("overrode explicit setup or a nonlocal visit")
	}
	if onboarding.SearchLanding(root) != onboarding.SearchFirst {
		t.Fatal("opening the receipt chose a starting page")
	}
	checkEntry := func(peer, want string) {
		t.Helper()
		rec := get(status, peer)
		if rec.Code != http.StatusOK || rec.Header().Get(settingsreset.ResetReadyHeader) != "1" || rec.Header().Get("X-Ori-Reset-Entry") != want {
			t.Fatalf("want ready receipt with %q, got %d %v", want, rec.Code, rec.Header())
		}
	}
	checkEntry(local, "setup-files")
	checkEntry(remote, "setup")

	// Set Up Later does not confirm a workspace. Replaying Welcome must
	// still take priority over the previous receipt, even after relaunch.
	requireResetNoError(t, setup.SkipOnboarding())
	requireResetNoError(t, setup.ResetOnboarding())
	setup = onboarding.NewManager(setup.PersistencePath())
	s.Storage.OnboardingMgr = setup
	if get("/", local).Code != http.StatusNoContent {
		t.Fatal("an old Start Fresh receipt interrupted Replay Setup")
	}
	checkEntry(local, "home")
	requireResetNoError(t, setup.ResetFirstRunVerified())
	checkEntry(local, "setup-files")
	requireResetNoError(t, setup.CompleteStep("step-welcome"))
	if get("/", local).Code != http.StatusNoContent {
		t.Fatal("a completed receipt overrode setup in progress")
	}
	requireResetNoError(t, setup.CompleteOnboarding())
	checkEntry(local, "home")
}

func TestFindCapabilitiesAreIndependentAndLocal(t *testing.T) {
	t.Setenv("ORI_NO_DESKTOP_OPEN", "1")
	handler := newRoutesTestHandler(t)
	for peer, want := range map[string]filesearch.Capabilities{
		"127.0.0.1:43210": filesearch.HostCapabilities(),
		"192.0.2.5:1010":  {},
	} {
		req := httptest.NewRequest(http.MethodGet, "http://localhost/api/find-capabilities", nil)
		req.RemoteAddr = peer
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		var got filesearch.Capabilities
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got != want || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("peer %s got %s; want %+v", peer, rec.Body.String(), want)
		}
	}
}

// When Files is the starting page and a workspace exists, a bare visit to Ori
// opens the merged Files (Home's tree with its one search box). With no
// workspace the first-run page is what there is to show, and every other
// starting page, an explicit address, and a browser away from the Mac that runs
// Ori are untouched (merge-tree-into-files FR31).
func TestFilesStartingPageOpensMergedFilesOnceAWorkspaceExists(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the filename index, and with it the starting-page choice, is macOS only")
	}
	handler := newRoutesTestHandler(t)
	root := os.Getenv("ORI_DATA_DIR")
	const local, remote = "127.0.0.1:43210", "192.0.2.5:1010"

	get := func(path, peer string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil)
		req.RemoteAddr = peer
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	setLanding := func(state string) {
		t.Helper()
		if err := onboarding.ResetSearchLanding(root); err != nil {
			t.Fatal(err)
		}
		if state == onboarding.SearchFirst {
			return
		}
		if err := onboarding.DecideSearchLanding(root, onboarding.SearchFirst, state); err != nil {
			t.Fatal(err)
		}
	}
	redirectsToFiles := func(rec *httptest.ResponseRecorder) bool {
		return rec.Code == http.StatusFound && rec.Header().Get("Location") == "/?view=tree"
	}

	// No workspace yet: every state behaves as it did.
	setLanding(onboarding.SearchDesk)
	rec := get("/", local)
	if redirectsToFiles(rec) || rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `id="desk"`) {
		t.Fatalf("Files as the starting page with no workspace: status %d, want the first-run page", rec.Code)
	}

	created := createRouteTestWorkspace(t, handler, "Landing workspace")
	if created.ID == "" {
		t.Fatal("no workspace")
	}

	// Files is the starting page and a workspace exists: the merged Files.
	setLanding(onboarding.SearchDesk)
	rec = get("/", local)
	if !redirectsToFiles(rec) {
		t.Fatalf("status %d, Location %q: want a redirect to /?view=tree", rec.Code, rec.Header().Get("Location"))
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("the redirect must not be cached: Cache-Control = %q", rec.Header().Get("Cache-Control"))
	}
	// ...and that address is Home with Files marked current.
	home := get("/?view=tree", local)
	if home.Code != http.StatusOK || !strings.Contains(home.Body.String(), "home-command-bridge") {
		t.Fatalf("/?view=tree: status %d", home.Code)
	}
	if !strings.Contains(openingTagFor(t, home.Body.String(), `data-desk-destination="tree"`), `aria-current="page"`) {
		t.Error("Files is not marked current on /?view=tree")
	}

	// Not for anything else.
	for _, tc := range []struct {
		name  string
		state string
		path  string
		peer  string
	}{
		{"an explicit Map address", onboarding.SearchDesk, "/?view=map", local},
		{"an explicit Files address", onboarding.SearchDesk, "/?view=tree", local},
		{"a browser away from the Mac", onboarding.SearchDesk, "/", remote},
		{"Home as the starting page", onboarding.SearchLater, "/", local},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setLanding(tc.state)
			rec := get(tc.path, tc.peer)
			if redirectsToFiles(rec) {
				t.Fatalf("%s was redirected to Files", tc.name)
			}
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d", rec.Code)
			}
		})
	}

	// The first-run state keeps its own page, workspace or not.
	setLanding(onboarding.SearchFirst)
	rec = get("/", local)
	if redirectsToFiles(rec) {
		t.Fatal("the first-run state was sent to Files")
	}
}

// /search opens the merged Files for anyone with a workspace, whatever the
// starting page, and drops anything in the address: a scoped arrival travels
// in the tab's Files place. With no workspace it is the first-run page, and a
// browser away from the Mac that runs Ori gets neither (PR 2, req. 41-42).
func TestSearchAddressOpensFilesOnceAWorkspaceExists(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the filename index, and with it /search, is macOS only")
	}
	handler := newRoutesTestHandler(t)
	root := os.Getenv("ORI_DATA_DIR")
	const local, remote = "127.0.0.1:43210", "192.0.2.5:1010"
	get := func(path, peer string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil)
		req.RemoteAddr = peer
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	setLanding := func(state string) {
		t.Helper()
		if err := onboarding.ResetSearchLanding(root); err != nil {
			t.Fatal(err)
		}
		if state != onboarding.SearchFirst {
			if err := onboarding.DecideSearchLanding(root, onboarding.SearchFirst, state); err != nil {
				t.Fatal(err)
			}
		}
	}
	states := []string{onboarding.SearchFirst, onboarding.SearchDesk, onboarding.SearchLater}

	// No workspace: the first-run page, in every starting-page state.
	for _, state := range states {
		setLanding(state)
		rec := get("/search", local)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `id="desk"`) {
			t.Fatalf("%s, no workspace: status %d, want the first-run page", state, rec.Code)
		}
	}
	if rec := get("/search", remote); rec.Code != http.StatusNotFound {
		t.Fatalf("a remote browser got status %d", rec.Code)
	}

	if created := createRouteTestWorkspace(t, handler, "Search address workspace"); created.ID == "" {
		t.Fatal("no workspace")
	}
	for _, state := range states {
		for _, path := range []string{"/search", "/search?source=abc&term=harbor"} {
			setLanding(state)
			rec := get(path, local)
			if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?view=tree" {
				t.Fatalf("%s %s: status %d, Location %q; want /?view=tree", state, path, rec.Code, rec.Header().Get("Location"))
			}
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("%s %s: the redirect must not be cached", state, path)
			}
		}
	}
	if rec := get("/search", remote); rec.Code == http.StatusFound {
		t.Fatal("a remote browser was sent to Files")
	}
	// Choosing the starting page is not changed by visiting /search.
	setLanding(onboarding.SearchLater)
	get("/search", local)
	if got := onboarding.SearchLanding(root); got != onboarding.SearchLater {
		t.Fatalf("visiting /search changed the starting page to %q", got)
	}
}

package server

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/johnjallday/ori-agent/internal/awayreview"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/filesearchhttp"
	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
	"github.com/johnjallday/ori-agent/internal/namesearch"
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (b *ServerBuilder) initializeFileSearch() {
	localOwner := func(r *http.Request, owner string) bool {
		if !localSearchPage(r) || !b.server.folderSearchReady() {
			return false
		}
		current, e := learningmissionshttp.LocalOwner(r, b.userProvider, r.Method != http.MethodGet)
		site := r.Header.Get("Sec-Fetch-Site")
		return e == nil && current == owner && (site == "" || site == "same-origin")
	}
	// Ordinary folder looks need a local owner, not filename indexing.
	if b.sessionHandler != nil {
		b.sessionHandler.SetEverydayLookCheck(localOwner)
	}
	if !filesearch.HostCapabilities().IndexedFilenames || b.sessionStore == nil || b.sessionStore.DB() == nil || b.configManager == nil {
		return
	}
	policy := func() filesearch.Policy {
		home, _ := os.UserHomeDir()
		protected := []string{config.DefaultDataDir(), config.DefaultWorkspaceRoot(), config.ResolveWorkspaceRoot(b.configManager.GetWorkspaceRoot()), config.ResolveTemplatesRoot(b.configManager.GetTemplatesRoot()), config.ResolveVaultRoot(b.configManager.GetVaultRoot())}
		if p := os.Getenv("AGENT_STORE_PATH"); p != "" {
			abs, e := filepath.Abs(p)
			if e != nil {
				return filesearch.Policy{}
			}
			protected = append(protected, filepath.Dir(abs))
		}
		return filesearch.Policy{Home: home, Protected: protected}
	}
	if b.sessionHandler != nil {
		b.sessionHandler.SetGuidedDocumentsLook(localOwner, func(path string, at time.Time) string { return policy().DocumentsWitness(path, at) })
	}
	service, err := filesearch.New(context.Background(), filesearch.Options{
		LibraryHQ:           b.libraryHQ,
		LibraryTicket:       b.libraryTicket,
		LibraryReviewed:     b.libraryReviewed,
		LibraryDestinations: b.libraryDestinations,
		LibraryPreference:   b.libraryPreference,
		LibraryModel:        b.libraryModel,
		Librarian:           b.sessionHandler.DocumentsLibrarian,
		FolderShelf:         b.sessionHandler.DocumentsShelf,
		DB:                  b.sessionStore.DB().DB,
		Gate:                b.resetWork,
		Policy:              policy,
		Pick:                pickSearchFolder,
		Native:              filesearch.HostNativeSearch(),
		ResolveAgent:        b.resolveSearchRecipient,
		ValidLink: func(owner, path string, m filesearch.WorkspaceMatch) bool {
			if b.workspaceFileStore == nil {
				return false
			}
			ws, err := b.workspaceFileStore.Get(m.ID)
			if err != nil || ws.ID != m.ID || ws.OwnerUserID != owner || ws.GetStatus() == workspace.StatusTrashed || ws.GetStatus() == workspace.StatusMissing {
				return false
			}
			ref, err := ws.GetDirectoryReference(m.Link)
			return err == nil && ref.WorkspaceID == ws.ID && ref.Purpose == "" && ref.Path == path
		},
	})
	if err == nil {
		b.server.fileSearch = service
		if b.sessionHandler != nil {
			b.sessionHandler.SetFolderSearch(service, localOwner)
			if b.chatHandler != nil {
				b.chatHandler.ChatScans = b.server.chatScanner
			}
			b.server.away = awayreview.New(service.DB, func(ctx context.Context, owner, key string) (awayreview.Scope, error) {
				current, err := b.userProvider.CurrentUserID(ctx)
				if err != nil || current != owner || !b.server.folderSearchReady() {
					return awayreview.Scope{}, filesearch.ErrUnavailable
				}
				return b.sessionHandler.AwayManager(ctx, owner, key)
			}, awayreview.Host{
				PickFolder: pickSearchFolder,
				ChosenRoot: func(ctx context.Context, owner, path string) (filesearch.AwayRoot, error) {
					current, err := b.userProvider.CurrentUserID(ctx)
					if err != nil || current != owner || !b.server.folderSearchReady() {
						return filesearch.AwayRoot{}, filesearch.ErrUnavailable
					}
					return b.sessionHandler.ChosenScanRoot(ctx, owner, path)
				},
				Assistant: b.awayAssistant,
				Categories: func(ctx context.Context, owner string) (homecategories.Boundary, string, error) {
					current, err := b.userProvider.CurrentUserID(ctx)
					if err != nil || current != owner || !b.server.folderSearchReady() || b.personalAssistantService == nil {
						return homecategories.Boundary{}, "", filesearch.ErrUnavailable
					}
					binding, _, err := b.personalAssistantService.ActiveLocalIdentity(ctx, owner)
					if err != nil {
						return homecategories.Boundary{}, "", err
					}
					boundary, err := b.sessionHandler.CategoryLookBoundary(homecategories.Scope(owner, binding.HQWorkspaceID, binding.AssistantID))
					return boundary, ticketBinding(binding), err
				},
				ScanManager: func(actor awayreview.Requester) bool {
					_, ok := b.scanManagerSettings(actor)
					return ok
				},
				ScanProcessor: b.chatScanProcessor,
				Choices:       b.awayChoices,
				Desktop:       b.awayDesktop,
				Analyzer:      b.awayAnalyzer,
				Gate:          b.resetWork, Busy: func() bool {
					return b.taskExecutor == nil || b.mapActivityTracker == nil || b.folderAgentService == nil ||
						b.taskExecutor.GetRunningTaskCount() != 0 || b.mapActivityTracker.Busy() ||
						b.folderAgentService.AnyRunning() || (b.cliAgentExecutor != nil && b.cliAgentExecutor.RunningCount() != 0)
				},
			})
		}
	}
}
func (s *Server) folderSearchReady() bool {
	return s.Storage != nil && s.Storage.OnboardingMgr != nil && s.Storage.OnboardingMgr.IsOnboardingComplete()
}

func (s *Server) chatFolderOwner(r *http.Request) (string, bool) {
	site := r.Header.Get("Sec-Fetch-Site")
	if !s.folderSearchReady() || !localSearchPage(r) || r.URL.RawQuery != "" || (site != "" && site != "same-origin") {
		return "", false
	}
	owner, err := learningmissionshttp.LocalOwner(r, s.Storage.UserProvider, true)
	return owner, err == nil
}

const chatScanPath = "/api/heading-out/chat-scan"

func (s *Server) registerFileSearch(mux *http.ServeMux) {
	mux.HandleFunc("POST "+chatScanPath, s.awayReview)
	mux.HandleFunc("POST /api/heading-out/review", s.awayReview)
	mux.HandleFunc("GET /api/find-capabilities", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		var caps filesearch.Capabilities
		if s.fileSearch != nil && localSearchPage(r) {
			caps = s.fileSearch.Capabilities()
		}
		_ = json.NewEncoder(w).Encode(caps)
	})
	if filesearch.HostCapabilities().IndexedFilenames && s.Storage != nil {
		mux.HandleFunc("GET /search", func(w http.ResponseWriter, r *http.Request) {
			// Once a workspace exists, searchable folders are managed in Files
			// (merge-tree-into-files PR 2, requirement 41): /search opens it. A
			// scoped arrival travels in the tab's own Files place, never in the
			// address, so nothing of the request is carried over. With no
			// workspace this is still the first-run page.
			if s.fileSearch != nil && localSearchPage(r) && s.hasWorkspace() {
				w.Header().Set("Cache-Control", "no-store")
				http.Redirect(w, r, "/?view=tree", http.StatusFound)
				return
			}
			s.searchPage(w, r, onboarding.SearchLanding(config.DefaultDataDir()), false)
		})
		mux.HandleFunc("POST /api/file-search/preference", s.searchPreference)
		names := namesearch.New(namesearch.Sources{Tree: s.Storage.SessionStore, Users: s.Storage.UserProvider})
		mux.Handle(filesearchhttp.Prefix, filesearchhttp.Handler{WorkspaceIDs: names.WorkspaceIDs, Service: s.fileSearch, Users: s.Storage.UserProvider, WorkspaceReady: s.folderSearchReady, Accepted: func() error { return onboarding.AcceptSearchFolder(config.DefaultDataDir()) }})
	}
}

package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/durable"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

// Store manages workspace persistence and retrieval
type Store interface {
	// Save persists workspace data without retaining mutable caller references.
	Save(ws *Workspace) error

	// Get returns an independent workspace snapshot. Mutations require Save or
	// Update to become persisted state.
	Get(id string) (*Workspace, error)

	// List returns all workspace IDs
	List() ([]string, error)

	// Delete removes a workspace from storage
	Delete(id string) error

	// ListActive is a compatibility listing: some stores return metadata-only
	// projections, not complete writable records. Prefer SummaryLister for new
	// consumers. Hydrate IDs with Get for payload decisions and use Update for
	// mutations; saving a listing may erase omitted state.
	ListActive() ([]*Workspace, error)

	// GetFilesPath returns the path for storing files for a workspace
	GetFilesPath(workspaceID string) string

	// GetOutputsPath returns the path for auto-saved task results inside the
	// workspace's own folder (<workspace>/outputs). This is the default
	// destination when a task has no explicit file path or folder.
	GetOutputsPath(workspaceID string) string

	// GetWorkspaceAgent returns a workspace-local agent snapshot if one exists
	// at <workspace>/agents/<slug>/config.json. The bool is false when the
	// workspace has no snapshot for the named agent.
	GetWorkspaceAgent(workspaceID, agentName string) (*agent.Agent, bool, error)

	// SaveWorkspaceAgent writes an agent snapshot into the workspace folder so
	// the workspace becomes self-contained for export/import.
	SaveWorkspaceAgent(workspaceID, agentName string, ag *agent.Agent) error

	// Lock acquires an exclusive lock for the given workspace, used by Update
	// to serialize cross-instance mutations. The returned unlock function must
	// always be called (typically via defer). Implementations that don't need
	// per-workspace serialization may return a no-op unlock.
	Lock(wsID string) func()

	// Update applies fn to the workspace and persists the result, atomically
	// with respect to other Update calls on the same workspace. fn receives a
	// freshly-loaded workspace pointer; on success Save is called. Use this
	// instead of Get+mutate+Save to avoid the lost-update race where two
	// goroutines clone, mutate disjoint fields, and overwrite each other.
	//
	// Returning an error from fn must not commit its workspace mutations.
	// Implementations should typically delegate to CanonicalUpdate.
	Update(wsID string, fn func(*Workspace) error) error
}

// SlugResolver is the optional read contract used by browser-facing workspace
// routes. Implementations resolve only a current canonical folder slug; they
// must never fall back to treating the token as a workspace ID.
type SlugResolver interface {
	ResolveSlug(slug string) (*Workspace, error)
}

// FileStore implements Store using folder-based persistence.
// Each workspace is a folder: workspaces/{slug}/workspace.json
type FileStore struct {
	managerGuard workspacemanager.WorkGuard // set at startup, before execution is admitted
	basePath     string
	cache        map[string]*Workspace
	idToPath     map[string]string // maps workspace ID → relative folder path from basePath
	slugToID     map[string]string // maps the current globally unique folder slug → workspace ID
	index        *Index            // optional global index (nil if not configured)
	mu           sync.RWMutex
	locks        LockTable // serializes Update calls per workspace
	discoveryPolicy
	// mirrored is set once a SyncStore writes through this FileStore. The
	// primary's version is then the sequence authority for protected records
	// and the folder's own version is informational, because legacy handlers
	// also write the folder directly without touching the primary.
	mirrored atomic.Bool
	// changes counts what this store itself did to its cache and folder map:
	// every save, rename, move, import, removal and reload. Get reads
	// workspace.json with no lock held, so by the time it has the record a
	// writer may have cached a newer one or moved the folder. Get notes the
	// count before it reads and, when the count has moved, neither caches what
	// it read nor forgets a folder it did not find. Guarded by mu.
	changes uint64
	// readForGet, when set, is what Get reads workspace.json with in place of
	// readNativeWorkspaceFile; tests set it to run a write just before or just
	// after that read.
	readForGet func(folder string) ([]byte, error)
}

// Lock acquires a per-workspace write lock used to serialize Update calls.
// Save itself does NOT acquire this lock — callers that bypass Update can
// still race. Use Update for cross-instance race safety.
func (s *FileStore) Lock(wsID string) func() { return s.locks.Lock(wsID) }

// Update applies fn to the workspace and persists the result, atomic against
// other Update calls on the same workspace. See Store.Update.
func (s *FileStore) Update(wsID string, fn func(*Workspace) error) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	return CanonicalUpdate(s, wsID, fn)
}

var (
	ErrWorkspaceFolderSlugConflict = errors.New("workspace folder slug conflict")
	ErrWorkspaceSlugNotFound       = errors.New("workspace slug not found")
	// ErrReservedWorkspaceSlug rejects a top-level workspace folder named
	// "agents" or "skills" (any case): <root>/Agents holds the user's agents
	// and <root>/Skills their skills. A *ReservedSlugError says which.
	ErrReservedWorkspaceSlug  = errors.New("the name is reserved for a Workspace Directory folder")
	ErrWorkspaceSlugMigration = errors.New("workspace slug migration failed")
)

// FolderSlugConflictError indicates that the requested workspace folder slug is
// already used by a registered workspace or conflicting folder and includes a
// globally safe alternative suggestion.
type FolderSlugConflictError struct {
	Slug          string
	SuggestedSlug string
	ParentDir     string
}

func (e *FolderSlugConflictError) Error() string {
	if e == nil {
		return ErrWorkspaceFolderSlugConflict.Error()
	}
	if e.SuggestedSlug != "" {
		return fmt.Sprintf("workspace slug %q is already registered, suggested slug %q", e.Slug, e.SuggestedSlug)
	}
	return fmt.Sprintf("workspace slug %q is already registered", e.Slug)
}

func (e *FolderSlugConflictError) Unwrap() error {
	return ErrWorkspaceFolderSlugConflict
}

// NewFileStore creates a new file-based workspace store
func NewFileStore(basePath string) (*FileStore, error) {
	return newFileStore(basePath, discoveryPolicy{})
}

// NewFileStoreWithContinuity is the ordinary store plus the portable-continuity
// discovery guard and local execution admission. A folder that carries a
// continuity checkpoint is loaded only after the guard says it belongs to this
// installation, so copying one into the Workspace Directory never registers,
// migrates or schedules it before a reviewed import.
func NewFileStoreWithContinuity(basePath string, guard ContinuityGuard) (*FileStore, error) {
	return newFileStore(basePath, discoveryPolicy{continuity: guard})
}

// NewFileStoreAfterReset also keeps retained HQs that predate their first
// checkpoint detached until the user explicitly imports them.
func NewFileStoreAfterReset(basePath string, guard ContinuityGuard) (*FileStore, error) {
	return newFileStore(basePath, discoveryPolicy{continuity: guard, requireHQImport: true})
}

// Discovery rules belong to the installation. A live switch from the staging
// directory must use the same rules as opening the chosen directory at boot.
type discoveryPolicy struct {
	localConfig     *LocalConfigStore
	continuity      ContinuityGuard
	requireHQImport bool
}

func (p discoveryPolicy) emptyStore(basePath string) *FileStore {
	return &FileStore{
		basePath:        basePath,
		discoveryPolicy: p,
		cache:           make(map[string]*Workspace),
		idToPath:        make(map[string]string),
		slugToID:        make(map[string]string),
	}
}

func newFileStore(basePath string, policy discoveryPolicy) (*FileStore, error) {
	// Ensure base directory exists
	if err := os.MkdirAll(basePath, 0755); err != nil { // #nosec G301 -- 0755 is this package's established workspace-folder permission (see backlog_markdown_synchronizer.go)
		return nil, fmt.Errorf("failed to create workspace directory: %w", err)
	}

	store := policy.emptyStore(basePath)

	// Try to open the global index
	idx, err := NewIndex(basePath)
	if err != nil {
		logger.Warn("Failed to open workspace index, continuing without it", logger.Fields{"error": err.Error()})
	} else {
		store.index = idx
	}

	// Load existing workspaces into cache, then reconcile legacy duplicate or
	// non-canonical slugs before any resolver/index is exposed.
	if err := store.loadCache(); err != nil {
		return nil, fmt.Errorf("failed to load workspace cache: %w", err)
	}
	if changed, err := store.reconcileWorkspaceSlugsLocked(); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrWorkspaceSlugMigration, err)
	} else if changed {
		store.cache = make(map[string]*Workspace)
		store.idToPath = make(map[string]string)
		store.slugToID = make(map[string]string)
		if err := store.loadCache(); err != nil {
			return nil, fmt.Errorf("failed to reload reconciled workspace cache: %w", err)
		}
	}

	// Repopulate the index from the cache loadCache just built. loadCache already
	// walked and parsed every workspace.json, so feeding the index from the cache
	// avoids a second full disk scan + JSON parse on every construction.
	if err := store.rebuildIndexFromCache(); err != nil {
		logger.Warn("Failed to rebuild workspace index", logger.Fields{"error": err.Error()})
	}

	return store, nil
}

// Save persists a workspace to disk inside its folder.
// If the workspace has no FolderSlug, one is derived from the Name.
//
// The write holds the folder's cross-process fence and compares the caller's
// base version with the record actually on disk: an Assistant Home or split
// project child whose base is stale is refused with ErrStaleWorkspaceVersion,
// while an ordinary workspace keeps the older permissive behavior and logs.
func (s *FileStore) Save(ws *Workspace) error {
	if ws == nil {
		return fmt.Errorf("workspace is required")
	}
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	fence, err := s.openFence(ws.ID)
	if err != nil {
		return err
	}
	defer fence.close()
	return s.saveFenced(ws, fence, nil)
}

// saveFenced is Save's body for a caller that already holds the continuity
// work gate and the folder fence (SyncStore keeps both across its mirror
// writes). Lock order everywhere: continuity gate, folder fence, then s.mu.
func (s *FileStore) saveFenced(ws *Workspace, fence *folderFence, reviewedParent os.FileInfo) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// Ensure the workspace has a canonical folder slug.
	if ws.FolderSlug == "" {
		ws.FolderSlug = Slugify(ws.Name)
	} else {
		ws.FolderSlug = Slugify(ws.FolderSlug)
	}

	// Stale-write detection against the record on disk, not this process's
	// cache: another process may have written since this cache was loaded.
	if err := fence.refuseStale(ws); err != nil {
		return err
	}
	ws.Version++

	// Determine the parent directory for this workspace
	parentDir := s.basePath
	if ws.ParentID != "" {
		parentPath, ok := s.idToPath[ws.ParentID]
		if !ok {
			return fmt.Errorf("parent workspace %s not found", ws.ParentID)
		}
		parentDir = filepath.Join(s.basePath, parentPath, SubWorkspacesDir)

		// Check nesting depth
		depth := s.getNestingDepth(ws.ParentID)
		if depth >= MaxNestingDepth {
			if reviewedParent != nil {
				return ErrMaxNestingDepthExceeded
			}
			return fmt.Errorf("maximum nesting depth of %d exceeded", MaxNestingDepth)
		}
	}

	existingPath, exists := s.idToPath[ws.ID]
	existingFolderPath := ""
	if exists {
		existingFolderPath = s.resolveFolder(existingPath)
	}
	if workspaceReservesSlug(ws) {
		if conflict := s.globalSlugConflictLocked(ws.FolderSlug, ws.ID, parentDir); conflict != nil {
			return conflict
		}
	}

	// Default folder target is derived from the current base path and slug.
	folderPath := filepath.Join(parentDir, ws.FolderSlug)

	// Workspaces originally created with SaveAt are tracked by absolute paths.
	// Preserve that absolute location for normal metadata/content saves so we do
	// not accidentally recreate the workspace under the current base path.
	if exists && filepath.IsAbs(existingPath) {
		folderPath = existingFolderPath
	}

	// Check for folder name conflict (only for new workspaces or path changes).
	// A workspace already living at <root>/agents keeps working; only a new
	// one, or a move into that folder, is refused.
	pathChanged := exists && filepath.Clean(existingFolderPath) != filepath.Clean(folderPath)
	if !exists || pathChanged {
		if err := s.reservedTopLevelPathErrLocked(folderPath); err != nil {
			return err
		}
	}
	var childRoot *os.Root
	if reviewedParent != nil {
		if exists {
			return ErrReviewedParentChanged
		}
		root, err := createReviewedChild(parentDir, ws.FolderSlug, reviewedParent)
		if err != nil {
			return err
		}
		childRoot = root
		defer func() { _ = childRoot.Close() }()
	} else if !exists {
		// Reserve the new directory atomically: a user who just placed a file,
		// directory or link here must get a conflict, not have it adopted.
		if err := makeNewWorkspaceFolder(folderPath); errors.Is(err, os.ErrExist) {
			return &FolderSlugConflictError{
				Slug:          ws.FolderSlug,
				SuggestedSlug: s.nextAvailableWorkspaceSlugLocked(parentDir, ws.FolderSlug),
				ParentDir:     parentDir,
			}
		} else if err != nil {
			return err
		}
	} else if filepath.Clean(existingFolderPath) != filepath.Clean(folderPath) {
		// Existing workspace with changed path — check new folder doesn't exist
		if existsOnDisk, err := pathExists(folderPath); err != nil {
			return fmt.Errorf("failed to check workspace folder path: %w", err)
		} else if existsOnDisk {
			return &FolderSlugConflictError{
				Slug:          ws.FolderSlug,
				SuggestedSlug: s.nextAvailableWorkspaceSlugLocked(parentDir, ws.FolderSlug),
				ParentDir:     parentDir,
			}
		}
	}

	if childRoot == nil {
		if err := ensureWorkspaceContentDirs(folderPath, ws.IsAnchored()); err != nil {
			return err
		}
	}

	// Persist through the canonical private/portable boundary. A fenced
	// protected write records its journal before the file changes and completes
	// it afterwards with the digest of the bytes actually on disk, so the
	// journal is exact whichever on-disk format the writer produced.
	configPath := filepath.Join(folderPath, WorkspaceConfigFile)
	if fence != nil && fence.beforeWrite != nil {
		if err := fence.beforeWrite(); err != nil {
			ws.Version--
			return err
		}
	}
	data, err := s.writeWorkspaceConfigAtLocked(ws, configPath, childRoot)
	if err != nil {
		return fmt.Errorf("failed to write workspace file: %w", err)
	}
	if childRoot != nil && !sameReviewedFolder(folderPath, childRoot) {
		return ErrReviewedParentChanged
	}
	if fence != nil && fence.afterWrite != nil {
		written, readErr := os.ReadFile(configPath) // #nosec G304 G703 -- the fixed workspace.json this store just wrote, not a request path.
		if readErr != nil {
			return fmt.Errorf("failed to read back workspace file: %w", readErr)
		}
		if err := fence.afterWrite(written); err != nil {
			return err
		}
	}

	// Reload from disk to ensure cache has fresh copy with all fields properly set
	freshWS, err := FromJSON(data)
	if err != nil {
		return fmt.Errorf("failed to reload workspace after save: %w", err)
	}

	// Compute relative path from basePath
	var relPath string
	if !filepath.IsAbs(folderPath) || filepath.IsAbs(existingPath) {
		relPath = folderPath
	} else if computedRelPath, err := filepath.Rel(s.basePath, folderPath); err == nil {
		relPath = computedRelPath
	} else {
		relPath = ws.FolderSlug
	}

	// Update cache and ID-to-path mapping
	s.cacheMeta(freshWS)
	s.idToPath[ws.ID] = relPath

	// Update the global index
	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         ws.ID,
			Name:       ws.Name,
			FolderPath: relPath,
			ParentID:   ws.ParentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}

	if childRoot != nil {
		return nil // Blank reviewed children have no tickets to mirror.
	}
	if err := syncTaskMarkdownFilesToFolderIfEnabled(folderPath, freshWS); err != nil {
		logger.Warn("Failed to sync workspace tasks markdown", logger.Fields{
			"workspace_id": ws.ID,
			"error":        err,
		})
	}

	return nil
}

// SaveAt creates a workspace folder at a custom location (outside the default root).
// The workspace is registered in the index with its absolute path.
func (s *FileStore) SaveAt(ws *Workspace, location string) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()

	if ws.FolderSlug == "" {
		ws.FolderSlug = Slugify(ws.Name)
	} else {
		ws.FolderSlug = Slugify(ws.FolderSlug)
	}

	folderPath := filepath.Join(location, ws.FolderSlug)
	if err := s.reservedTopLevelPathErrLocked(folderPath); err != nil {
		return err
	}

	if workspaceReservesSlug(ws) {
		if conflict := s.globalSlugConflictLocked(ws.FolderSlug, ws.ID, location); conflict != nil {
			return conflict
		}
	}

	if err := makeNewWorkspaceFolder(folderPath); errors.Is(err, os.ErrExist) {
		return &FolderSlugConflictError{
			Slug:          ws.FolderSlug,
			SuggestedSlug: s.nextAvailableWorkspaceSlugLocked(location, ws.FolderSlug),
			ParentDir:     location,
		}
	} else if err != nil {
		return err
	}

	if err := ensureWorkspaceContentDirs(folderPath, ws.IsAnchored()); err != nil {
		return err
	}

	// Serialize and write workspace.json through its local configuration owner.
	configPath := filepath.Join(folderPath, WorkspaceConfigFile)
	data, err := s.writeWorkspaceConfigLocked(ws, configPath)
	if err != nil {
		return fmt.Errorf("failed to write workspace file: %w", err)
	}

	// Reload from disk to get clean copy
	freshWS, err := FromJSON(data)
	if err != nil {
		return fmt.Errorf("failed to reload workspace after save: %w", err)
	}

	// Store the absolute path for custom locations
	s.cacheMeta(freshWS)
	s.idToPath[ws.ID] = folderPath

	// Register in global index
	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         ws.ID,
			Name:       ws.Name,
			FolderPath: folderPath,
			ParentID:   ws.ParentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}

	if err := syncTaskMarkdownFilesToFolderIfEnabled(folderPath, freshWS); err != nil {
		logger.Warn("Failed to sync workspace tasks markdown", logger.Fields{
			"workspace_id": ws.ID,
			"error":        err,
		})
	}

	return nil
}

// RebindExistingFolder attaches an existing folder path to a workspace ID.
// If the folder already contains a workspace.json for the same workspace, the
// disk copy is used as a source for fields that are not mirrored into SQLite.
func (s *FileStore) RebindExistingFolder(ws *Workspace, folderPath string) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	if ws == nil {
		return fmt.Errorf("workspace is required")
	}
	if strings.TrimSpace(ws.ID) == "" {
		return fmt.Errorf("workspace id is required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	normalizedPath, err := filepath.Abs(strings.TrimSpace(folderPath))
	if err != nil {
		return fmt.Errorf("failed to normalize folder path: %w", err)
	}

	info, err := os.Stat(normalizedPath)
	if err != nil {
		return fmt.Errorf("failed to access workspace folder: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("workspace folder must be a directory")
	}

	merged, err := cloneWorkspaceForRebind(ws)
	if err != nil {
		return err
	}

	configPath := filepath.Join(normalizedPath, WorkspaceConfigFile)
	data, readErr := os.ReadFile(configPath) // #nosec G304 -- the fixed workspace.json inside the folder being bound, already checked to be a directory
	// Binding a folder that is not yet a workspace would write workspace.json
	// into a reserved folder. A workspace that already lives there stays bound.
	if readErr != nil {
		if err := s.reservedTopLevelPathErrLocked(normalizedPath); err != nil {
			return err
		}
	}
	if readErr == nil {
		diskWorkspace, parseErr := s.workspaceForRead(normalizedPath, data, merged.ID)
		if parseErr != nil {
			return fmt.Errorf("failed to read existing workspace file: %w", parseErr)
		}
		if strings.TrimSpace(diskWorkspace.ID) != "" && diskWorkspace.ID != merged.ID {
			return fmt.Errorf("folder belongs to a different workspace (%s)", diskWorkspace.ID)
		}
		preserveUnmirroredWorkspaceFields(merged, diskWorkspace)
	} else if !os.IsNotExist(readErr) {
		return fmt.Errorf("failed to read existing workspace file: %w", readErr)
	}

	if strings.TrimSpace(merged.FolderSlug) == "" {
		merged.FolderSlug = Slugify(filepath.Base(normalizedPath))
	} else {
		merged.FolderSlug = Slugify(merged.FolderSlug)
	}
	if workspaceReservesSlug(merged) {
		if conflict := s.globalSlugConflictLocked(merged.FolderSlug, merged.ID, filepath.Dir(normalizedPath)); conflict != nil {
			return conflict
		}
	}

	if err := os.MkdirAll(filepath.Join(normalizedPath, FilesDir), 0755); err != nil { // #nosec G301 -- 0755 is this package's established workspace-folder permission
		return fmt.Errorf("failed to create workspace files folder: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(normalizedPath, NotesDir), 0755); err != nil { // #nosec G301 -- same workspace-folder permission as the files folder
		return fmt.Errorf("failed to create workspace notes folder: %w", err)
	}

	data, err = s.writeWorkspaceConfigLocked(merged, configPath)
	if err != nil {
		return fmt.Errorf("failed to write workspace file: %w", err)
	}

	freshWS, err := FromJSON(data)
	if err != nil {
		return fmt.Errorf("failed to reload workspace after rebind: %w", err)
	}

	// Root-relative under the same lock the mapping is stored under, so a
	// concurrent root switch cannot record a path relative to the old root.
	storedPath := normalizedPath
	if s.isInsideRoot(normalizedPath) {
		if relPath, relErr := filepath.Rel(s.basePath, normalizedPath); relErr == nil {
			storedPath = relPath
		}
	}

	s.cacheMeta(freshWS)
	s.idToPath[ws.ID] = storedPath

	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         freshWS.ID,
			Name:       freshWS.Name,
			FolderPath: storedPath,
			ParentID:   freshWS.ParentID,
			UpdatedAt:  freshWS.UpdatedAt,
		})
	}

	return nil
}

// atomicWriteFile writes data to path via a temp file + rename so a crash
// mid-write cannot leave a truncated/corrupt file behind.
//
// Every caller passes a path this package built: a registered workspace folder
// joined with a fixed file name (workspace.json, tasks.md, a backlog file).
// tmpPath is the file os.CreateTemp just created beside it.
func atomicWriteFile(path string, data []byte) error {
	// workspace.json may contain private library paths and user notes.
	const perm os.FileMode = 0600
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".tmp-"+filepath.Base(path)+"-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath) // #nosec G703 -- our own temp file; see atomicWriteFile
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath) // #nosec G703 -- our own temp file; see atomicWriteFile
		return err
	}
	if err := durable.Sync(tmp); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath) // #nosec G703 -- our own temp file; see atomicWriteFile
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath) // #nosec G703 -- our own temp file; see atomicWriteFile
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil { // #nosec G703 -- package-built path; see atomicWriteFile
		_ = os.Remove(tmpPath) // #nosec G703 -- our own temp file; see atomicWriteFile
		return err
	}
	// If directory durability fails after rename the caller receives an error;
	// retry must first inspect the Home's persisted operation receipt.
	parent, err := os.Open(dir) // #nosec G304 G703 -- dir is the canonical workspace config parent, not a request path.
	if err != nil {
		return err
	}
	if err := durable.Sync(parent); err != nil {
		_ = parent.Close()
		return err
	}
	return parent.Close()
}

// pathExists is called only with paths this package built from a registered
// parent folder and a slugified or registered folder name.
func pathExists(path string) (bool, error) {
	_, err := os.Lstat(path) // #nosec G703 -- package-built path; see pathExists
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, err
}

// globalSlugConflictLocked checks the registered workspace namespace before any
// filesystem mutation. Callers must hold s.mu.
func (s *FileStore) globalSlugConflictLocked(slug, workspaceID, parentDir string) *FolderSlugConflictError {
	if !IsCanonicalWorkspaceSlug(slug) {
		slug = Slugify(slug)
	}
	if owner, exists := s.slugToID[strings.ToLower(slug)]; exists && owner != workspaceID {
		return &FolderSlugConflictError{
			Slug:          slug,
			SuggestedSlug: s.nextAvailableWorkspaceSlugLocked(parentDir, slug),
			ParentDir:     parentDir,
		}
	}
	return nil
}

// nextAvailableWorkspaceSlugLocked returns the lowest suffix that is free both
// in the global registration index and, when parentDir is supplied, on disk.
// Callers must hold s.mu.
func (s *FileStore) nextAvailableWorkspaceSlugLocked(parentDir, baseSlug string) string {
	baseSlug = Slugify(baseSlug)
	if baseSlug == "" {
		baseSlug = "untitled"
	}

	const maxAttempts = 1000
	for suffix := 2; suffix < 2+maxAttempts; suffix++ {
		candidate := appendWorkspaceSlugSuffix(baseSlug, suffix)
		if _, used := s.slugToID[strings.ToLower(candidate)]; used {
			continue
		}
		if parentDir != "" {
			existsOnDisk, err := pathExists(filepath.Join(parentDir, candidate))
			if err != nil || existsOnDisk {
				continue
			}
		}
		return candidate
	}
	return appendWorkspaceSlugSuffix(baseSlug, int(time.Now().UnixNano()))
}

func nextAvailableSlugFromIndex(slugToID map[string]string, baseSlug string) string {
	baseSlug = Slugify(baseSlug)
	const maxAttempts = 1000
	for suffix := 2; suffix < 2+maxAttempts; suffix++ {
		candidate := appendWorkspaceSlugSuffix(baseSlug, suffix)
		if _, exists := slugToID[strings.ToLower(candidate)]; !exists {
			return candidate
		}
	}
	return appendWorkspaceSlugSuffix(baseSlug, int(time.Now().UnixNano()))
}

func appendWorkspaceSlugSuffix(baseSlug string, suffix int) string {
	return WorkspaceSlugWithSuffix(baseSlug, suffix)
}

func cloneWorkspaceForRebind(ws *Workspace) (*Workspace, error) {
	// An in-memory copy needs no indentation; the bytes never reach disk. The
	// field set and values are exactly those ToJSON would write.
	data, err := ws.compactJSON()
	if err != nil {
		return nil, fmt.Errorf("failed to clone workspace for rebind: %w", err)
	}
	var clone *Workspace
	if ws.WorkspaceLocalConfigID != "" {
		clone, err = decodeLocalWorkspace(data, ws.ID)
		if err == nil {
			initializeDecodedWorkspace(clone)
		}
	} else {
		clone, err = FromJSON(data)
	}
	if err != nil {
		return nil, fmt.Errorf("failed to decode cloned workspace for rebind: %w", err)
	}
	return clone, nil
}

func preserveUnmirroredWorkspaceFields(target *Workspace, existing *Workspace) {
	if target == nil || existing == nil {
		return
	}

	if len(target.AgentInstances) == 0 && len(existing.AgentInstances) > 0 {
		target.AgentInstances = append([]AgentInstance(nil), existing.AgentInstances...)
	}
	target.PlannerDecision = existing.PlannerDecision
	target.PendingPlan = existing.PendingPlan

	if len(existing.DynamicAgentRequests) > 0 {
		target.DynamicAgentRequests = append([]types.DynamicAgentRequest(nil), existing.DynamicAgentRequests...)
	}
	if len(existing.SkillBindings) > 0 {
		target.SkillBindings = append([]SkillBinding(nil), existing.SkillBindings...)
	}
	if len(existing.AgentSkillAccess) > 0 {
		target.AgentSkillAccess = append([]AgentSkillAccess(nil), existing.AgentSkillAccess...)
	}
	// Capability installs live on disk as well as in SQLite, and the caller
	// rebinding a folder may be holding a record that predates the column or
	// never loaded it. Only fill from disk when the incoming record says
	// nothing AND did not mean to, so both a genuine install and a deliberate
	// uninstall carried by the caller still win.
	if capabilitiesMissing(target) && len(existing.InstalledCapabilities) > 0 {
		target.InstalledCapabilities = CloneInstalledCapabilities(existing.InstalledCapabilities)
	}
	// Capability-owned sample roots may be changed only by the reviewed sample
	// revocation boundary. A stale generic save cannot repoint or omit one.
	for _, protected := range existing.DirectoryReferences {
		if protected.Purpose != "sample_library" {
			continue
		}
		found := false
		for i := range target.DirectoryReferences {
			if target.DirectoryReferences[i].ID == protected.ID {
				target.DirectoryReferences[i] = protected
				found = true
				break
			}
		}
		if !found {
			target.DirectoryReferences = append(target.DirectoryReferences, protected)
		}
	}
}

// BasePath returns the default workspace root directory. Read under the lock so
// a caller can never observe a root that SetBasePath is mid-way through
// replacing.
func (s *FileStore) BasePath() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.basePath
}

// GetFolderWorkspace explicitly identifies FileStore.Get as a canonical
// workspace.json read for handlers that must not trust a session-store mirror.
func (s *FileStore) GetFolderWorkspace(id string) (*Workspace, error) {
	return s.Get(id)
}

// Get retrieves a workspace by ID, reading the full record (including chat history
// and tasks) from disk. The in-memory cache holds metadata only (item 2.0), so Get
// reads through to disk for the complete workspace rather than serving heavy fields
// from a lean cache entry; it refreshes the metadata cache as a side effect. Returns
// a deep clone so callers may safely mutate the result.
func (s *FileStore) Get(id string) (*Workspace, error) {
	for lookup := 1; ; lookup++ {
		ws, moved, err := s.getOnce(id)
		if !moved || lookup == getLookups {
			return ws, err
		}
	}
}

// getLookups bounds how often Get looks a workspace's folder up again after a
// writer moved the folder between the lookup and the read.
const getLookups = 3

// getOnce is one lookup and one read for Get. The read holds no lock, so a
// writer can overtake it: the record read may be older than the one a Save
// cached meanwhile, and a folder that is not there may have been renamed
// rather than removed. s.changes says whether any writer ran in between. When
// one did, the cache is left as that writer set it, and a folder that was not
// found is reported as moved, for Get to look up again, not forgotten.
func (s *FileStore) getOnce(id string) (found *Workspace, moved bool, err error) {
	// Resolve the folder under the same lock that produced the mapping: a
	// concurrent SetBasePath must never pair a previous-root cache entry with
	// the new root.
	s.mu.RLock()
	slug, ok := s.idToPath[id]
	folder := ""
	if ok {
		folder = s.resolveFolder(slug)
	}
	seen := s.changes
	s.mu.RUnlock()
	if !ok {
		return nil, false, fmt.Errorf("workspace %s not found", id)
	}

	configPath := filepath.Join(folder, WorkspaceConfigFile)
	var data []byte
	if s.localConfig != nil && s.localConfig.native(context.Background(), id) != nil {
		data, err = readLiveWorkspaceFile(func() ([]byte, error) {
			return workspacecontinuity.ReadCanonicalFile(context.Background(), folder, WorkspaceConfigFile, maxNativeWorkspaceBytes)
		})
	} else if s.readForGet != nil {
		data, err = s.readForGet(folder)
	} else {
		data, err = readNativeWorkspaceFile(folder)
	}
	if err != nil {
		if os.IsNotExist(err) || errors.Is(err, workspacecontinuity.ErrIncomplete) {
			s.mu.Lock()
			moved = s.changes != seen
			if !moved {
				// Folder was removed externally — clean up mappings.
				s.removeSlugMappingLocked(id)
				delete(s.idToPath, id)
				delete(s.cache, id)
				s.changes++
			}
			s.mu.Unlock()
			return nil, moved, fmt.Errorf("workspace %s not found", id)
		}
		return nil, false, fmt.Errorf("failed to read workspace file: %w", err)
	}

	ws, err := s.workspaceForRead(folder, data, id)
	if err != nil {
		return nil, false, fmt.Errorf("failed to deserialize workspace: %w", err)
	}

	// Ensure slug is set
	if ws.FolderSlug == "" {
		ws.FolderSlug = slug
	}

	s.mu.Lock()
	// Normalize in memory so callers see migrated fields, but do not persist here:
	// Get is a read, and boot loadCache / Reload / Save own writing migrations to
	// disk. Persisting on every read would rewrite workspace.json on each access.
	s.migrateIfNeeded(ws, configPath)
	// Keep the metadata cache fresh, unless a writer ran since the lookup: what
	// was read may then be older than what that writer cached. The copy detaches
	// the heavy fields for the cache only, leaving ws intact for the full clone
	// returned below.
	if s.changes == seen {
		s.cacheRead(ws)
	}
	s.mu.Unlock()

	found, err = cloneWorkspaceForRebind(ws)
	return found, false, err
}

// cacheMeta stores a metadata-only copy of ws in the cache, keyed by ws.ID. The
// FileStore cache exists for listing/graph/metadata only; reads of full records
// are served from the primary (SQLite) store, so keeping Messages/Tasks resident
// for every workspace is wasted memory (item 2.0). Best-effort: on the (practically
// impossible) clone failure it logs and skips, leaving the entry to be lazily
// reloaded by Get. Callers must hold s.mu.
//
// It is the writers' entry point and counts as a change of this store's. Get,
// which only read the record, uses cacheRead.
func (s *FileStore) cacheMeta(ws *Workspace) {
	s.changes++
	s.cacheRead(ws)
}

// cacheRead is cacheMeta without the count: for a record that was read, not
// written, so one Get never makes another leave the cache alone. Callers must
// hold s.mu.
func (s *FileStore) cacheRead(ws *Workspace) {
	lean, err := metadataCacheCopy(ws)
	if err != nil {
		logger.Warn("failed to build metadata cache copy", logger.Fields{"workspace_id": ws.ID, "error": err.Error()})
		return
	}
	s.removeSlugMappingLocked(ws.ID)
	s.cache[ws.ID] = lean
	if workspaceReservesSlug(lean) && IsCanonicalWorkspaceSlug(lean.FolderSlug) {
		key := strings.ToLower(lean.FolderSlug)
		if _, exists := s.slugToID[key]; !exists {
			s.slugToID[key] = lean.ID
		}
	}
}

func workspaceReservesSlug(ws *Workspace) bool {
	return ws != nil && ws.Status != StatusTrashed && ws.Status != StatusMissing
}

// reservedTopLevelSlugs are the workspace-root folders that are not
// workspaces (config.AgentsFolderName, config.SkillsFolderName and
// config.SecondBrainFolderNames, slugified), each with what the user is told
// when a name would take it. The notes folder has two: the name it gets now
// and the one it was set up under before.
var reservedTopLevelSlugs = map[string]string{
	"agents":       `"Agents" is reserved for your agents folder. Choose another name.`,
	"skills":       `"Skills" is reserved for your skills folder. Choose another name.`,
	"my-notes":     `"My Notes" is reserved for your notes folder. Choose another name.`,
	"second-brain": `"Second Brain" is reserved for your notes folder. Choose another name.`,
}

// ReservedSlugError refuses a top-level workspace folder that would take one
// of the reserved folders. It matches ErrReservedWorkspaceSlug with errors.Is.
type ReservedSlugError struct {
	Slug string
}

func (e *ReservedSlugError) Error() string {
	return strings.TrimSuffix(reservedTopLevelSlugs[e.Slug], " Choose another name.")
}

func (e *ReservedSlugError) Is(target error) bool {
	return target == ErrReservedWorkspaceSlug
}

// reservedTopLevelSlugFor returns the reserved slug a name or slug would take
// at the top level, or "" when it takes none.
func reservedTopLevelSlugFor(nameOrSlug string) string {
	if strings.TrimSpace(nameOrSlug) == "" {
		return ""
	}
	slug := Slugify(nameOrSlug)
	if _, reserved := reservedTopLevelSlugs[slug]; reserved {
		return slug
	}
	return ""
}

// IsReservedTopLevelSlug reports whether a name or slug would take one of the
// workspace root's reserved folders if used at the top level.
func IsReservedTopLevelSlug(nameOrSlug string) bool {
	return reservedTopLevelSlugFor(nameOrSlug) != ""
}

// ReservedTopLevelSlugMessage is what the user is told when a name or slug
// would take a reserved folder, or "" when it would not.
func ReservedTopLevelSlugMessage(nameOrSlug string) string {
	return reservedTopLevelSlugs[reservedTopLevelSlugFor(nameOrSlug)]
}

// ReservedWorkspaceSlugMessage is what the user is told when err refuses a
// reserved name. An error that does not say which name falls back to Agents.
func ReservedWorkspaceSlugMessage(err error) string {
	var reserved *ReservedSlugError
	if errors.As(err, &reserved) {
		if message := reservedTopLevelSlugs[reserved.Slug]; message != "" {
			return message
		}
	}
	return reservedTopLevelSlugs["agents"]
}

// ReservedTopLevelSlugError returns the error refusing a top-level workspace
// with this name or slug, or nil when the name is free.
func ReservedTopLevelSlugError(nameOrSlug string) error {
	if slug := reservedTopLevelSlugFor(nameOrSlug); slug != "" {
		return &ReservedSlugError{Slug: slug}
	}
	return nil
}

// reservedTopLevelPathErrLocked refuses folderPath when it is one of the
// reserved folders of this store's root. The name is compared by slug, so case
// does not matter (macOS file systems ignore it) and "Second Brain" matches its
// own folder, as "My Notes" does. Only the top level is reserved: a group may hold a workspace
// called "Agents" or "Skills". Callers must hold s.mu.
func (s *FileStore) reservedTopLevelPathErrLocked(folderPath string) error {
	slug := Slugify(filepath.Base(folderPath))
	if _, reserved := reservedTopLevelSlugs[slug]; !reserved {
		return nil
	}
	parent, err := filepath.Abs(filepath.Dir(folderPath))
	if err != nil {
		return nil
	}
	base, err := filepath.Abs(s.basePath)
	if err != nil {
		return nil
	}
	if filepath.Clean(parent) != filepath.Clean(base) {
		return nil
	}
	return &ReservedSlugError{Slug: slug}
}

// removeSlugMappingLocked removes every slug entry owned by id. Callers must
// hold s.mu. Scanning is deliberate: this also cleans a stale pre-rename entry
// if older code left more than one mapping for the workspace.
func (s *FileStore) removeSlugMappingLocked(id string) {
	for slug, workspaceID := range s.slugToID {
		if workspaceID == id {
			delete(s.slugToID, slug)
		}
	}
}

// ResolveSlug returns the workspace currently registered for a canonical slug.
// It never falls back to the ID index after a miss.
func (s *FileStore) ResolveSlug(slug string) (*Workspace, error) {
	if !IsCanonicalWorkspaceSlug(slug) {
		return nil, ErrWorkspaceSlugNotFound
	}
	s.mu.RLock()
	id, ok := s.slugToID[strings.ToLower(slug)]
	s.mu.RUnlock()
	if !ok {
		return nil, ErrWorkspaceSlugNotFound
	}
	ws, err := s.Get(id)
	if err != nil {
		return nil, ErrWorkspaceSlugNotFound
	}
	return ws, nil
}

// metadataCacheCopy clones ws with the heavy embedded fields (chat history, tasks)
// dropped. It reuses the JSON round-trip clone (which also resets the embedded
// lock) but detaches Messages/Tasks first so they are never serialized; the source
// ws is restored before return and left unchanged.
func metadataCacheCopy(ws *Workspace) (*Workspace, error) {
	if ws == nil {
		return nil, nil
	}
	msgs, tasks := ws.Messages, ws.Tasks
	ws.Messages, ws.Tasks = nil, nil
	clone, err := cloneWorkspaceForRebind(ws)
	ws.Messages, ws.Tasks = msgs, tasks
	if err != nil {
		return nil, err
	}
	return clone, nil
}

// List returns all workspace IDs from the in-memory cache.
func (s *FileStore) List() ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ids := make([]string, 0, len(s.idToPath))
	for id := range s.idToPath {
		ids = append(ids, id)
	}
	return ids, nil
}

// DeleteReviewedGroupRequirementOperation removes only an incomplete child
// whose canonical snapshot is bound to the exact reviewed operation and which
// has no live Assistant Program state. It is for host rollback, not a user
// lifecycle shortcut.
func reviewedRollbackHasReciprocalMembership(workspaces map[string]*Workspace, candidate *Workspace) bool {
	if candidate == nil {
		return false
	}
	provenance := candidate.GetTemplateProvenance()
	if provenance == nil || provenance.GroupRequirement == nil {
		return false
	}
	home := workspaces[provenance.GroupRequirement.HomeWorkspaceID]
	if home == nil {
		return false
	}
	state := home.GetAssistantProgramState()
	return state != nil && containsAssistantProjectID(state.LinkedProjectIDs, candidate.ID)
}

func (s *FileStore) DeleteReviewedGroupRequirementOperation(id, operationDigest, operationStatus string) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	relPath, ok := s.idToPath[id]
	if !ok {
		return fmt.Errorf("workspace %s not found", id)
	}
	if !reviewedGroupRequirementOperationOwned(s.cache[id], operationDigest, operationStatus) ||
		protectedAssistantProgramSubtree(s.cache, id) || reviewedRollbackHasReciprocalMembership(s.cache, s.cache[id]) {
		return ErrGroupRequirementProtected
	}
	folderPath := s.resolveFolder(relPath)
	if s.isInsideRoot(folderPath) {
		relativeFolder, err := filepath.Rel(s.basePath, folderPath)
		if err != nil {
			return fmt.Errorf("resolve reviewed operation workspace folder: %w", err)
		}
		root, err := os.OpenRoot(s.basePath)
		if err != nil {
			return fmt.Errorf("open workspace root for reviewed rollback: %w", err)
		}
		defer func() { _ = root.Close() }()
		if err := root.RemoveAll(relativeFolder); err != nil {
			return fmt.Errorf("failed to delete reviewed operation workspace folder: %w", err)
		}
	}
	s.removeFromCacheRecursive(id)
	return nil
}

// reviewedGroupRequirementRemovalOwned verifies the narrow bypass used after a
// user reviewed deletion. It authorizes only the exact Required contract at the
// subtree root; another Required descendant or any live/reciprocal Assistant
// Program state still fails closed.
//
// The snapshot does not have to be structurally valid here. A malformed record
// is still protected from ordinary deletion (HasRequiredGroupRequirement reads
// only the policy), but the host's reviewed deletion is bound to the recorded
// operation digest and to proof of detachment, which is exactly the evidence a
// valid contract needs. Refusing it would leave the workspace undeletable with
// nothing to preserve.
func reviewedGroupRequirementRemovalOwned(workspaces map[string]*Workspace, rootID, operationDigest string) bool {
	candidate := workspaces[rootID]
	if candidate == nil || strings.TrimSpace(operationDigest) == "" ||
		candidate.GetAssistantProjectLink() != nil || candidate.GetAssistantProgramState() != nil ||
		reviewedRollbackHasReciprocalMembership(workspaces, candidate) {
		return false
	}
	provenance := candidate.GetTemplateProvenance()
	if provenance == nil || provenance.GroupRequirement == nil ||
		!strings.EqualFold(strings.TrimSpace(provenance.GroupRequirement.Policy), "required") ||
		provenance.GroupRequirement.OperationDigest != strings.TrimSpace(operationDigest) {
		return false
	}
	pending := map[string]bool{rootID: true}
	for changed := true; changed; {
		changed = false
		for id, workspace := range workspaces {
			if workspace != nil && pending[workspace.ParentID] && !pending[id] {
				pending[id] = true
				changed = true
			}
		}
	}
	for id := range pending {
		if id != rootID && HasRequiredGroupRequirement(workspaces[id]) {
			return false
		}
	}
	return true
}

// Delete removes a workspace from storage by deleting the entire folder.
// This also removes all sub-workspaces (cascading delete).
// Safety: only deletes folders that are inside the workspace root.
// Folders outside the root (e.g., imported project directories) are unregistered but not deleted.
func (s *FileStore) Delete(id string) error {
	return s.deleteWorkspaceFolder(id, "")
}

// DeleteReviewedGroupRequirement removes a detached Required project only when
// its immutable creation-operation digest matches a consumed lifecycle review.
func (s *FileStore) DeleteReviewedGroupRequirement(id, operationDigest string) error {
	return s.deleteWorkspaceFolder(id, operationDigest)
}

func (s *FileStore) deleteWorkspaceFolder(id, reviewedOperationDigest string) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()

	relPath, ok := s.idToPath[id]
	if !ok {
		return fmt.Errorf("workspace %s not found", id)
	}
	if protectedAssistantProgramSubtree(s.cache, id) {
		return ErrAssistantProgramProtected
	}
	if requiredGroupRequirementSubtree(s.cache, id) &&
		!reviewedGroupRequirementRemovalOwned(s.cache, id, reviewedOperationDigest) {
		return ErrGroupRequirementProtected
	}

	folderPath := s.resolveFolder(relPath)

	// Safety check: only delete folders inside the workspace root.
	// Never delete imported/external folders (e.g., user project directories).
	if s.isInsideRoot(folderPath) {
		relativeFolder, err := filepath.Rel(s.basePath, folderPath)
		if err != nil {
			return fmt.Errorf("resolve workspace folder for deletion: %w", err)
		}
		root, err := os.OpenRoot(s.basePath)
		if err != nil {
			return fmt.Errorf("open workspace root for deletion: %w", err)
		}
		defer func() { _ = root.Close() }()
		if err := root.RemoveAll(relativeFolder); err != nil {
			return fmt.Errorf("failed to delete workspace folder: %w", err)
		}
	} else {
		logger.Info("Workspace folder outside root, unregistering without deleting from disk",
			logger.Fields{"id": id, "path": folderPath})
	}

	// Remove this workspace and all children from cache and mappings
	s.removeFromCacheRecursive(id)

	return nil
}

// Trash moves a workspace's folder to the system trash instead of permanently
// deleting it, so the workspace can be restored later. It returns the folder's
// original path and its new location in the trash.
//
// Folders that live outside the managed workspace root are never on-disk
// deleted (the same safety rule as Delete): they are only unregistered, and
// trashedPath is returned empty.
func (s *FileStore) Trash(id string) (originalPath string, trashedPath string, err error) {
	return s.trashWorkspaceFolder(id, "", "", nil)
}

// TrashReviewedGroupRequirement moves a detached Required project to Trash
// only after the host consumed a review bound to this exact contract digest.
func (s *FileStore) TrashReviewedGroupRequirement(id, operationDigest string) (originalPath string, trashedPath string, err error) {
	return s.trashWorkspaceFolder(id, operationDigest, "", nil)
}

func (s *FileStore) trashWorkspaceFolder(id, reviewedOperationDigest, reviewedManagedPath string, reviewedMembers []string) (originalPath string, trashedPath string, err error) {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return "", "", workErr
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()

	relPath, ok := s.idToPath[id]
	if !ok {
		return "", "", fmt.Errorf("workspace %s not found", id)
	}
	if protectedAssistantProgramSubtree(s.cache, id) {
		return "", "", ErrAssistantProgramProtected
	}
	if requiredGroupRequirementSubtree(s.cache, id) &&
		!reviewedGroupRequirementRemovalOwned(s.cache, id, reviewedOperationDigest) {
		return "", "", ErrGroupRequirementProtected
	}
	if reviewedMembers != nil && !slices.Equal(cachedHomeMembers(s.cache, id, nil), reviewedMembers) {
		return "", "", ErrAssistantTopologyConflict
	}

	folderPath := s.resolveFolder(relPath)
	movePath := folderPath
	if reviewedManagedPath != "" {
		movePath, err = s.managedTrashPathLocked(id)
		if err != nil || movePath != reviewedManagedPath {
			return "", "", ErrManagedTrashUnavailable
		}
	}

	if reviewedManagedPath != "" || s.isInsideRoot(folderPath) {
		trashedPath, err = platform.MoveToTrash(movePath)
		if err != nil {
			return "", "", fmt.Errorf("failed to move workspace folder to trash: %w", err)
		}
	} else {
		logger.Info("Workspace folder outside root, unregistering without trashing",
			logger.Fields{"id": id, "path": folderPath})
	}

	// Remove this workspace and all children from cache and mappings; restoring
	// re-registers it via Import.
	s.removeFromCacheRecursive(id)

	return folderPath, trashedPath, nil
}

// RestoreFromTrash moves a previously trashed workspace folder back to its
// original location and re-registers it, returning the restored workspace.
//
// trashedPath may be empty for folders that were only unregistered (outside the
// managed root); in that case the original folder is simply re-imported.
func (s *FileStore) RestoreFromTrash(originalPath, trashedPath string) (*Workspace, error) {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return nil, workErr
	}
	defer release()
	if originalPath == "" {
		return nil, fmt.Errorf("original path is required to restore a workspace")
	}

	// If the folder is already in place (it was only unregistered, never moved
	// off disk), skip the trash retrieval and just re-import. Otherwise bring it
	// back from the system trash — a rename on macOS/Linux, or a Recycle Bin
	// restore on Windows.
	if _, err := os.Stat(originalPath); err == nil {
		if trashedPath != "" {
			if _, trashErr := os.Stat(trashedPath); trashErr == nil {
				return nil, fmt.Errorf("cannot restore workspace: original path already exists at %q while trashed copy still exists at %q", originalPath, trashedPath)
			} else if !os.IsNotExist(trashErr) {
				return nil, fmt.Errorf("cannot verify trashed workspace at %q: %w", trashedPath, trashErr)
			}
		}
	} else if os.IsNotExist(err) {
		if rerr := platform.RestoreFromTrash(originalPath, trashedPath); rerr != nil {
			return nil, rerr
		}
	} else {
		return nil, fmt.Errorf("cannot access original workspace path %q: %w", originalPath, err)
	}

	ws, _, err := s.Import(originalPath)
	if err != nil {
		return nil, fmt.Errorf("failed to re-register restored workspace: %w", err)
	}
	return ws, nil
}

// isInsideRoot checks whether a path is inside the workspace root directory.
func (s *FileStore) isInsideRoot(path string) bool {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	absBase, err := filepath.Abs(s.basePath)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(absBase, absPath)
	if err != nil {
		return false
	}
	// Must be relative (not starting with "..") and not equal to "."
	return !filepath.IsAbs(rel) && rel != "." && (len(rel) < 2 || rel[:2] != "..")
}

// removeFromCacheRecursive removes a workspace and all its children from cache/index.
// Caller must hold s.mu.
func (s *FileStore) removeFromCacheRecursive(id string) {
	// Find and remove all children first
	for childID, ws := range s.cache {
		if ws.ParentID == id {
			s.removeFromCacheRecursive(childID)
		}
	}

	s.removeSlugMappingLocked(id)
	delete(s.cache, id)
	delete(s.idToPath, id)
	s.changes++

	if s.index != nil {
		_ = s.index.Unregister(id)
	}
}

// ListActive returns all active workspaces
func (s *FileStore) ListActive() ([]*Workspace, error) {
	ids, err := s.List()
	if err != nil {
		return nil, err
	}

	var active []*Workspace
	for _, id := range ids {
		ws, err := s.Get(id)
		if err != nil {
			continue // Skip workspaces that fail to load
		}
		if ws.GetStatus() == StatusActive {
			active = append(active, ws)
		}
	}

	return active, nil
}

// GetFilesPath returns the path for storing files for a workspace
func (s *FileStore) GetFilesPath(workspaceID string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()

	slug, ok := s.idToPath[workspaceID]
	if !ok {
		// Fallback for unknown workspaces
		return filepath.Join(s.basePath, workspaceID, FilesDir)
	}
	return filepath.Join(s.resolveFolder(slug), FilesDir)
}

// GetOutputsPath returns the path for auto-saved task results inside the
// workspace's own folder (<workspace>/outputs).
func (s *FileStore) GetOutputsPath(workspaceID string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()

	slug, ok := s.idToPath[workspaceID]
	if !ok {
		// Fallback for unknown workspaces
		return filepath.Join(s.basePath, workspaceID, OutputsDir)
	}
	return filepath.Join(s.resolveFolder(slug), OutputsDir)
}

// Rename changes a workspace's folder name. The workspace ID is preserved.
func (s *FileStore) Rename(id, newName string) error {
	_, err := s.RenameWithSlug(id, newName, "")
	return err
}

// RenameWithSlug renames a workspace's display name and folder slug. Like
// MoveWorkspaceFolder, it returns the old/new absolute paths of every affected
// workspace (the renamed node and, when its folder physically moved, every
// nested member) so callers can fix up path-keyed references.
func (s *FileStore) RenameWithSlug(id, newName, requestedSlug string) ([]MovedWorkspace, error) {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return nil, workErr
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()

	oldRelPath, ok := s.idToPath[id]
	if !ok {
		return nil, fmt.Errorf("workspace %s not found", id)
	}

	newSlug := ""
	if trimmedRequestedSlug := strings.TrimSpace(requestedSlug); trimmedRequestedSlug != "" {
		newSlug = Slugify(trimmedRequestedSlug)
	}
	if newSlug == "" {
		newSlug = Slugify(newName)
	}
	oldFolderPath := s.resolveFolder(oldRelPath)
	parentDir := filepath.Dir(oldFolderPath)
	if conflict := s.globalSlugConflictLocked(newSlug, id, parentDir); conflict != nil {
		return nil, conflict
	}

	// Rename must load the full native record, not persist the lean metadata
	// cache (which can omit history and contains only projected private fields).
	data, err := workspacecontinuity.ReadCanonicalFile(context.Background(), oldFolderPath, WorkspaceConfigFile, maxNativeWorkspaceBytes)
	if err != nil {
		return nil, err
	}
	ws, err := s.workspaceForRead(oldFolderPath, data, id)
	if err != nil {
		return nil, err
	}
	// If the slug hasn't changed, just update the display name.
	if newSlug == filepath.Base(oldFolderPath) {
		ws.Name, ws.FolderSlug = newName, newSlug
		if err := s.persistWorkspaceLocked(ws); err != nil {
			return nil, err
		}
		s.cacheMeta(ws)
		return nil, nil
	}

	// Check if new folder name already exists
	newFolderPath := filepath.Join(parentDir, newSlug)
	if err := s.reservedTopLevelPathErrLocked(newFolderPath); err != nil {
		return nil, err
	}
	if _, err := os.Stat(newFolderPath); err == nil {
		return nil, &FolderSlugConflictError{
			Slug:          newSlug,
			SuggestedSlug: s.nextAvailableWorkspaceSlugLocked(parentDir, newSlug),
			ParentDir:     parentDir,
		}
	}

	// Rename the folder on disk
	if err := os.Rename(oldFolderPath, newFolderPath); err != nil {
		return nil, fmt.Errorf("failed to rename workspace folder: %w", err)
	}

	// Compute new path (keep absolute if original was absolute)
	var newRelPath string
	if filepath.IsAbs(oldRelPath) {
		newRelPath = newFolderPath
	} else {
		relPath, relErr := filepath.Rel(s.basePath, newFolderPath)
		if relErr != nil {
			newRelPath = newSlug
		} else {
			newRelPath = relPath
		}
	}

	// Update the complete record loaded before moving the folder.
	ws.Name = newName
	ws.FolderSlug = newSlug

	// Update mappings first so persistWorkspaceLocked can find the path
	s.idToPath[id] = newRelPath
	s.cacheMeta(ws)

	// Persist updated workspace.json in new location
	if err := s.persistWorkspaceLocked(ws); err != nil {
		return nil, err
	}

	// Update global index
	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         id,
			Name:       newName,
			FolderPath: newRelPath,
			ParentID:   ws.ParentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}

	moved := []MovedWorkspace{{ID: id, OldPath: oldFolderPath, NewPath: newFolderPath}}

	// Renaming the folder physically moved every nested member with it (e.g. a
	// group folder containing members under sub-workspaces/), so rewrite each
	// descendant's path prefix from the old folder root to the new one. This
	// mirrors MoveWorkspaceFolder; without it, members of a renamed group keep
	// stale path mappings and become orphaned.
	for descID := range s.collectDescendantsLocked(id) {
		oldDescRel, ok := s.idToPath[descID]
		if !ok {
			continue
		}
		rel, err := filepath.Rel(oldRelPath, oldDescRel)
		if err != nil {
			continue
		}
		newDescRel := filepath.Join(newRelPath, rel)
		s.idToPath[descID] = newDescRel
		if dws, ok := s.cache[descID]; ok {
			s.registerIndexLocked(dws, newDescRel)
		}
		moved = append(moved, MovedWorkspace{
			ID:      descID,
			OldPath: filepath.Join(oldFolderPath, rel),
			NewPath: s.resolveFolder(newDescRel),
		})
	}

	return moved, nil
}

// Import registers an external workspace folder. If the folder is already under
// the workspaces root, it is registered in-place. Otherwise, it is copied into
// the workspaces root. Returns a warning message if project_path cannot be resolved.
func (s *FileStore) Import(folderPath string) (*Workspace, string, error) {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return nil, "", workErr
	}
	defer release()
	if s.hasLocalConfig() {
		// This legacy copy/register path carries no reviewed receipt or local
		// attachment. The private composition must use the reviewed coordinator.
		return nil, "", ErrReviewedWorkspaceImportRequired
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	// Validate the folder contains a workspace.json
	configPath := filepath.Join(folderPath, WorkspaceConfigFile)
	data, err := os.ReadFile(configPath) // #nosec G304 -- fixed file name in the local folder the user chose to import
	if err != nil {
		return nil, "", fmt.Errorf("invalid workspace folder: %s not found", WorkspaceConfigFile)
	}

	ws, err := FromJSON(data)
	if err != nil {
		return nil, "", fmt.Errorf("invalid workspace.json: %w", err)
	}

	if ws.FolderSlug == "" {
		ws.FolderSlug = Slugify(filepath.Base(folderPath))
	}
	if err := s.preflightImportSlugsLocked(folderPath); err != nil {
		return nil, "", err
	}

	// Determine target location
	absFolder, err := filepath.Abs(folderPath)
	if err != nil {
		return nil, "", fmt.Errorf("failed to resolve folder path: %w", err)
	}
	absBase, err := filepath.Abs(s.basePath)
	if err != nil {
		return nil, "", fmt.Errorf("failed to resolve base path: %w", err)
	}

	// Import Folder resolves symlinks, but the saved root keeps its original
	// spelling (e.g. /var and /private/var on macOS). Register a retained
	// direct child in place instead of trying to copy it over itself.
	if parent := filepath.Dir(absFolder); parent != absBase {
		if resolved, err := filepath.EvalSymlinks(absBase); err == nil && resolved == parent {
			absFolder = filepath.Join(absBase, filepath.Base(absFolder))
		}
	}

	var targetPath string
	isInPlace := false

	// Check if already under workspaces root
	rel, err := filepath.Rel(absBase, absFolder)
	if err == nil && !filepath.IsAbs(rel) && len(rel) >= 2 && rel[:2] != ".." {
		// Already inside basePath — register in-place
		targetPath = absFolder
		isInPlace = true
	}

	if !isInPlace {
		// Copy into workspaces root
		targetPath = filepath.Join(s.basePath, ws.FolderSlug)
	}
	if err := s.reservedTopLevelPathErrLocked(targetPath); err != nil {
		return nil, "", err
	}

	if !isInPlace {
		// Check for conflict
		if _, err := os.Stat(targetPath); err == nil {
			return nil, "", fmt.Errorf("a workspace folder named %q already exists, choose a different name", ws.FolderSlug)
		}

		if err := copyDir(absFolder, targetPath); err != nil {
			return nil, "", fmt.Errorf("failed to copy workspace folder: %w", err)
		}
	}

	// Legacy imports, including children, must not carry a source-device
	// learning claim or a saved single-use execution approval into this store.
	if err := stripImportedLearningTree(targetPath); err != nil {
		return nil, "", err
	}
	ResetImportedDeleteTools(ws)
	StripLearningImportAuthority(ws)

	// Compute relative path for storage
	relPath, err := filepath.Rel(s.basePath, targetPath)
	if err != nil {
		relPath = ws.FolderSlug
	}

	// Register in cache and index
	s.cacheMeta(ws)
	s.idToPath[ws.ID] = relPath

	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         ws.ID,
			Name:       ws.Name,
			FolderPath: relPath,
			ParentID:   ws.ParentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}

	// Import sub-workspaces recursively
	subDir := filepath.Join(targetPath, SubWorkspacesDir)
	if entries, err := os.ReadDir(subDir); err == nil {
		for _, entry := range entries {
			if entry.IsDir() {
				subPath := filepath.Join(subDir, entry.Name())
				s.importSubWorkspace(subPath, ws.ID)
			}
		}
	}

	// Check project_path resolution
	var warning string
	if ws.ProjectPath != "" {
		resolved := filepath.Join(targetPath, ws.ProjectPath)
		if _, err := os.Stat(resolved); err != nil {
			warning = fmt.Sprintf("Project directory not found at resolved path %q — please update the project_path", resolved)
		}
	}

	return ws, warning, nil
}

func (s *FileStore) preflightImportSlugsLocked(rootPath string) error {
	type importSlug struct {
		id   string
		slug string
		path string
	}
	items := make([]importSlug, 0)
	seenIDs := make(map[string]struct{})
	var visit func(string) error
	visit = func(folderPath string) error {
		// #nosec G304 G703 -- folderPath descends from rootPath, an operator-selected
		// workspace import directory (see Import), and the filename is the fixed
		// WorkspaceConfigFile constant.
		data, err := os.ReadFile(filepath.Join(folderPath, WorkspaceConfigFile))
		if err != nil {
			return fmt.Errorf("read imported workspace metadata: %w", err)
		}
		ws, err := FromJSONMetadata(data)
		if err != nil {
			return fmt.Errorf("parse imported workspace metadata: %w", err)
		}
		if _, duplicate := seenIDs[ws.ID]; duplicate {
			return fmt.Errorf("import contains duplicate workspace id %s", ws.ID)
		}
		seenIDs[ws.ID] = struct{}{}
		slug := strings.TrimSpace(ws.FolderSlug)
		if slug == "" {
			slug = Slugify(filepath.Base(folderPath))
		}
		if !IsCanonicalWorkspaceSlug(slug) {
			return fmt.Errorf("workspace %s has non-canonical folder slug %q", ws.ID, slug)
		}
		items = append(items, importSlug{id: ws.ID, slug: slug, path: folderPath})
		children, readErr := os.ReadDir(filepath.Join(folderPath, SubWorkspacesDir))
		if readErr != nil {
			if os.IsNotExist(readErr) {
				return nil
			}
			return readErr
		}
		for _, child := range children {
			if child.IsDir() {
				if err := visit(filepath.Join(folderPath, SubWorkspacesDir, child.Name())); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := visit(rootPath); err != nil {
		return err
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].path == items[j].path {
			return items[i].id < items[j].id
		}
		return items[i].path < items[j].path
	})

	occupied := make(map[string]string, len(s.slugToID)+len(items))
	for slug, id := range s.slugToID {
		if _, replacing := seenIDs[id]; !replacing {
			occupied[slug] = id
		}
	}
	for _, item := range items {
		key := strings.ToLower(item.slug)
		if owner, exists := occupied[key]; exists && owner != item.id {
			return &FolderSlugConflictError{
				Slug:          item.slug,
				SuggestedSlug: nextAvailableSlugFromIndex(occupied, item.slug),
				ParentDir:     filepath.Dir(item.path),
			}
		}
		occupied[key] = item.id
	}
	return nil
}

// importSubWorkspace registers a sub-workspace found during import. Caller must hold s.mu.
func (s *FileStore) importSubWorkspace(folderPath, parentID string) {
	configPath := filepath.Join(folderPath, WorkspaceConfigFile)
	data, err := os.ReadFile(configPath) // #nosec G304 -- fixed file name in a subfolder of the imported folder
	if err != nil {
		return
	}

	ws, err := FromJSON(data)
	if err != nil {
		return
	}

	if ws.FolderSlug == "" {
		ws.FolderSlug = filepath.Base(folderPath)
	}
	ws.ParentID = parentID

	relPath, err := filepath.Rel(s.basePath, folderPath)
	if err != nil {
		return
	}

	s.cacheMeta(ws)
	s.idToPath[ws.ID] = relPath

	if s.index != nil {
		_ = s.index.Register(IndexEntry{
			ID:         ws.ID,
			Name:       ws.Name,
			FolderPath: relPath,
			ParentID:   parentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}

	// Recurse
	subDir := filepath.Join(folderPath, SubWorkspacesDir)
	if entries, err := os.ReadDir(subDir); err == nil {
		for _, entry := range entries {
			if entry.IsDir() {
				s.importSubWorkspace(filepath.Join(subDir, entry.Name()), ws.ID)
			}
		}
	}
}

// copyDir recursively copies a directory tree. Its sources are the folder the
// user chose to import and a store-owned workspace folder being moved; both
// are the user's own local files, so it is not a privilege boundary.
func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)

		if info.IsDir() {
			return os.MkdirAll(target, info.Mode())
		}

		data, err := os.ReadFile(path) // #nosec G122 G304 -- walks the user's own chosen or store-owned folder; see copyDir
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, info.Mode()) // #nosec G703 -- target is dst joined with a path relative to src; see copyDir
	})
}

// SyncWorkspaceInfo is a lightweight workspace summary for sync display.
type SyncWorkspaceInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path,omitempty"`
}

// SyncStatus holds the result of comparing disk state against the primary store.
type SyncStatus struct {
	InSync       bool                `json:"in_sync"`
	Unregistered []SyncWorkspaceInfo `json:"unregistered"`
	Orphaned     []SyncWorkspaceInfo `json:"orphaned"`
}

// CachedWorkspaces returns deep copies of all workspaces currently in the FileStore cache.
// Callers may safely mutate the returned workspaces without affecting the cache.
func (s *FileStore) CachedWorkspaces() map[string]*Workspace {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make(map[string]*Workspace, len(s.cache))
	for id, ws := range s.cache {
		clone, err := cloneWorkspaceForRebind(ws)
		if err != nil {
			logger.Warn("failed to clone cached workspace", logger.Fields{"id": id, "error": err})
			continue
		}
		result[id] = clone
	}
	return result
}

// ClearAll removes all workspaces from the in-memory cache and index.
// This is used during application reset to ensure stale data is not served
// after the workspace directory has been deleted from disk.
func (s *FileStore) ClearAll() {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.changes++
	s.cache = make(map[string]*Workspace)
	s.idToPath = make(map[string]string)
	s.slugToID = make(map[string]string)

	if s.index != nil {
		_ = s.index.Rebuild()
	}
}

// Close releases resources held by the FileStore, including the index database.
func (s *FileStore) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.index != nil {
		return s.index.Close()
	}
	return nil
}

// GetWorkspaceAgent returns a workspace-local agent snapshot, or (nil, false, nil)
// when the workspace has no snapshot for the named agent.
func (s *FileStore) GetWorkspaceAgent(workspaceID, agentName string) (*agent.Agent, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	path, ok := s.idToPath[workspaceID]
	if !ok {
		return nil, false, fmt.Errorf("workspace %s not found", workspaceID)
	}
	folder := s.resolveFolder(path)
	if s.localConfig != nil {
		ag, err := s.localConfig.ReadAgentFile(context.Background(), folder, workspaceID, agentName)
		if errors.Is(err, workspacecontinuity.ErrIncomplete) {
			return nil, false, nil
		}
		if err == nil && s.localConfig.native(context.Background(), workspaceID) == nil {
			migrateSnapshotAppearance(folder, agentName, ag)
		}
		return ag, err == nil, err
	}
	return readWorkspaceAgent(folder, agentName)
}

// SaveWorkspaceAgent writes an agent snapshot inside the workspace folder.
func (s *FileStore) SaveWorkspaceAgent(workspaceID, agentName string, ag *agent.Agent) error {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return workErr
	}
	defer release()
	s.mu.RLock()
	defer s.mu.RUnlock()
	path, ok := s.idToPath[workspaceID]
	if !ok {
		return fmt.Errorf("workspace %s not found", workspaceID)
	}
	folder := s.resolveFolder(path)
	if s.localConfig != nil {
		if ag == nil {
			return ErrLocalConfigInvalid
		}
		ag.EnsureAppearance()
		return s.localConfig.WriteAgentFile(context.Background(), folder, workspaceID, agentName, ag)
	}
	return writeWorkspaceAgent(folder, agentName, ag)
}

// GetIndex returns the root-scoped workspace index (may be nil). Read under the
// lock: SetBasePath swaps in the target root's index and closes the old handle.
func (s *FileStore) GetIndex() *Index {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.index
}

// resolveFolder converts a path from idToPath to an absolute folder path.
// Paths from SaveAt are absolute; paths from Save are relative to basePath.
func (s *FileStore) resolveFolder(path string) string {
	if filepath.IsAbs(path) {
		return path
	}
	return filepath.Join(s.basePath, path)
}

// GetFolderPath returns the absolute folder path for a workspace
func (s *FileStore) GetFolderPath(workspaceID string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	slug, ok := s.idToPath[workspaceID]
	if !ok {
		return "", fmt.Errorf("workspace %s not found", workspaceID)
	}
	return s.resolveFolder(slug), nil
}

// persistWorkspaceLocked writes workspace.json to disk. Caller must hold s.mu.
func (s *FileStore) persistWorkspaceLocked(ws *Workspace) error {
	relPath, ok := s.idToPath[ws.ID]
	if !ok {
		relPath = ws.FolderSlug
	}
	configPath := filepath.Join(s.resolveFolder(relPath), WorkspaceConfigFile)
	_, err := s.writeWorkspaceConfigLocked(ws, configPath)
	return err
}

// getNestingDepth returns the nesting depth of a workspace by traversing ParentID.
// Caller must hold s.mu (read or write).
func (s *FileStore) getNestingDepth(id string) int {
	depth := 0
	current := id
	for current != "" {
		depth++
		ws, ok := s.cache[current]
		if !ok {
			break
		}
		current = ws.ParentID
	}
	return depth
}

// migrateIfNeeded checks if the workspace needs migration and returns true if so.
func (s *FileStore) migrateIfNeeded(ws *Workspace, _ string) bool {
	needsPersist := false

	// If scheduled tasks were migrated to task schedules
	if len(ws.ScheduledTasks) > 0 {
		ws.ClearLegacyScheduledTasks()
		needsPersist = true
	}

	// Backfill assignment provenance on tasks that predate it. This stamps
	// legacy_unknown without touching existing assignees (Task.To).
	if backfillTaskAssignmentProvenance(ws) {
		needsPersist = true
	}

	return needsPersist
}

// persistMigration saves a migrated workspace back to disk.
func (s *FileStore) persistMigration(ws *Workspace, configPath string) {
	if _, err := s.writeWorkspaceConfigLocked(ws, configPath); err != nil {
		logger.Error("failed to persist migrated workspace", logger.Fields{"workspace_id": ws.ID, "err": err})
		return
	}
	logger.Info("Successfully persisted migration for workspace", logger.Fields{"workspace_id": ws.ID})
}

type workspaceSlugMigrationEntry struct {
	id               string
	preMigrationPath string
	targetSlug       string
}

// ReconcileReservedSlugs moves folder-backed workspaces away from slugs already
// owned by another registered primary-store workspace. It is used when SQLite
// and FileStore are joined after their independent startup inventories.
func (s *FileStore) ReconcileReservedSlugs(reserved map[string]string) ([][]MovedWorkspace, error) {
	type candidate struct {
		id   string
		path string
		slug string
		name string
	}
	cache := s.CachedWorkspaces()
	candidates := make([]candidate, 0, len(cache))
	for id, ws := range cache {
		if !workspaceReservesSlug(ws) {
			continue
		}
		folderPath, err := s.GetFolderPath(id)
		if err != nil {
			return nil, err
		}
		candidates = append(candidates, candidate{id: id, path: folderPath, slug: ws.FolderSlug, name: ws.Name})
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].path == candidates[j].path {
			return candidates[i].id < candidates[j].id
		}
		return candidates[i].path < candidates[j].path
	})

	diskIDs := make(map[string]struct{}, len(candidates))
	for _, item := range candidates {
		diskIDs[item.id] = struct{}{}
	}
	occupied := make(map[string]string, len(reserved)+len(candidates))
	for slug, id := range reserved {
		// Disk is canonical for folder-backed rows. Do not reserve that row's
		// stale SQLite slug before its current folder slug is published below.
		if _, folderBacked := diskIDs[id]; folderBacked {
			continue
		}
		if IsCanonicalWorkspaceSlug(slug) {
			occupied[strings.ToLower(slug)] = id
		}
	}
	// Reserve every disk base before suffix assignment.
	for _, item := range candidates {
		key := strings.ToLower(item.slug)
		if _, exists := occupied[key]; !exists {
			occupied[key] = item.id
		}
	}

	allMoved := make([][]MovedWorkspace, 0)
	for _, item := range candidates {
		key := strings.ToLower(item.slug)
		owner := occupied[key]
		if owner == "" || owner == item.id {
			occupied[key] = item.id
			continue
		}

		target := ""
		for suffix := 2; suffix < 1002; suffix++ {
			candidateSlug := appendWorkspaceSlugSuffix(item.slug, suffix)
			if _, used := occupied[strings.ToLower(candidateSlug)]; used {
				continue
			}
			if _, err := s.ResolveSlug(candidateSlug); err == nil {
				continue
			}
			candidatePath := filepath.Join(filepath.Dir(item.path), candidateSlug)
			if exists, err := pathExists(candidatePath); err != nil || exists {
				continue
			}
			target = candidateSlug
			break
		}
		if target == "" {
			return nil, fmt.Errorf("workspace %s has no available suffix for slug %q", item.id, item.slug)
		}
		moved, err := s.RenameWithSlug(item.id, item.name, target)
		if err != nil {
			return nil, fmt.Errorf("workspace %s failed global slug reconciliation: %w", item.id, err)
		}
		occupied[strings.ToLower(target)] = item.id
		allMoved = append(allMoved, moved)
	}
	return allMoved, nil
}

// reconcileWorkspaceSlugsLocked upgrades the folder-backed registration set to
// one canonical global slug namespace. It inventories every workspace before
// changing disk, reserves all base slugs before assigning suffixes, and applies
// changes deepest-first so renaming a group cannot invalidate a pending child
// operation. Callers must hold s.mu or be constructing an unpublished store.
func (s *FileStore) reconcileWorkspaceSlugsLocked() (bool, error) {
	if len(s.cache) == 0 {
		return false, nil
	}

	groups := make(map[string][]workspaceSlugMigrationEntry)
	for id, ws := range s.cache {
		if s.localConfig != nil && s.localConfig.native(context.Background(), id) != nil {
			continue // Discovery is not permission to migrate a copied folder.
		}
		pathValue, ok := s.idToPath[id]
		if !ok {
			return false, fmt.Errorf("workspace %s has no registered folder", id)
		}
		folderPath := s.resolveFolder(pathValue)
		sourceSlug := strings.TrimSpace(ws.FolderSlug)
		if sourceSlug == "" {
			sourceSlug = filepath.Base(folderPath)
		}
		desired := Slugify(sourceSlug)
		groups[desired] = append(groups[desired], workspaceSlugMigrationEntry{
			id:               id,
			preMigrationPath: filepath.Clean(folderPath),
			targetSlug:       desired,
		})
	}

	groupSlugs := make([]string, 0, len(groups))
	for slug := range groups {
		groupSlugs = append(groupSlugs, slug)
	}
	sort.Strings(groupSlugs)

	// Reserve every existing base first. This prevents a duplicate "reports"
	// group from taking reports-2 when an unrelated workspace already owns it.
	occupied := make(map[string]string, len(groups))
	for _, slug := range groupSlugs {
		entries := groups[slug]
		sort.Slice(entries, func(i, j int) bool {
			if entries[i].preMigrationPath == entries[j].preMigrationPath {
				return entries[i].id < entries[j].id
			}
			return entries[i].preMigrationPath < entries[j].preMigrationPath
		})
		groups[slug] = entries
		occupied[strings.ToLower(slug)] = entries[0].id
	}

	assignments := make([]workspaceSlugMigrationEntry, 0, len(s.cache))
	for _, slug := range groupSlugs {
		entries := groups[slug]
		assignments = append(assignments, entries[0])
		for i := 1; i < len(entries); i++ {
			entry := entries[i]
			entry.targetSlug = nextAvailableMigrationSlug(slug, filepath.Dir(entry.preMigrationPath), entry.preMigrationPath, occupied)
			occupied[strings.ToLower(entry.targetSlug)] = entry.id
			assignments = append(assignments, entry)
		}
	}

	changed := make([]workspaceSlugMigrationEntry, 0)
	for _, entry := range assignments {
		ws := s.cache[entry.id]
		if ws == nil {
			continue
		}
		if ws.FolderSlug != entry.targetSlug || filepath.Base(entry.preMigrationPath) != entry.targetSlug {
			changed = append(changed, entry)
		}
	}
	if len(changed) == 0 {
		return false, nil
	}

	// Preflight every final destination before the first mutation.
	for _, entry := range changed {
		targetPath := filepath.Join(filepath.Dir(entry.preMigrationPath), entry.targetSlug)
		if filepath.Clean(targetPath) == entry.preMigrationPath {
			continue
		}
		exists, err := pathExists(targetPath)
		if err != nil {
			return false, fmt.Errorf("workspace %s cannot inspect target folder %q: %w", entry.id, filepath.Base(targetPath), err)
		}
		if exists {
			return false, fmt.Errorf("workspace %s cannot migrate slug to %q because that folder already exists", entry.id, entry.targetSlug)
		}
	}

	// Children first. currentPaths is rewritten after every parent move, making
	// the operation restart-safe even when both a group and one of its members
	// need new slugs.
	sort.Slice(changed, func(i, j int) bool {
		depthI := strings.Count(changed[i].preMigrationPath, string(filepath.Separator))
		depthJ := strings.Count(changed[j].preMigrationPath, string(filepath.Separator))
		if depthI != depthJ {
			return depthI > depthJ
		}
		if changed[i].preMigrationPath == changed[j].preMigrationPath {
			return changed[i].id < changed[j].id
		}
		return changed[i].preMigrationPath < changed[j].preMigrationPath
	})
	currentPaths := make(map[string]string, len(s.idToPath))
	for id, pathValue := range s.idToPath {
		currentPaths[id] = s.resolveFolder(pathValue)
	}

	for _, entry := range changed {
		oldPath := filepath.Clean(currentPaths[entry.id])
		newPath := filepath.Join(filepath.Dir(oldPath), entry.targetSlug)
		configPath := filepath.Join(oldPath, WorkspaceConfigFile)
		data, err := os.ReadFile(configPath)
		if err != nil {
			return false, fmt.Errorf("workspace %s cannot read metadata in folder %q: %w", entry.id, filepath.Base(oldPath), err)
		}
		full, err := s.workspaceForRead(oldPath, data, entry.id)
		if err != nil {
			return false, fmt.Errorf("workspace %s has invalid metadata in folder %q: %w", entry.id, filepath.Base(oldPath), err)
		}
		full.FolderSlug = entry.targetSlug
		// Persist intent before moving the folder. If the rename fails, the next
		// startup observes the intended slug and retries rather than adding a
		// second suffix.
		if _, err := s.writeWorkspaceConfigLocked(full, configPath); err != nil {
			return false, fmt.Errorf("workspace %s cannot persist migrated slug in folder %q: %w", entry.id, filepath.Base(oldPath), err)
		}
		if filepath.Clean(newPath) != oldPath {
			if err := os.Rename(oldPath, newPath); err != nil {
				return false, fmt.Errorf("workspace %s cannot rename folder %q to %q: %w", entry.id, filepath.Base(oldPath), filepath.Base(newPath), err)
			}
			for id, candidate := range currentPaths {
				rel, relErr := filepath.Rel(oldPath, candidate)
				if relErr == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
					currentPaths[id] = filepath.Join(newPath, rel)
				}
			}
		}
		currentPaths[entry.id] = newPath
	}

	return true, nil
}

func nextAvailableMigrationSlug(baseSlug, parentDir, ownPath string, occupied map[string]string) string {
	baseSlug = Slugify(baseSlug)
	const maxAttempts = 1000
	for suffix := 2; suffix < 2+maxAttempts; suffix++ {
		candidate := appendWorkspaceSlugSuffix(baseSlug, suffix)
		if _, used := occupied[strings.ToLower(candidate)]; used {
			continue
		}
		target := filepath.Join(parentDir, candidate)
		if filepath.Clean(target) == filepath.Clean(ownPath) {
			return candidate
		}
		if exists, err := pathExists(target); err == nil && !exists {
			return candidate
		}
	}
	return appendWorkspaceSlugSuffix(baseSlug, int(time.Now().UnixNano()))
}

// loadCache scans workspace directories and loads all workspaces into memory.
func (s *FileStore) loadCache() error {
	return s.loadWorkspacesFromDir(s.basePath, 0, "")
}

// Reload rebuilds the in-memory cache and index from disk. Physical folder
// location is the source of truth for grouping, so this is how the store picks
// up structural changes made outside the running process (e.g. folders that
// arrived via git pull, a cloud-sync client, or manual reorganization).
func (s *FileStore) Reload() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.changes++
	s.cache = make(map[string]*Workspace)
	s.idToPath = make(map[string]string)
	s.slugToID = make(map[string]string)
	if err := s.loadCache(); err != nil {
		return err
	}
	if changed, err := s.reconcileWorkspaceSlugsLocked(); err != nil {
		return err
	} else if changed {
		s.cache = make(map[string]*Workspace)
		s.idToPath = make(map[string]string)
		s.slugToID = make(map[string]string)
		if err := s.loadCache(); err != nil {
			return err
		}
	}
	if err := s.rebuildIndexFromCache(); err != nil {
		logger.Warn("Failed to rebuild workspace index during reload", logger.Fields{"error": err.Error()})
	}
	return nil
}

// RootChange describes the live state a SetBasePath call replaced. It gives
// callers enough to reconcile their own mirrors (e.g. the session store) against
// the new root without re-walking the old one.
type RootChange struct {
	// PreviousRoot is the absolute root the store served before the call.
	PreviousRoot string
	// PreviousFolders maps workspace ID → the absolute folder path the store
	// resolved for it under PreviousRoot, captured atomically with the switch.
	// Empty when Switched is false.
	PreviousFolders map[string]string
	// Switched reports whether the root actually changed. False means the
	// requested root was already active and the store reloaded in place.
	Switched bool
}

// SetBasePath re-points the live store at a different workspace root, replacing
// basePath, the metadata cache, the ID→path map, and the root-scoped index as
// one consistent state. This is the live equivalent of restarting the process
// against that root: the target tree is scanned with the same recursive
// workspace.json and physical-grouping rules NewFileStore uses, and nothing on
// disk is moved, copied, renamed, or deleted under either root.
//
// The target root is fully prepared before anything is published, so a
// preparation failure (unusable path, unreadable tree) leaves the current root,
// cache, and index untouched and usable. The previous root's index handle is
// released after the swap.
//
// Re-applying the currently active root is not a no-op: it performs a real
// Reload so folders that arrived out of band are discovered, reusing the
// already-open index instead of rebuilding a second handle on the same database.
func (s *FileStore) SetBasePath(newBasePath string) (RootChange, error) {
	release, workErr := s.enterContinuityWork()
	if workErr != nil {
		return RootChange{}, workErr
	}
	defer release()
	target, err := normalizeWorkspaceRootPath(newBasePath)
	if err != nil {
		return RootChange{}, err
	}

	s.mu.RLock()
	current := s.basePath
	s.mu.RUnlock()

	if sameWorkspaceRoot(current, target) {
		if err := s.Reload(); err != nil {
			return RootChange{}, err
		}
		return RootChange{PreviousRoot: current}, nil
	}

	// Prepare the target root off-lock and in a scratch store, so any failure
	// below returns without having touched the live state.
	if err := os.MkdirAll(target, 0o750); err != nil {
		return RootChange{}, fmt.Errorf("failed to create workspace directory: %w", err)
	}
	info, err := os.Stat(target)
	if err != nil {
		return RootChange{}, fmt.Errorf("failed to access workspace directory: %w", err)
	}
	if !info.IsDir() {
		return RootChange{}, fmt.Errorf("workspace directory %q is not a directory", target)
	}

	staged := s.discoveryPolicy.emptyStore(target)
	if err := staged.loadCache(); err != nil {
		return RootChange{}, fmt.Errorf("failed to load workspace cache: %w", err)
	}
	if changed, err := staged.reconcileWorkspaceSlugsLocked(); err != nil {
		return RootChange{}, fmt.Errorf("failed to reconcile workspace slugs: %w", err)
	} else if changed {
		staged.cache = make(map[string]*Workspace)
		staged.idToPath = make(map[string]string)
		staged.slugToID = make(map[string]string)
		if err := staged.loadCache(); err != nil {
			return RootChange{}, fmt.Errorf("failed to reload reconciled workspace cache: %w", err)
		}
	}
	// A missing index is degraded but usable — NewFileStore treats it the same
	// way — so an index failure must not abandon an otherwise-loaded root.
	if idx, idxErr := NewIndex(target); idxErr != nil {
		logger.Warn("Failed to open workspace index for new root, continuing without it",
			logger.Fields{"error": idxErr.Error()})
	} else {
		staged.index = idx
		if err := staged.rebuildIndexFromCache(); err != nil {
			logger.Warn("Failed to rebuild workspace index for new root", logger.Fields{"error": err.Error()})
		}
	}

	s.mu.Lock()
	change := RootChange{
		PreviousRoot:    s.basePath,
		PreviousFolders: s.folderPathsLocked(),
		Switched:        true,
	}
	previousIndex := s.index
	s.changes++
	s.basePath = staged.basePath
	s.cache = staged.cache
	s.idToPath = staged.idToPath
	s.slugToID = staged.slugToID
	s.index = staged.index
	// Release the previous root's handle inside the critical section: every
	// internal index user runs under s.mu, so closing here means none of them
	// can be holding the old handle when it goes away.
	if previousIndex != nil {
		if err := previousIndex.Close(); err != nil {
			logger.Warn("Failed to close previous workspace index", logger.Fields{"error": err.Error()})
		}
	}
	s.mu.Unlock()

	logger.Info("Workspace root switched", logger.Fields{
		"previous_workspaces": len(change.PreviousFolders),
		"loaded_workspaces":   len(staged.cache),
	})

	return change, nil
}

// RegisteredFolderPaths snapshots the live file-store registrations for
// read-only scope checks. It does not discover or adopt anything from disk.
func (s *FileStore) RegisteredFolderPaths() map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.folderPathsLocked()
}

// folderPathsLocked snapshots the absolute folder path of every registered
// workspace. Callers must hold s.mu.
func (s *FileStore) folderPathsLocked() map[string]string {
	paths := make(map[string]string, len(s.idToPath))
	for id, relPath := range s.idToPath {
		paths[id] = s.resolveFolder(relPath)
	}
	return paths
}

// normalizeWorkspaceRootPath cleans a caller-supplied root into an absolute path.
func normalizeWorkspaceRootPath(path string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return "", errors.New("workspace root path is required")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("failed to resolve workspace root: %w", err)
	}
	return filepath.Clean(abs), nil
}

// sameWorkspaceRoot reports whether two paths address the same root directory.
// Symlinks are resolved where possible so a store built against /var/folders/…
// recognizes the same directory presented as /private/var/folders/….
func sameWorkspaceRoot(a, b string) bool {
	return canonicalWorkspaceRoot(a) == canonicalWorkspaceRoot(b)
}

func canonicalWorkspaceRoot(path string) string {
	cleaned := filepath.Clean(strings.TrimSpace(path))
	if abs, err := filepath.Abs(cleaned); err == nil {
		cleaned = abs
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved
	}
	return cleaned
}

// rebuildIndexFromCache repopulates the index from the in-memory cache, which
// loadCache has just filled from disk. This avoids a second disk walk + JSON
// parse versus index.Rebuild (which re-scans disk). It is exact for normal
// layouts — loadCache and a disk rebuild derive the same id/name/folder_path/
// parent/updated_at for every workspace — and stays consistent with the cache on
// pathological duplicate IDs (last-wins). No-op when no index is configured.
// Callers must hold s.mu (or run single-threaded, as during construction).
func (s *FileStore) rebuildIndexFromCache() error {
	if s.index == nil {
		return nil
	}
	entries := make([]IndexEntry, 0, len(s.cache))
	for id, ws := range s.cache {
		entries = append(entries, IndexEntry{
			ID:         id,
			Name:       ws.Name,
			FolderPath: s.idToPath[id],
			ParentID:   ws.ParentID,
			UpdatedAt:  ws.UpdatedAt,
		})
	}
	return s.index.RebuildFromEntries(entries)
}

// loadWorkspacesFromDir recursively loads workspaces from a directory. parentID
// is the ID of the workspace whose sub-workspaces/ directory is being scanned
// (empty at the root); it becomes the authoritative parent of every workspace
// found directly in dir.
func (s *FileStore) loadWorkspacesFromDir(dir string, depth int, parentID string) error {
	if depth > MaxNestingDepth {
		return nil // Stop recursing beyond max depth
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}

		folderPath := filepath.Join(dir, entry.Name())
		configPath := filepath.Join(folderPath, WorkspaceConfigFile)

		// Check if this directory contains a workspace.json
		data, err := os.ReadFile(configPath) // #nosec G304 -- fixed file name in a folder found scanning the store's own directory
		if err != nil {
			continue // Not a workspace folder, skip
		}

		// Boot parses metadata only: the cache is metadata-only, so building chat
		// history for every workspace just to drop it is wasted work (item 3.0/C).
		ws, err := FromJSONMetadata(data)
		guarded := s.continuity != nil && HasContinuityCheckpoint(folderPath)
		if err != nil {
			if s.localConfig != nil || guarded {
				continue // Unreviewed/corrupt inputs are not ours to quarantine.
			}
			// Quarantine the corrupt file so it isn't silently skipped on
			// every subsequent boot. The renamed file remains for forensic
			// recovery; the workspace will surface as unregistered.
			quarantinePath := fmt.Sprintf("%s.corrupt-%d", configPath, time.Now().UnixNano())
			if renameErr := os.Rename(configPath, quarantinePath); renameErr != nil {
				logger.Error("Failed to quarantine corrupt workspace file", logger.Fields{
					"file":         configPath,
					"parse_error":  err.Error(),
					"rename_error": renameErr.Error(),
				})
			} else {
				logger.Error("Quarantined corrupt workspace file", logger.Fields{
					"file":           configPath,
					"quarantined_to": quarantinePath,
					"parse_error":    err.Error(),
				})
			}
			continue
		}

		// An HQ can be reset before the first checkpoint. Its assistant marker
		// alone would trigger orphan recovery even if the designation was lost.
		_, hasAssistant := ws.SharedData["personal_assistant_presentation"]
		retainedHQ := s.requireHQImport && (strings.TrimSpace(ws.Designation) == "personal_hq" || hasAssistant)
		// Check ownership before migrations, indexing and child discovery.
		if (guarded || retainedHQ) && (s.continuity == nil || !s.continuity.AdmitDiscovered(ws.ID)) {
			continue
		}

		// Ensure FolderSlug is set
		if ws.FolderSlug == "" {
			ws.FolderSlug = entry.Name()
		}

		// Physical folder location is the source of truth for grouping: derive
		// the parent from where this folder physically lives, overriding any
		// stale parent_id in workspace.json (e.g. after the folder was moved on
		// disk or synced from another machine).
		ws.ParentID = parentID

		// Run migrations. A migration rewrites workspace.json, so re-parse with the
		// full record (chat history included) before persisting — the metadata-only
		// ws has no Messages and would otherwise wipe them from disk.
		canMigrate := s.localConfig == nil || s.localConfig.native(context.Background(), ws.ID) == nil
		if canMigrate && s.migrateIfNeeded(ws, configPath) {
			if full, ferr := s.workspaceForRead(folderPath, data, ws.ID); ferr == nil {
				if full.FolderSlug == "" {
					full.FolderSlug = entry.Name()
				}
				full.ParentID = parentID
				if s.migrateIfNeeded(full, configPath) {
					s.persistMigration(full, configPath)
				}
			} else {
				logger.Warn("Failed to re-parse workspace for migration persist", logger.Fields{
					"file":  configPath,
					"error": ferr.Error(),
				})
			}
		}

		ws, err = s.cachePrivateConfig(ws)
		if err != nil {
			return err
		}

		ws.retireLegacyFiling(folderPath)

		// Compute relative path from basePath
		relPath, err := filepath.Rel(s.basePath, folderPath)
		if err != nil {
			relPath = entry.Name()
		}

		s.cacheMeta(ws)
		s.idToPath[ws.ID] = relPath

		// Recurse into sub-workspaces directory; the current workspace becomes
		// the authoritative parent of anything nested beneath it.
		subDir := filepath.Join(folderPath, SubWorkspacesDir)
		if err := s.loadWorkspacesFromDir(subDir, depth+1, ws.ID); err != nil {
			logger.Warn("Failed to load sub-workspaces", logger.Fields{
				"dir":   subDir,
				"error": err.Error(),
			})
		}
	}

	return nil
}

// InMemoryStore implements Store using in-memory storage (for testing)
type InMemoryStore struct {
	workspaces map[string]*Workspace
	slugToID   map[string]string
	agents     map[string]map[string]*agent.Agent // workspaceID → agentName → snapshot
	mu         sync.RWMutex
	locks      LockTable
}

// NewInMemoryStore creates a new in-memory workspace store
func NewInMemoryStore() *InMemoryStore {
	return &InMemoryStore{
		workspaces: make(map[string]*Workspace),
		slugToID:   make(map[string]string),
		agents:     make(map[string]map[string]*agent.Agent),
	}
}

// Lock acquires a per-workspace write lock used to serialize Update calls.
func (s *InMemoryStore) Lock(wsID string) func() { return s.locks.Lock(wsID) }

// Update applies fn to the workspace and persists the result, atomic against
// other Update calls on the same workspace. See Store.Update.
func (s *InMemoryStore) Update(wsID string, fn func(*Workspace) error) error {
	return CanonicalUpdate(s, wsID, fn)
}

// GetWorkspaceAgent returns an in-memory snapshot of a workspace-local agent.
func (s *InMemoryStore) GetWorkspaceAgent(workspaceID, agentName string) (*agent.Agent, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	byName, ok := s.agents[workspaceID]
	if !ok {
		return nil, false, nil
	}
	ag, ok := byName[strings.ToLower(strings.TrimSpace(agentName))]
	if !ok {
		return nil, false, nil
	}
	return ag, true, nil
}

// SaveWorkspaceAgent stores an in-memory snapshot of a workspace-local agent.
func (s *InMemoryStore) SaveWorkspaceAgent(workspaceID, agentName string, ag *agent.Agent) error {
	if ag == nil {
		return errors.New("nil agent")
	}
	key := strings.ToLower(strings.TrimSpace(agentName))
	if key == "" {
		return errors.New("agent name is empty")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	byName, ok := s.agents[workspaceID]
	if !ok {
		byName = make(map[string]*agent.Agent)
		s.agents[workspaceID] = byName
	}
	byName[key] = ag
	return nil
}

// Save stores an independent snapshot, preserving Go-typed fixture values.
func (s *InMemoryStore) Save(source *Workspace) error {
	ws, err := cloneInMemoryWorkspace(source)
	if err != nil {
		return err
	}
	if ws.FolderSlug == "" && strings.TrimSpace(ws.Name) != "" {
		ws.FolderSlug = Slugify(ws.Name)
		source.mu.Lock()
		source.FolderSlug = ws.FolderSlug
		source.mu.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if workspaceReservesSlug(ws) && ws.FolderSlug != "" {
		key := strings.ToLower(ws.FolderSlug)
		if owner, exists := s.slugToID[key]; exists && owner != ws.ID {
			return &FolderSlugConflictError{
				Slug:          ws.FolderSlug,
				SuggestedSlug: nextAvailableSlugFromIndex(s.slugToID, ws.FolderSlug),
			}
		}
	}
	for slug, id := range s.slugToID {
		if id == ws.ID {
			delete(s.slugToID, slug)
		}
	}
	s.workspaces[ws.ID] = ws
	if workspaceReservesSlug(ws) && IsCanonicalWorkspaceSlug(ws.FolderSlug) {
		key := strings.ToLower(ws.FolderSlug)
		if _, exists := s.slugToID[key]; !exists {
			s.slugToID[key] = ws.ID
		}
	}
	return nil
}

// Get returns an independent workspace snapshot by ID.
func (s *InMemoryStore) Get(id string) (*Workspace, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ws, ok := s.workspaces[id]
	if !ok {
		return nil, fmt.Errorf("workspace %s not found", id)
	}

	return cloneInMemoryWorkspace(ws)
}

// ResolveSlug returns the current workspace for a canonical slug without ID
// fallback.
func (s *InMemoryStore) ResolveSlug(slug string) (*Workspace, error) {
	if !IsCanonicalWorkspaceSlug(slug) {
		return nil, ErrWorkspaceSlugNotFound
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	id, ok := s.slugToID[strings.ToLower(slug)]
	if !ok {
		return nil, ErrWorkspaceSlugNotFound
	}
	ws, ok := s.workspaces[id]
	if !ok {
		return nil, ErrWorkspaceSlugNotFound
	}
	return cloneInMemoryWorkspace(ws)
}

// List returns all workspace IDs
func (s *InMemoryStore) List() ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	ids := make([]string, 0, len(s.workspaces))
	for id := range s.workspaces {
		ids = append(ids, id)
	}

	return ids, nil
}

// Delete removes a workspace
func (s *InMemoryStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, ok := s.workspaces[id]; !ok {
		return fmt.Errorf("workspace %s not found", id)
	}
	if protectedAssistantProgramSubtree(s.workspaces, id) {
		return ErrAssistantProgramProtected
	}
	if requiredGroupRequirementSubtree(s.workspaces, id) {
		return ErrGroupRequirementProtected
	}

	delete(s.workspaces, id)
	for slug, workspaceID := range s.slugToID {
		if workspaceID == id {
			delete(s.slugToID, slug)
		}
	}
	return nil
}

// TrashSupported reports that the in-memory store can soft-delete: there is no
// folder to move, so trashing is always just a status flip.
func (s *InMemoryStore) TrashSupported() bool { return s != nil }

// Trash soft-deletes a workspace the way SyncStore.Trash does on a real
// install: the record stays, marked trashed, and stops reserving its slug.
// Same protection rules as Delete. It exists so the lifecycle paths that trash
// (a reviewed Home removal, for one) can be exercised without a disk or a
// system Trash.
func (s *InMemoryStore) Trash(id string) error {
	return s.TrashReviewedHome(id, nil)
}

func (s *InMemoryStore) TrashReviewedHome(id string, members []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	ws, ok := s.workspaces[id]
	if !ok || ws == nil {
		return fmt.Errorf("workspace %s not found", id)
	}
	if ws.Status == StatusTrashed {
		return fmt.Errorf("workspace %s is already in the trash", id)
	}
	if protectedAssistantProgramSubtree(s.workspaces, id) {
		return ErrAssistantProgramProtected
	}
	if requiredGroupRequirementSubtree(s.workspaces, id) {
		return ErrGroupRequirementProtected
	}

	if members != nil && !slices.Equal(cachedHomeMembers(s.workspaces, id, nil), members) {
		return ErrAssistantTopologyConflict
	}
	ws.SetSharedData(TrashSharedDataKey, map[string]any{
		"deleted_at": time.Now().UTC().Format(time.RFC3339),
	})
	for _, member := range members {
		s.workspaces[member].Status = StatusTrashed
	}
	ws.Status = StatusTrashed
	for slug, workspaceID := range s.slugToID {
		if workspaceID == id || slices.Contains(members, workspaceID) {
			delete(s.slugToID, slug)
		}
	}
	return nil
}

func protectedAssistantProgramSubtree(workspaces map[string]*Workspace, rootID string) bool {
	pending := map[string]bool{rootID: true}
	for changed := true; changed; {
		changed = false
		for id, candidate := range workspaces {
			if candidate != nil && pending[candidate.ParentID] && !pending[id] {
				pending[id] = true
				changed = true
			}
		}
	}
	for id := range pending {
		candidate := workspaces[id]
		if candidate != nil && (candidate.AssistantProgramState != nil || candidate.AssistantProjectLink != nil) {
			return true
		}
	}
	return false
}

// DeleteReviewedGroupRequirementOperation removes an exact operation-owned
// incomplete child while retaining ordinary Required lifecycle protection.
func (s *InMemoryStore) DeleteReviewedGroupRequirementOperation(id, operationDigest, operationStatus string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	candidate, ok := s.workspaces[id]
	if !ok {
		return fmt.Errorf("workspace %s not found", id)
	}
	if !reviewedGroupRequirementOperationOwned(candidate, operationDigest, operationStatus) ||
		protectedAssistantProgramSubtree(s.workspaces, id) || reviewedRollbackHasReciprocalMembership(s.workspaces, candidate) {
		return ErrGroupRequirementProtected
	}
	delete(s.workspaces, id)
	for slug, workspaceID := range s.slugToID {
		if workspaceID == id {
			delete(s.slugToID, slug)
		}
	}
	return nil
}

// ListActive returns all active workspaces
func (s *InMemoryStore) ListActive() ([]*Workspace, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var active []*Workspace
	for _, ws := range s.workspaces {
		if ws.GetStatus() == StatusActive {
			clone, err := cloneInMemoryWorkspace(ws)
			if err != nil {
				return nil, err
			}
			active = append(active, clone)
		}
	}

	return active, nil
}

// GetFilesPath returns the path for storing files for a workspace (in-memory uses temp dir)
func (s *InMemoryStore) GetFilesPath(workspaceID string) string {
	return filepath.Join(os.TempDir(), "ori-workspace-files", workspaceID, FilesDir)
}

// GetOutputsPath returns the path for auto-saved task results (in-memory uses temp dir)
func (s *InMemoryStore) GetOutputsPath(workspaceID string) string {
	return filepath.Join(os.TempDir(), "ori-workspace-files", workspaceID, OutputsDir)
}

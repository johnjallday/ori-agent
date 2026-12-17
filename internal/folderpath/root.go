package folderpath

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/johnjallday/ori-agent/internal/config"
)

const (
	CodeInvalidPath       = "invalid_path"
	CodeRootMissing       = "root_missing"
	CodeNotADirectory     = "not_a_directory"
	CodePermissionDenied  = "permission_denied"
	RepairChooseFolder    = "choose_folder"
	RepairGrantPermission = "grant_permission"
)

// RootError exposes only safe guidance. The filesystem error is for callers,
// not for display (it can include a private path).
type RootError struct {
	Code, Message, Repair string
	cause                 error
}

func (e *RootError) Error() string { return e.Message }
func (e *RootError) Unwrap() error { return e.cause }
func rootError(code, message, repair string, cause error) *RootError {
	return &RootError{code, message, repair, cause}
}

func PermissionGuidance(label string) string {
	if label == "" {
		label = "this folder"
	}
	if runtime.GOOS == "darwin" {
		return fmt.Sprintf("Ori does not have permission to read %s. Open System Settings → Privacy & Security → Files and Folders, allow Ori access to the folder, then try again.", label)
	}
	return fmt.Sprintf("Ori does not have permission to read %s. Check the folder's permissions and try again.", label)
}

// caseInsensitiveFilesystem reports whether this platform's filesystem folds
// case by default. It is a platform assumption rather than a per-volume probe:
// getting it wrong in the permissive direction (treating distinct folders as
// the same) only ever refuses a setup, which is the safe failure.
func caseInsensitiveFilesystem() bool {
	return runtime.GOOS == "darwin" || runtime.GOOS == "windows"
}

// RootGuards are the locations a managed folder may never be, or contain.
//
// They are injected rather than resolved inside the validator so tests exercise
// the real rules against temporary directories instead of the developer's home
// folder — and so a deployment with a relocated data directory is protected by
// the same code.
type RootGuards struct {
	// HomeDir is the user's home folder. The home folder ITSELF is refused
	// (FR-48); folders inside it are the normal case and stay allowed.
	HomeDir string
	// DataDir is Ori's application-data root: settings, database, vaults.
	DataDir string
	// WorkspaceRoot is where Ori keeps workspace folders.
	WorkspaceRoot string
	// ExtraForbidden are additional roots a caller wants protected (e.g. a
	// specific workspace's project directory).
	ExtraForbidden []string
}

// DefaultRootGuards resolves the locations this deployment must protect.
//
// It reads the same resolvers the rest of Ori uses, so a relocated data
// directory (ORI_DATA_DIR) or a custom workspace root is protected without
// anything here being told about it. Tests build RootGuards directly against
// temporary directories instead of calling this.
func DefaultRootGuards() RootGuards {
	guards := RootGuards{
		DataDir:       config.DefaultDataDir(),
		WorkspaceRoot: config.DefaultWorkspaceRoot(),
	}
	if home, err := os.UserHomeDir(); err == nil {
		guards.HomeDir = home
	}
	return guards
}

// ValidateRoot checks a trusted picker selection. Typed paths must use Check
// instead: they have additional restrictions and may need a warning.
func ValidateRoot(raw string, guards RootGuards) (string, error) {
	root, err := CanonicalizeRoot(raw)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(root)
	if err != nil {
		return "", rootError(CodeRootMissing, "That folder no longer exists. Choose a folder that is on this computer.", RepairChooseFolder, err)
	}
	if !info.IsDir() {
		return "", rootError(CodeNotADirectory, "That is a file, not a folder. Choose a folder.", RepairChooseFolder, nil)
	}
	if err := RejectUnsafeRoot(root, guards); err != nil {
		return "", err
	}
	return root, nil
}

// CheckReadable checks the listing permission required by a folder review.
// A successful stat alone does not establish this. No file is opened.
func CheckReadable(root string) error {
	dir, err := os.Open(root) // #nosec G304 G703 -- canonical host-held folder, permission probe only
	if err == nil {
		defer func() { _ = dir.Close() }()
		_, err = dir.Readdirnames(1)
	}
	if err == nil || err == io.EOF {
		return nil
	}
	if os.IsPermission(err) {
		return rootError(CodePermissionDenied, PermissionGuidance("that folder"), RepairGrantPermission, err)
	}
	return rootError(CodeInvalidPath, "Ori could not read that folder.", RepairChooseFolder, err)
}

// CanonicalizeRoot turns a user-confirmed selection into the one absolute,
// symlink-resolved path everything else derives from (FR-46, FR-47).
//
// Symlink resolution is what makes ownership and overlap checks meaningful. A
// symlink at ~/Inbox pointing to ~/Downloads is the SAME folder; storing the
// link path would let two workspaces each "own" it, and would let a later
// containment check compare against a path the filesystem does not actually
// use. Resolving here means every stored root, every overlap comparison, and
// every action-time re-check speak about the same real directory.
func CanonicalizeRoot(raw string) (string, error) {
	path := strings.TrimSpace(raw)
	if path == "" {
		return "", rootError(CodeInvalidPath, "Choose a folder.", RepairChooseFolder, nil)
	}
	if strings.ContainsRune(path, 0) {
		return "", rootError(CodeInvalidPath, "That folder path is not valid.", RepairChooseFolder, nil)
	}
	if path == "~" || strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", rootError(CodeInvalidPath, "Ori could not locate your home folder. Choose the folder directly instead.", RepairChooseFolder, err)
		}
		path = filepath.Join(home, strings.TrimPrefix(strings.TrimPrefix(path, "~"), "/"))
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", rootError(CodeInvalidPath, "That folder path is not valid.", RepairChooseFolder, err)
	}
	abs = filepath.Clean(abs)

	// Resolve before stat: a link to a deleted target should report "no longer
	// exists" rather than appearing to exist because the link does.
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		switch {
		case os.IsNotExist(err):
			return "", rootError(CodeRootMissing, "That folder no longer exists. Choose a folder that is on this computer.", RepairChooseFolder, err)
		case os.IsPermission(err):
			return "", rootError(CodePermissionDenied, PermissionGuidance("that folder"), RepairGrantPermission, err)
		default:
			return "", rootError(CodeInvalidPath, "Ori could not open that folder.", RepairChooseFolder, err)
		}
	}
	return filepath.Clean(resolved), nil
}

// RejectUnsafeRoot refuses selections too broad to be an inbox-style folder
// (FR-48).
//
// The test is deliberately structural rather than a denylist of names: a
// selection is refused when it is the filesystem or a volume root, when it IS
// one of the guarded locations, or when it is an ANCESTOR of one. That last
// case is the one a name-based check would miss — granting a parent of Ori's
// data directory hands over the database and vaults just as surely as granting
// the directory itself.
func RejectUnsafeRoot(root string, guards RootGuards) error {
	cleaned := filepath.Clean(root)

	if isFilesystemOrVolumeRoot(cleaned) {
		return rootError(CodeInvalidPath,
			"That is a whole drive rather than a folder. Choose one inbox-style folder, such as Downloads or Desktop.",
			RepairChooseFolder, nil)
	}

	// The home directory itself is too broad; folders inside it are fine.
	if guard := CleanGuard(guards.HomeDir); guard != "" && pathsEqual(cleaned, guard) {
		return rootError(CodeInvalidPath,
			"That is your whole home folder. Choose one folder inside it, such as Downloads or Desktop.",
			RepairChooseFolder, nil)
	}

	protected := []struct {
		path    string
		message string
	}{
		{guards.DataDir, "That folder holds Ori's own data. Choose a different folder."},
		{guards.WorkspaceRoot, "That folder holds your Ori workspaces. Choose a different folder."},
	}
	for _, extra := range guards.ExtraForbidden {
		protected = append(protected, struct {
			path    string
			message string
		}{extra, "That folder is used by Ori itself. Choose a different folder."})
	}

	for _, entry := range protected {
		guard := CleanGuard(entry.path)
		if guard == "" {
			continue
		}
		// Equal, or the selection contains the guarded location.
		if pathsEqual(cleaned, guard) || IsAncestor(cleaned, guard) {
			return rootError(CodeInvalidPath, entry.message, RepairChooseFolder, nil)
		}
	}

	return nil
}

// isFilesystemOrVolumeRoot reports whether path is the root of a filesystem or
// a mounted volume, both of which are whole-drive grants rather than folders.
func isFilesystemOrVolumeRoot(path string) bool {
	cleaned := filepath.Clean(path)
	if cleaned == string(filepath.Separator) {
		return true
	}
	// A path whose parent is itself is a root (covers Windows drive roots such
	// as C:\ as well as "/").
	if parent := filepath.Dir(cleaned); parent == cleaned {
		return true
	}
	// macOS mounts external volumes at /Volumes/<name>; the volume root is the
	// whole drive.
	if parent := filepath.Dir(cleaned); pathsEqual(parent, "/Volumes") {
		return true
	}
	return false
}

// IsAncestor reports whether ancestor contains descendant. Both are assumed
// cleaned and absolute.
func IsAncestor(ancestor, descendant string) bool {
	if pathsEqual(ancestor, descendant) {
		return false
	}
	if caseInsensitiveFilesystem() {
		ancestor, descendant = strings.ToLower(ancestor), strings.ToLower(descendant)
	}
	rel, err := filepath.Rel(ancestor, descendant)
	if err != nil {
		return false
	}
	if rel == "." {
		return false
	}
	// A descendant's relative path never needs to climb out.
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// RootsOverlap reports whether two canonical roots are the same folder or one
// contains the other (FR-49).
//
// Exact match, ancestor, and descendant all count: two File Janitors managing
// nested folders would race to propose and act on the same files, and the
// action journal could no longer say which install owned an outcome.
func RootsOverlap(a, b string) bool {
	if strings.TrimSpace(a) == "" || strings.TrimSpace(b) == "" {
		return false
	}
	left := filepath.Clean(a)
	right := filepath.Clean(b)
	return pathsEqual(left, right) || IsAncestor(left, right) || IsAncestor(right, left)
}

// pathsEqual compares two cleaned absolute paths.
//
// macOS and Windows default to case-insensitive filesystems, so treating
// /Users/me/Downloads and /Users/me/downloads as different folders would let a
// second workspace claim the same directory under a different spelling. Linux
// is case-sensitive, where folding would wrongly merge two real folders.
func pathsEqual(a, b string) bool {
	if caseInsensitiveFilesystem() {
		return strings.EqualFold(a, b)
	}
	return a == b
}

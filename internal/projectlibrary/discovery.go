package projectlibrary

import (
	"context"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// Candidate is one observed folder, not one project per authoritative file.
// Alternatives are basename-only evidence. Nothing here activates a project.
// FileModifiedAt is the newest save time among the Alternates, taken from the
// listing's own stat; it is never read from inside a project file.
//
// Ambiguous is a folder that holds project files of more than one app: which
// app the project belongs to is the owner's answer. Several files of one app
// are one project with several files and are not a question.
type Candidate struct {
	RelativeFolder string    `json:"relative_folder"`
	FileIdentity   string    `json:"file_identity"`
	Format         string    `json:"format"`
	Alternates     []string  `json:"alternates,omitempty"`
	Ambiguous      bool      `json:"ambiguous"`
	FileModifiedAt time.Time `json:"file_modified_at,omitempty"`
	// DatedFile is the primary format's newest project file, the one whose save
	// time is FileModifiedAt. Nil when that newest entry is a bundle, not a file.
	DatedFile *FactsSource `json:"dated_file,omitempty"`
	// Files are the primary format's project files that are files, not bundles:
	// newest saved first, the first by name where two were saved at one moment,
	// and at most maxSongFiles of them. DatedFile, when there is one, is the
	// first. A consenting Home's fact pass reads these files and no others.
	Files []FactsSource `json:"files,omitempty"`
	// Projects are the project folders directly in this folder, of any format
	// the host table marks as a project folder, by name. Each is evidence only:
	// whether they are listed as songs of their own is decided where the Base's
	// record is known (reconcile), never here. None are read inside.
	Projects []CandidateProject `json:"projects,omitempty"`
	// Project is set on a candidate reconcile made for one project folder of a
	// side-by-side folder: the song is that project folder alone. Discovery
	// never sets it.
	Project *ObservedProject `json:"-"`
}

// CandidateProject is one project folder a listing saw: its name, its format,
// and the identity and save time from the same no-follow stat.
type CandidateProject struct {
	Name       string    `json:"name"`
	Format     string    `json:"format"`
	Identity   string    `json:"identity"`
	ModifiedAt time.Time `json:"modified_at"`
}

// maxSongFiles is how many of one song's project files a fact pass reads: the
// one that dates it and the newest of the others.
const maxSongFiles = 1 + maxOtherFileFacts

// ObservedScope is inert server-known directory evidence for a separately
// reviewed narrower scan. Its path is relative and its identity is pinned.
type ObservedScope struct {
	RelativeFolder string `json:"relative_folder"`
	FileIdentity   string `json:"file_identity"`
}

type Discovery struct {
	Scope         string          `json:"scope,omitempty"`
	KnownScopes   []ObservedScope `json:"known_scopes,omitempty"`
	RootID        string          `json:"root_id"`
	RootRevision  int64           `json:"root_revision"`
	StartedAt     time.Time       `json:"started_at"`
	EntriesSeen   int             `json:"entries_seen"`
	SkippedLinks  int             `json:"skipped_links"`
	SkippedOther  int             `json:"skipped_other"`
	PartialReason string          `json:"partial_reason,omitempty"`
	Candidates    []Candidate     `json:"candidates"`
}

const scanEntryLimit = 5000

var ignoredFolders = map[string]bool{"node_modules": true, "Library": true, "Trash": true, ".Trash": true}

// Discover inspects the selected root and its immediate child directories.
// A deeper folder requires a separate reviewed, server-known follow-up scope;
// this method never traverses recursively or opens a project/audio file.
// The scanned observations are inert until task 2.5's reviewed persistence.
func (r *Roots) Discover(ctx context.Context, scope Scope, rootID string) (Discovery, error) {
	root, err := r.VerifyConnectedRoot(scope, rootID)
	if err != nil {
		return Discovery{}, err
	}
	return r.discoverAt(ctx, scope, root, "", root.FileIdentity)
}

// discoverAt accepts only scope evidence reloaded from the Home document by
// CommitScopedScan; callers must never pass client-authored relative strings.
func (r *Roots) discoverAt(ctx context.Context, scope Scope, root Root, relative, identity string) (Discovery, error) {
	result := Discovery{RootID: root.ID, RootRevision: root.Revision, Scope: relative, StartedAt: r.library.now().UTC(),
		Candidates: make([]Candidate, 0)}
	deadline := time.Now().Add(r.budget())
	scanCtx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	list := func(relative, expectedIdentity string) ([]DirectoryRow, bool, error) {
		if err := ctx.Err(); err != nil {
			result.PartialReason = "cancelled"
			return nil, false, err
		}
		if time.Now().After(deadline) {
			result.PartialReason = "time"
			return nil, false, ErrLimit
		}
		remaining := scanEntryLimit - result.EntriesSeen
		if remaining <= 0 {
			result.PartialReason = "entries"
			return nil, false, ErrLimit
		}
		rows, partial, err := r.readDirectoryWithIdentity(scanCtx, scope, root.ID, relative, expectedIdentity, remaining)
		if errors.Is(err, context.DeadlineExceeded) {
			result.PartialReason = "time"
			return nil, false, ErrLimit
		}
		result.EntriesSeen += len(rows)
		if partial && result.PartialReason == "" {
			result.PartialReason = "entries_or_unreadable"
		}
		return rows, partial, err
	}
	rows, partial, err := list(relative, identity)
	if err != nil {
		if result.PartialReason == "time" {
			return result, nil
		}
		return Discovery{}, err
	}
	// A scoped scan's own folder is asked too: the folder it sits in is inside
	// the linked folder. A backup folder (or one that could not be told, its
	// parent unreadable) lists nothing; a partial scan removes nothing.
	backup, checkErr := backupFolderAt(relative, rows, func(parent string) ([]DirectoryRow, error) {
		parentRows, _, err := list(parent, "")
		return parentRows, err
	})
	if backup || checkErr != nil {
		result.SkippedOther++
		if checkErr != nil && result.PartialReason == "" {
			result.PartialReason = "unreadable_or_unavailable"
		}
		if live, err := r.VerifyConnectedRoot(scope, root.ID); err != nil || live.Revision != root.Revision {
			return Discovery{}, ErrUnavailable
		}
		return result, nil
	}
	if candidate, ok := recognizedProject(relative, identity, rows); ok {
		result.Candidates = append(result.Candidates, candidate)
	}
	held := heldFormats(rows)
	// ReadDirectory walks each child through its pinned root descriptor. A
	// folder can move or be replaced between listings: a failed child is
	// partial, not evidence that any previously cataloged record disappeared.
	for _, row := range rows {
		if row.IsLink {
			result.SkippedLinks++
			continue
		}
		if row.Unreadable || strings.HasPrefix(row.Name, ".") || strings.HasSuffix(row.Name, ".icloud") {
			result.SkippedOther++
			continue
		}
		marker, isMarker := folderdigest.MatchMarker(row.Name, row.IsDir)
		if !row.IsDir || (isMarker && marker.ProjectFormat != "") {
			// A recognized project bundle is one marker of its containing
			// folder, not a second project or a directory to walk inside.
			continue
		}
		if ignoredFolders[row.Name] || strings.HasPrefix(row.Name, ".") {
			result.SkippedOther++
			continue
		}
		if result.PartialReason == "entries" || result.PartialReason == "time" || result.PartialReason == "cancelled" {
			break
		}
		childRelative := filepath.Join(relative, row.Name)
		childRows, childPartial, readErr := list(childRelative, row.Identity)
		if readErr != nil {
			if result.PartialReason == "time" || result.PartialReason == "entries" {
				break
			}
			if _, checkErr := r.VerifyConnectedRoot(scope, root.ID); checkErr != nil {
				return Discovery{}, ErrUnavailable
			}
			if ctx.Err() != nil {
				return result, ctx.Err()
			}
			if result.PartialReason == "" {
				result.PartialReason = "unreadable_or_unavailable"
			}
			result.SkippedOther++
			continue
		}
		// An app's own backup folder is listed only to tell: it is no song and
		// no folder to look further into (IsBackupFolder).
		if folderdigest.IsBackupFolder(row.Name, heldFormats(childRows), held) {
			result.SkippedOther++
			if childPartial && result.PartialReason == "" {
				result.PartialReason = "entries_or_unreadable"
			}
			continue
		}
		result.KnownScopes = append(result.KnownScopes, ObservedScope{RelativeFolder: childRelative, FileIdentity: row.Identity})
		if candidate, ok := recognizedProject(childRelative, row.Identity, childRows); ok {
			result.Candidates = append(result.Candidates, candidate)
		}
		for _, child := range childRows {
			if child.IsLink {
				result.SkippedLinks++
				continue
			}
			if child.Unreadable || strings.HasPrefix(child.Name, ".") ||
				strings.HasSuffix(child.Name, ".icloud") || (child.IsDir && ignoredFolders[child.Name]) {
				result.SkippedOther++
				continue
			}
			marker, isMarker := folderdigest.MatchMarker(child.Name, child.IsDir)
			if child.IsDir && (!isMarker || marker.ProjectFormat == "") {
				result.KnownScopes = append(result.KnownScopes, ObservedScope{
					RelativeFolder: filepath.Join(childRelative, child.Name), FileIdentity: child.Identity})
			}
		}
		if childPartial && result.PartialReason == "" {
			result.PartialReason = "entries_or_unreadable"
		}
	}
	if partial && result.PartialReason == "" {
		result.PartialReason = "entries_or_unreadable"
	}
	if time.Now().After(deadline) && result.PartialReason == "" {
		result.PartialReason = "time"
	}
	if live, err := r.VerifyConnectedRoot(scope, root.ID); err != nil || live.Revision != root.Revision {
		return Discovery{}, ErrUnavailable
	}
	return result, nil
}

func recognizedProject(relative, identity string, rows []DirectoryRow) (Candidate, bool) {
	groups := map[string][]string{}
	newest := map[string]DirectoryRow{}
	files := map[string][]FactsSource{}
	var projects []CandidateProject
	for _, row := range rows {
		if row.IsLink || row.Unreadable || strings.HasPrefix(row.Name, ".") || strings.HasSuffix(row.Name, ".icloud") {
			continue
		}
		marker, ok := folderdigest.MatchMarker(row.Name, row.IsDir)
		if ok && marker.ProjectFormat != "" {
			groups[marker.ProjectFormat] = append(groups[marker.ProjectFormat], row.Name)
			if row.IsDir && marker.ProjectBundle && row.Identity != "" {
				projects = append(projects, CandidateProject{Name: row.Name, Format: marker.ProjectFormat,
					Identity: row.Identity, ModifiedAt: row.ModifiedAt.UTC()})
			}
			if !row.IsDir && row.Identity != "" {
				files[marker.ProjectFormat] = append(files[marker.ProjectFormat], FactsSource{File: row.Name,
					Identity: row.Identity, Size: row.Size, ModifiedAt: row.ModifiedAt.UTC()})
			}
			// Equal save times pick the first name, so the dated file is the
			// same on every listing of an unchanged folder.
			prior, seen := newest[marker.ProjectFormat]
			if !seen || row.ModifiedAt.After(prior.ModifiedAt) ||
				(row.ModifiedAt.Equal(prior.ModifiedAt) && row.Name < prior.Name) {
				newest[marker.ProjectFormat] = row
			}
		}
	}
	candidate := Candidate{RelativeFolder: relative, FileIdentity: identity}
	// Marker table order is the host's deterministic choice of a primary
	// format. Mixed formats remain explicit ambiguity, not implicit permission
	// to connect through a particular plugin. Only the primary format's files
	// date the song.
	for _, marker := range folderdigest.Markers {
		if choices := groups[marker.ProjectFormat]; len(choices) > 0 {
			candidate.Format, candidate.Alternates = marker.ProjectFormat, choices
			dated := newest[marker.ProjectFormat]
			candidate.FileModifiedAt = dated.ModifiedAt.UTC()
			if !dated.IsDir && dated.Identity != "" {
				candidate.DatedFile = &FactsSource{File: dated.Name, Identity: dated.Identity,
					Size: dated.Size, ModifiedAt: dated.ModifiedAt.UTC()}
			}
			candidate.Files = newestFiles(files[marker.ProjectFormat])
			break
		}
	}
	if candidate.Format == "" {
		return Candidate{}, false
	}
	sort.Strings(candidate.Alternates)
	candidate.Ambiguous = len(groups) > 1
	sort.Slice(projects, func(i, j int) bool { return projects[i].Name < projects[j].Name })
	candidate.Projects = projects
	return candidate, true
}

// heldFormats are the formats a listed folder directly holds project files or
// project folders of, counted by the rule recognizedProject lists a song by.
func heldFormats(rows []DirectoryRow) map[string]bool {
	held := map[string]bool{}
	for _, row := range rows {
		if row.IsLink || row.Unreadable || strings.HasPrefix(row.Name, ".") || strings.HasSuffix(row.Name, ".icloud") {
			continue
		}
		if marker, ok := folderdigest.MatchMarker(row.Name, row.IsDir); ok && marker.ProjectFormat != "" {
			held[marker.ProjectFormat] = true
		}
	}
	return held
}

// backupFolderAt asks the backup-folder rule of a listed folder below the
// linked folder whose parent the caller has not listed: a scoped scan's own
// folder, or a song folder Files moved. The folder it sits in is listed only
// when the folder's name and contents could make it one. The linked folder
// itself ("") is never one.
func backupFolderAt(relative string, rows []DirectoryRow, listParent func(parent string) ([]DirectoryRow, error)) (bool, error) {
	if relative == "" {
		return false, nil
	}
	name, held := filepath.Base(relative), heldFormats(rows)
	// With the folder's own formats standing in for its parent's, the rule
	// answers whether any app keeps a backup folder of this name and contents.
	if !folderdigest.IsBackupFolder(name, held, held) {
		return false, nil
	}
	if folderdigest.IsBackupFolder(name, held, nil) {
		return true, nil
	}
	parent := filepath.Dir(relative)
	if parent == "." {
		parent = ""
	}
	parentRows, err := listParent(parent)
	if err != nil {
		return false, err
	}
	return folderdigest.IsBackupFolder(name, held, heldFormats(parentRows)), nil
}

// sideBySideProjects are the project folders of a folder whose projects sit
// side by side: two or more project folders of one app and no other app's
// project file (requirement 9 keeps a folder of two apps one row). Nil
// otherwise.
func (c Candidate) sideBySideProjects() []CandidateProject {
	if c.Ambiguous || len(c.Projects) < 2 {
		return nil
	}
	for _, project := range c.Projects {
		if project.Format != c.Format {
			return nil
		}
	}
	return c.Projects
}

// projectCandidate is the candidate for one project folder of this folder:
// listed from the same folder, the project folder its only file, dated by its
// own save time. Nothing inside it was read.
func (c Candidate) projectCandidate(project CandidateProject) Candidate {
	return Candidate{RelativeFolder: c.RelativeFolder, FileIdentity: c.FileIdentity, Format: project.Format,
		Alternates: []string{project.Name}, FileModifiedAt: project.ModifiedAt.UTC(),
		Project: &ObservedProject{Name: project.Name, Identity: project.Identity}}
}

// newestFiles orders a song's project files by the rule that dates it (newest
// saved first, then by name) and keeps the first maxSongFiles.
func newestFiles(files []FactsSource) []FactsSource {
	sort.SliceStable(files, func(i, j int) bool {
		if !files[i].ModifiedAt.Equal(files[j].ModifiedAt) {
			return files[i].ModifiedAt.After(files[j].ModifiedAt)
		}
		return files[i].File < files[j].File
	})
	if len(files) > maxSongFiles {
		files = files[:maxSongFiles]
	}
	return files
}

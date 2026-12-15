package projectlibrary

import (
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Action errors are safe owner-facing explanations, never filesystem errors.
var (
	ErrProjectLinkChanged = errors.New("the saved workspace link has changed; review the connection on the project shelf")
	ErrNoVerifiedFile     = errors.New("there is no verified project file for this application; review the workspace attachment")
	ErrAttachmentChanged  = errors.New("the attached project file or its folder is missing or has been replaced; nothing was opened")
	ErrAppFileNotOffered  = errors.New("that project file is no longer in this project's folder; nothing was opened")
)

// AppFile is one project file the owner can open in the project's app: its
// name inside the project's own folder and when it was last saved. Facts are
// the numbers the Home holds for that very file (same name, size and save
// time), when its details are on: what tells one version of a song from
// another.
type AppFile struct {
	Name    string     `json:"name"`
	SavedAt time.Time  `json:"saved_at"`
	Facts   *SongFacts `json:"facts,omitempty"`
	size    int64
}

// AppFileChoice is ResolveLinkedAppFile's answer for a project whose folder
// holds several files its app opens, when the owner has not said which one:
// nothing is opened, and the files are named, newest saved first, for the
// owner to choose from. It is asked on every open; no choice is remembered.
type AppFileChoice struct{ Files []AppFile }

func (*AppFileChoice) Error() string {
	return "This project has several project files. Choose the one to open."
}

// ResolveLinkedAppFile is called on an explicit owner action, immediately before
// targeted open. The discovery library is not an open-file grant: what
// qualifies is the independently attached child reference, its selected regular
// file, and the other regular files of the same app directly inside that
// attached folder. Those others open only by the name the owner picked
// (selected) from the list this function gave, and only while the folder is
// still the one the attachment's stamp witnessed: a linked file, a folder, a
// hidden name, another app's file or anything below the folder never
// qualifies. With several files and no name, the answer is an *AppFileChoice.
// The path is process-local; never serialize or log it.
func (s *Store) ResolveLinkedAppFile(scope Scope, entryID, expectedWorkspace, selected string) (string, error) {
	doc, state, entry, source, err := s.linkedSong(scope, entryID, expectedWorkspace)
	if err != nil {
		return "", err
	}
	// The song's own bound file chooses its app; another type's files in the
	// same folder are never listed or opened.
	app, ok := folderdigest.OpenAppForFile(scope.ProviderID, scope.ProgramID, source.Locator.RelativePath)
	if !ok || source.Locator.IsReference() {
		return "", ErrNoVerifiedFile
	}
	ref, file := source.Reference, source.Locator.RelativePath
	stamp := ref.AttachedFileStamp
	if stamp == "" {
		// Earlier versions pinned the selected file in library activation
		// receipts. Reuse a *committed* match, never a pending review or a
		// same-named observation. With no witness, don't adopt today's file.
		stamp = committedAttachmentStamp(doc, state, entryID, ref, file)
	}
	if stamp == "" {
		return "", ErrNoVerifiedFile
	}
	directoryID, fileID, witnessed := workspace.AttachedFileWitnesses(ref.Path, file)
	if !witnessed || projectconnection.AttachedFileStamp(ref, file, directoryID, fileID) != stamp {
		return "", ErrAttachmentChanged
	}
	files, err := appFilesBeside(ref.Path, file, directoryID, app.AcceptsFile)
	if err != nil {
		return "", err
	}
	if selected != "" {
		if !slices.ContainsFunc(files, func(f AppFile) bool { return f.Name == selected }) {
			return "", ErrAppFileNotOffered
		}
		return filepath.Join(ref.Path, selected), nil
	}
	if len(files) > 1 {
		if detailsOn(state) {
			for i := range files {
				files[i].Facts = heldFileFacts(*entry, files[i])
			}
		}
		return "", &AppFileChoice{Files: files}
	}
	return filepath.Join(ref.Path, file), nil
}

// LinkedSongFile is the song's own bound project file, as its workspace link
// holds it (a name inside the folder the song was set up with, or "." for a
// project folder), read on an explicit owner action before the app is
// checked. It reads the link and the workspaces only, never the file: what
// opens is still resolved by ResolveLinkedAppFile after the check. Never
// serialize or log it.
func (s *Store) LinkedSongFile(scope Scope, entryID, expectedWorkspace string) (string, error) {
	_, _, _, source, err := s.linkedSong(scope, entryID, expectedWorkspace)
	if err != nil {
		return "", err
	}
	return source.Locator.RelativePath, nil
}

// linkedSong is the entry, on a writable Base, whose exact link is still the
// expected workspace, and the song's bound source as that link holds it.
func (s *Store) linkedSong(scope Scope, entryID, expectedWorkspace string) (Document, *workspace.AssistantProgramState, *Entry, browserSource, error) {
	fail := func(err error) (Document, *workspace.AssistantProgramState, *Entry, browserSource, error) {
		return Document{}, nil, nil, browserSource{}, err
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return fail(ErrProjectLinkChanged)
	}
	home, err := s.workspaces.Get(scope.HomeID)
	if err != nil || !s.providerWritable(scope, home) {
		return fail(ErrUnavailable)
	}
	entry := sessionEntry(doc, entryID)
	if entry == nil || entry.Link == nil || entry.Link.WorkspaceID != expectedWorkspace {
		return fail(ErrProjectLinkChanged)
	}
	source, err := s.linkedReference(scope, state, entry)
	if err != nil {
		return fail(ErrNoVerifiedFile)
	}
	return doc, state, entry, source, nil
}

// heldFileFacts are the numbers an entry holds for a listed file: read from a
// file of that name, size and save time in one of its usable sources. Nil when
// none is held or the file gave none.
func heldFileFacts(entry Entry, file AppFile) *SongFacts {
	same := func(source FactsSource) bool {
		return source.File == file.Name && source.Size == file.size && source.ModifiedAt.Equal(file.SavedAt)
	}
	for _, observed := range entry.Observations {
		if !usableObservation(observed) {
			continue
		}
		if observed.Facts != nil && same(observed.Facts.ReadFrom) && !observed.Facts.empty() {
			facts := observed.Facts.SongFacts
			return &facts
		}
		for _, other := range observed.OtherFacts {
			if same(other.ReadFrom) && !other.empty() {
				facts := other.SongFacts
				return &facts
			}
		}
	}
	return nil
}

// appFilesBeside lists the app's project files directly inside the attached
// folder, the attached file among them, newest saved first and by name where
// two were saved at one moment. directoryID is the folder identity the
// attachment's stamp was just checked against: a folder that is another one by
// the time it is listed opens nothing. A folder too large to list is not
// searched for other files, so its attached file opens as it always has.
func appFilesBeside(folder, attached, directoryID string, accepts func(string) bool) ([]AppFile, error) {
	listedID, listed, ok := workspace.AttachedFolderFiles(folder, accepts)
	if ok && listedID != directoryID {
		return nil, ErrAttachmentChanged
	}
	files, present := make([]AppFile, 0, len(listed)+1), false
	for _, file := range listed {
		files = append(files, AppFile{Name: file.Name, SavedAt: file.ModifiedAt, size: file.Size})
		present = present || file.Name == attached
	}
	if !present {
		files = append(files, AppFile{Name: attached})
	}
	slices.SortFunc(files, func(a, b AppFile) int {
		if order := b.SavedAt.Compare(a.SavedAt); order != 0 {
			return order
		}
		return strings.Compare(a.Name, b.Name)
	})
	return files, nil
}

func committedAttachmentStamp(doc Document, state *workspace.AssistantProgramState, entryID string, ref workspace.DirectoryReference, file string) string {
	committed := make(map[string]bool)
	for _, op := range doc.Operations {
		if op.Action == "activate_project" && op.ConsequenceID == ref.WorkspaceID {
			committed[op.Digest] = true
		}
	}
	var stamp string
	for _, review := range doc.Reviews {
		b := review.Activation
		if review.Action != "activate_project" || review.ConsumedAt == nil || !committed[review.Digest] ||
			b == nil || b.EntryID != entryID || b.ProjectFile != file || slices.Contains(state.ProjectLibraryInactiveRoots, b.RootID) {
			continue
		}
		for _, root := range doc.Roots {
			if root.ID == b.RootID && root.RevokedAt == nil && filepath.Join(root.Path, b.RelativeFolder) == ref.Path {
				next := projectconnection.AttachedFileStamp(ref, file, b.FolderIdentity, b.ProjectFileIdentity)
				if stamp != "" && next != stamp {
					return ""
				}
				stamp = next
			}
		}
	}
	return stamp
}

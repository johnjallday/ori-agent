package projectlibrary

import (
	"errors"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Action errors are safe owner-facing explanations, never filesystem errors.
var (
	ErrProjectLinkChanged = errors.New("the saved workspace link has changed; review the connection on the project shelf")
	ErrNoVerifiedFile     = errors.New("there is no verified project file for this application; review the workspace attachment")
	ErrAttachmentChanged  = errors.New("the attached project file or its folder is missing or has been replaced; nothing was opened")
)

// ResolveLinkedAppFile is called on an explicit owner action, immediately before
// targeted open. The discovery library is not an open-file grant: only the
// independently attached child reference and its selected regular file qualify.
// The path is process-local; never serialize or log it.
func (s *Store) ResolveLinkedAppFile(scope Scope, entryID, expectedWorkspace string) (string, error) {
	app, ok := folderdigest.ProjectAppForHome(scope.ProviderID, scope.ProgramID)
	if !ok {
		return "", ErrNoVerifiedFile
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return "", ErrProjectLinkChanged
	}
	home, err := s.workspaces.Get(scope.HomeID)
	if err != nil || !s.providerWritable(scope, home) {
		return "", ErrUnavailable
	}
	entry := sessionEntry(doc, entryID)
	if entry == nil || entry.Link == nil || entry.Link.WorkspaceID != expectedWorkspace {
		return "", ErrProjectLinkChanged
	}
	source, err := s.linkedReference(scope, state, entry)
	if err != nil || !app.AcceptsFile(source.Locator.RelativePath) {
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
	if projectconnection.CurrentAttachedFileStamp(ref, file) != stamp {
		return "", ErrAttachmentChanged
	}
	return filepath.Join(ref.Path, file), nil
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

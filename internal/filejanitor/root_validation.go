package filejanitor

import (
	"errors"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderpath"
)

// Keep Filing's setup API and repair codes stable while sharing folder policy.
type RootGuards = folderpath.RootGuards

func DefaultRootGuards() RootGuards { return folderpath.DefaultRootGuards() }
func RootsOverlap(a, b string) bool { return folderpath.RootsOverlap(a, b) }

func setupRootError(err error) error {
	var failure *folderpath.RootError
	if errors.As(err, &failure) {
		return setupErr(failure.Code, failure.Message, failure.Repair, failure.Unwrap())
	}
	return err
}

func ValidateRoot(raw string, guards RootGuards) (string, error) {
	root, err := folderpath.ValidateRoot(raw, guards)
	return root, setupRootError(err)
}

func canonicalizeRoot(raw string) (string, error) {
	root, err := folderpath.CanonicalizeRoot(raw)
	return root, setupRootError(err)
}

func rejectUnsafeRoot(root string, guards RootGuards) error {
	return setupRootError(folderpath.RejectUnsafeRoot(root, guards))
}

func conflictError(owningWorkspaceName, owningWorkspaceID string) error {
	name := strings.TrimSpace(owningWorkspaceName)
	if name == "" {
		name = "Another workspace"
	}
	return &SetupError{
		Code: CodeFolderConflict,
		Message: fmt.Sprintf(
			"%s is already tidying that folder. Two workspaces cannot manage the same folder.", name),
		Repair:              RepairChooseFolder,
		ConflictWorkspaceID: strings.TrimSpace(owningWorkspaceID),
	}
}

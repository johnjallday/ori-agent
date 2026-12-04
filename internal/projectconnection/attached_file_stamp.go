package projectconnection

import (
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// AttachedFileStamp binds a setup-time filesystem witness to one child,
// reference and filename. It is only a comparison; the caller still needs
// the current, owner-authorized reciprocal link and typed locator.
func AttachedFileStamp(ref workspace.DirectoryReference, entry, directoryID, fileID string) string {
	return workspace.AttachedFileStamp(ref, entry, directoryID, fileID)
}

// CurrentAttachedFileStamp inspects only metadata, relative to the pinned
// directory, never reading project bytes. Do not silently enroll an old
// attachment by saving this return value while rendering or opening it.
func CurrentAttachedFileStamp(ref workspace.DirectoryReference, entry string) string {
	return workspace.CurrentAttachedFileStamp(ref, entry)
}

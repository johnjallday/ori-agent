//go:build !darwin

package workspace

import "os"

func desktopWriteAccess(string) bool { return false }

func trashLinkedItem(*os.Root, string, SourceVersion, bool) error { return ErrSourceUnreadable }
func moveLinkedItem(*os.Root, string, *os.Root, SourceVersion, bool) error {
	return ErrSourceUnreadable
}

func moveLinkedAs(*os.Root, string, *os.Root, string, SourceVersion, bool) error {
	return ErrSourceUnreadable
}

// Moves run only on the Mac; a folder one made is never removed elsewhere.
func removeEmptyFolder(*os.Root, string, string) error { return ErrSourceUnreadable }

// Package durable asks the operating system to put a write on the disk itself.
//
// Stores that must survive a power cut sync a file after writing it and sync
// its directory after a rename. On macOS Go makes each of those a full flush
// of the drive (F_FULLFSYNC): about five milliseconds a call on the Mac this
// was measured on, against a tenth of a millisecond for the whole save
// without them. That is the right price for a person's data. A test's files
// sit in a temporary directory that is deleted when the test ends, and no test
// can observe whether a write reached the disk: a killed process loses nothing
// it had already written. So inside a test binary Sync does nothing.
package durable

import (
	"os"
	"testing"
)

// skip is true in a binary built by go test and false in every other build.
var skip = testing.Testing()

// Sync commits f's contents to stable storage, as f.Sync does. In a test
// binary it returns nil without touching f.
func Sync(f *os.File) error {
	if skip {
		return nil
	}
	return f.Sync()
}

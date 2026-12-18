package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
)

// newServerFixtureRoot seeds only the file. The builder opens it once through
// its real storage constructor (guards, pragmas, backfills and workers).
// Startup/reset/migration/reopen fixtures keep their existing empty roots.
func newServerFixtureRoot(t *testing.T) string {
	t.Helper()
	return testdb.NewSessionDir(t)
}

// Some builder tests specifically distinguish relative files from app data.
func isolateServerBuildEnv(t *testing.T) {
	t.Helper()
	dataDir := newServerFixtureRoot(t)
	t.Chdir(t.TempDir())
	isolateBuilderPaths(t, t.TempDir(), dataDir)
}

// Only for services that borrow the connection, never an owning hybrid store.
func newFixtureDatabase(t *testing.T) *database.DB {
	t.Helper()
	return testdb.OpenWithCleanup(t)
}

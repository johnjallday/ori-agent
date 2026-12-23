//go:build darwin || linux

package backuprecovery

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// evidenceSeed is what an operator stages in a sandbox: one invented restic
// configuration of a Backup & Recovery workspace, whose source is Folder and
// whose last completed backup is CompletedHoursAgo old.
type evidenceSeed struct {
	Kind              string  `json:"kind"`
	DataDir           string  `json:"data_dir"`
	BackupWorkspaceID string  `json:"backup_workspace_id"`
	Folder            string  `json:"folder"`
	CompletedHoursAgo float64 `json:"completed_hours_ago"`
	ObservedHoursAgo  float64 `json:"observed_hours_ago"`
}

const evidenceSeedKind = "invented stored metadata only"

// TestSeedInventedEvidence is an operator's tool, not a check: stored backup
// evidence is encrypted under the installation's secret store, and no product
// route can invent it. With Ori stopped, it writes invented evidence into a
// SANDBOX under the temporary folder, from inside that sandbox and with the
// server's own HOME:
//
//	go test -c -o "$SANDBOX/seed.test" ./internal/backuprecovery
//	cd "$SANDBOX" && HOME="$SANDBOX" ORI_DATA_DIR="$SANDBOX" \
//	  ORI_BACKUP_EVIDENCE_SEED="$SANDBOX/seed.json" ./seed.test -test.run '^TestSeedInventedEvidence$'
//
// Seeding the same workspace again adds a later read of the same folder, so a
// fresh backup can become an overdue one. Completed 1 hour ago is fresh,
// 1000 hours ago is overdue, and observed 30 hours ago is stale (unknown).
func TestSeedInventedEvidence(t *testing.T) {
	path := os.Getenv("ORI_BACKUP_EVIDENCE_SEED")
	if path == "" {
		t.Skip("operator tool: see the comment")
	}
	raw, err := os.ReadFile(path) // #nosec G304 -- operator-supplied sandbox file
	if err != nil {
		t.Fatal(err)
	}
	var seed evidenceSeed
	if err := json.Unmarshal(raw, &seed); err != nil || seed.Kind != evidenceSeedKind {
		t.Fatal("not a seed file", err)
	}
	dataDir, err := filepath.EvalSymlinks(seed.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	temporary, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(dataDir, temporary+string(filepath.Separator)) {
		t.Fatal("evidence is invented only in a sandbox under the temporary folder")
	}

	db, err := database.Open(t.Context(), &database.Config{Path: filepath.Join(seed.DataDir, "sessions.db"), WALMode: true, BusyTimeout: 5000})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	secrets := vault.NewDefaultSecretStoreForNamespace(filepath.Join(seed.DataDir, "settings.json"))
	store, err := newLocalStore(db, secrets, seed.DataDir, &resetstate.WorkGate{})
	if err != nil {
		t.Fatal(err)
	}
	record, err := store.load(t.Context(), "local", seed.BackupWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	change := changeObservation
	if record.state == nil {
		change = changeActivation
		record, err = store.update(t.Context(), "local", seed.BackupWorkspaceID, record.expected(), changeUser, func(r *localRecord) error {
			r.state.Configuration = inventedLocalConfiguration()
			r.state.Configuration.Sources[0].Path = seed.Folder
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	hours := func(n float64) time.Duration { return time.Duration(n * float64(time.Hour)) }
	observed := time.Now().UTC().Add(-hours(seed.ObservedHoursAgo))
	completed := observed.Add(-hours(seed.CompletedHoursAgo))
	if _, err := store.update(t.Context(), "local", seed.BackupWorkspaceID, record.expected(), change, func(r *localRecord) error {
		appendLocalAttempt(r, "read_ok", observed)
		r.state.Observation.Snapshots = []localSnapshot{{ID: strings.Repeat("a", 64), StartedAt: completed.Add(-time.Minute), CompletedAt: &completed, DeclaredPaths: []string{r.state.Configuration.Sources[0].Path}}}
		if change == changeActivation {
			r.activate(observed)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

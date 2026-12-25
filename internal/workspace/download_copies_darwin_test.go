package workspace

import (
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"golang.org/x/sys/unix"
)

func TestDownloadCopiesExcludeMacResourceForks(t *testing.T) {
	f, _, _ := mailroomFixture(t)
	names := []string{"sample", "sample (1)"}
	for _, name := range names {
		path := filepath.Join(f.root, name)
		putDownload(t, path, "same")
		if err := unix.Setxattr(path, "com.apple.ResourceFork", []byte(name), 0); err != nil {
			t.Fatal(err)
		}
	}
	rows, _ := f.listAt(t)
	items := make([]inboxChoice, 0, len(names))
	for _, name := range names {
		items = append(items, inboxChoice{linkedMoveBodyItem: linkedMoveBodyItem{name, rows[name].MoveSelection}})
	}
	var report downloadCopies
	f.inbox(t, inboxRequest{Action: "duplicates", Items: items}, &report)
	if len(report.Groups) != 0 || len(report.Skipped) != 2 {
		t.Fatalf("resource forks counted as exact matches: %+v", report)
	}
	items[1].CopyOf = &items[0].linkedMoveBodyItem
	items[1].Decision = "trash"
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", inboxRequest{Action: "preview", ID: uuid.NewString(), Items: items[1:]})
	if out.Code != 409 {
		t.Fatalf("resource fork approved: %d", out.Code)
	}
}

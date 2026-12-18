package awayreview

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fileNamed(t *testing.T, s *Service, q FileRequest, name string) FileRequest {
	t.Helper()
	for {
		rows := inspectFile(t, s, q)
		for _, d := range rows {
			if d.Path == name {
				q.Ref = d.Ref
				return q
			}
		}
		if len(rows) < pageSize {
			break
		}
		q.Offset += pageSize
	}
	t.Fatal("missing", name)
	return q
}

func TestMatchesUseBothCurrentSourcesOnly(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{
		"Oak.txt": "Estimate. Project: OAK-413.", "Work.md": "Ref: oak-413.",
		"Oak draft.md": "Another job.", "Elsewhere.md": "Ref: OAK-413.", "Other.txt": "Ref: OAK-414.",
	})
	if _, err := s.db.Exec(`UPDATE away_files SET scope='other' WHERE path='Elsewhere.md'`); err != nil {
		t.Fatal(err)
	}
	for _, row := range inspectFile(t, s, q) {
		if row.Path == "Oak.txt" && row.RelatedKind != "Possibly related document" {
			t.Fatal(row.RelatedKind)
		}
	}
	q = fileNamed(t, s, q, "Oak.txt")
	matches := inspectFile(t, s, q)[0].Matches
	if len(matches) != 2 || matches[0].Path != "Work.md" || !strings.Contains(matches[0].Reason, "Project: OAK-413") || !strings.Contains(matches[0].Reason, "Ref: oak-413") || matches[1].Path != "Oak draft.md" || !strings.Contains(matches[1].Reason, "Filename clue") {
		t.Fatal(matches)
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Work.md"), []byte("Ref: OAK-413 changed."), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(scope.Root.Path, "Oak draft.md")); err != nil {
		t.Fatal(err)
	}
	if d := inspectFile(t, s, q)[0]; len(d.Matches) != 0 || d.Related != "" {
		t.Fatal(d)
	}
}

func TestMatchesScanPastUnavailableBatch(t *testing.T) {
	files := map[string]string{"paper.txt": "text"}
	for i := range candidateBatch + 1 {
		files[fmt.Sprintf("paper v%d.txt", i)] = "other"
	}
	s, scope, q := reviewFixture(t, files)
	q = fileNamed(t, s, q, "paper.txt")
	var last string
	if err := s.db.QueryRow(`SELECT path FROM away_files WHERE path<>'paper.txt' ORDER BY rowid DESC LIMIT 1`).Scan(&last); err != nil {
		t.Fatal(err)
	}
	for name := range files {
		if name != last && name != "paper.txt" {
			if err := os.Remove(filepath.Join(scope.Root.Path, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if d := inspectFile(t, s, q)[0]; len(d.Matches) != 1 || d.Related != last {
		t.Fatal(d)
	}
}

func TestMatchesBoundLargeFamiliesAndNeverUseSkippedPeers(t *testing.T) {
	files := map[string]string{"paper.txt": "text", "paper final.txt": "skipped"}
	for _, suffix := range []string{"copy", "copy 2", "v1", "v2", "v3", "edited"} {
		files["paper "+suffix+".txt"] = "other contents"
	}
	s, _, q := reviewFixture(t, files)
	if _, err := s.db.Exec(`UPDATE away_files SET result='{"status":"skipped"}' WHERE path='paper final.txt'`); err != nil {
		t.Fatal(err)
	}
	q = fileNamed(t, s, q, "paper.txt")
	matches := inspectFile(t, s, q)[0].Matches
	if len(matches) != 4 {
		t.Fatal(matches)
	}
	for _, m := range matches {
		if m.Path == "paper final.txt" || m.Kind != "Possible version" {
			t.Fatal(m)
		}
	}
}

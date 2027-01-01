package homecategories

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeClue(t *testing.T, home, path, data string) string {
	t.Helper()
	full := filepath.Join(home, path)
	if err := os.MkdirAll(filepath.Dir(full), 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	return full
}

func TestCategoryLookExplainsCluesWithoutReadingSource(t *testing.T) {
	for _, tc := range []struct{ kind, path, clue string }{
		{"Software", "Source/go.mod", "Go module"},
		{"Music", "Sessions/private.rpp", "REAPER session"},
		{"Photography", "Shoots/private.nef", ".nef"},
		{"Photos", "Pictures/private.jpg", ".jpg"},
		{"Travel", "Trips/private.pkpass", ".pkpass"},
		{"Writing", "Drafts/outline.md", "outline"},
		{"Finance", "Statements/private.qfx", ".qfx"},
		{"Tax", "Returns/private.pdf", "Folder name includes"},
		{"Collages", "Research/private.xyz", ".xyz"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			b := Boundary{Home: t.TempDir(), Category: tc.kind, Scope: "s"}
			file := writeClue(t, b.Home, tc.path, "sensitive")
			if err := os.Chmod(file, 0); err != nil {
				t.Fatal(err)
			}
			got, err := b.Inspect(t.Context(), []Location{b.location(filepath.Dir(file))})
			if err != nil || len(got.Rows) != 1 {
				t.Fatal(err, got)
			}
			reason := strings.Join(got.Rows[0].Reasons, " ")
			if !strings.Contains(reason, tc.clue) || strings.Contains(reason, "private") || strings.Contains(reason, "sensitive") {
				t.Fatal(reason)
			}
		})
	}
}

func TestCategoryLookVerifiesOnlyReciprocalInScopeCheckouts(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Category: "Software", Scope: "s"}
	admin := "Projects/ori-agent/.git/worktrees/review/"
	checkout := writeClue(t, b.Home, "Projects/review/.git", "gitdir: ../ori-agent/.git/worktrees/review\n")
	writeClue(t, b.Home, admin+"commondir", "../..\n")
	writeClue(t, b.Home, admin+"gitdir", checkout+"\n")
	writeClue(t, b.Home, "Projects/archive/ori-agent/.git/HEAD", "unread")
	writeClue(t, b.Home, "Projects/uncertain/.git", "gitdir: ../ori-agent/.git/worktrees/review\n")
	writeClue(t, b.Home, "Projects/submodule/.git", "gitdir: ../ori-agent/.git/modules/sub\n")
	run := func(rel string, verified bool) {
		t.Helper()
		got, err := b.Inspect(t.Context(), []Location{b.location(filepath.Join(b.Home, rel))})
		if err != nil {
			t.Fatal(err)
		}
		dirs, seen := 0, false
		for _, row := range got.Rows {
			if row.Git == "directory" {
				dirs++
			}
			if filepath.Base(row.Path) == "review" {
				seen = true
				if row.Git != "pointer" || verified != (row.Main != "") || (verified && row.Main != b.location(filepath.Join(b.Home, "Projects/ori-agent")).ID) {
					t.Fatal(row)
				}
			} else if row.Main != "" {
				t.Fatalf("unverified group: %+v", row)
			}
		}
		if !seen || (rel == "Projects" && dirs != 2) {
			t.Fatal(got)
		}
	}
	run("Projects", false)
	b.CheckGit = true
	run("Projects/review", false)
	run("Projects", true)
	writeClue(t, b.Home, admin+"commondir", "../..\nsecond line")
	run("Projects", false)
	writeClue(t, b.Home, admin+"commondir", "../..")
	writeClue(t, b.Home, admin+"gitdir", checkout+"-changed")
	run("Projects", false)
	writeClue(t, b.Home, admin+"gitdir", checkout)
	if err := os.Link(checkout, filepath.Join(b.Home, "alias")); err != nil {
		t.Fatal(err)
	}
	run("Projects", false)
	if err := os.Rename(checkout, checkout+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(checkout+".old", checkout); err != nil {
		t.Fatal(err)
	}
	look, err := b.Inspect(t.Context(), []Location{b.location(filepath.Dir(checkout))})
	if err != nil || len(look.Rows) != 1 || look.Rows[0].Git != "" || look.Omitted != 1 {
		t.Fatal(look, err)
	}
}

package homecategories

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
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
		{"Music Production", "Harbor Lights/private.rpp", "1 × .rpp"},
		{"Software Development", "Source/go.mod", "Go module"},
		{"Video Production", "Episode 03/private.mp4", ".mp4"},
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

func TestCategoryLookMatchesCountEvidenceOncePerVisibleFolder(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "owner", Category: "Music Production"}
	for _, path := range []string{"Music/Albums/A/one.rpp", "Music/Albums/A/two.rpp", "Music/Albums/B/take.wav", "Music/Notes/note.txt"} {
		writeClue(t, b.Home, path, "")
	}
	look, err := b.Inspect(t.Context(), []Location{b.location(filepath.Join(b.Home, "Music"))})
	if err != nil {
		t.Fatal(err)
	}
	var d Document
	if got := d.VisibleLook(b.Category).Matches(); len(got) != 0 {
		t.Fatal(got)
	}
	d.RememberLook(b, look)
	visible := d.VisibleLook(b.Category)
	if got := visible.Matches(); !slices.Equal(got, []int{2, 3}) {
		t.Fatal(got, visible.Rows)
	}
	if err := d.Dismiss(b.Category, visible.Rows[2].ID); err != nil {
		t.Fatal(err)
	}
	visible = d.VisibleLook(b.Category)
	if got := visible.Matches(); !slices.Equal(got, []int{2}) || filepath.Base(visible.Rows[2].Path) != "B" {
		t.Fatal(got, visible.Rows)
	}
	software := Look{Rows: []Finding{
		{Git: "directory", Reasons: []string{"Go module (go.mod)"}},
		{Git: "pointer", Main: "main", Reasons: []string{"Go module (go.mod)"}},
		{Git: "pointer", Reasons: []string{"Go module (go.mod)"}},
		{Reasons: []string{"1 × .py"}},
	}}
	if got := software.Matches(); !slices.Equal(got, []int{0, 3}) {
		t.Fatal(got)
	}
}

func TestCategoryLookCountsCatalogAudioProjects(t *testing.T) {
	for _, marker := range folderdigest.Markers {
		if marker.Shape != folderdigest.ShapeAudio || marker.ProjectFormat == "" {
			continue
		}
		t.Run(marker.ProjectFormat, func(t *testing.T) {
			ext, bundle, ok := folderdigest.ProjectFormatFileType(marker.ProjectFormat)
			if !ok {
				t.Fatal("missing project file type")
			}
			b := Boundary{Home: t.TempDir(), Category: "Music Production", Scope: "s"}
			dir := filepath.Join(b.Home, "Studio")
			if err := os.Mkdir(dir, 0750); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"First" + ext, "Second" + strings.ToUpper(ext)} {
				if bundle {
					if err := os.Mkdir(filepath.Join(dir, name), 0750); err != nil {
						t.Fatal(err)
					}
				} else {
					writeClue(t, dir, name, "")
				}
			}
			writeClue(t, dir, "unrelated.txt", "")
			look, err := b.Inspect(t.Context(), []Location{b.location(dir)})
			if err != nil || len(look.Rows) != 1 {
				t.Fatal(look, err)
			}
			clues := strings.Join(look.Rows[0].Reasons, " ")
			if !strings.Contains(clues, marker.Label) || !strings.Contains(clues, "2 × "+ext) || strings.Contains(clues, ".txt") {
				t.Fatal(clues)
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

func TestLookInvalidatesGitOnExclusionPermissionsAndRestoredModificationTime(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Category: "Software", Scope: "s", CheckGit: true}
	work := writeClue(t, b.Home, "Projects/work/.git", "gitdir: ../main/.git/worktrees/work")
	writeClue(t, b.Home, "Projects/Private/commondir", "../..")
	writeClue(t, b.Home, "Projects/Private/gitdir", work)
	skip := b.location(filepath.Join(b.Home, "Projects/Private"))
	admin := filepath.Join(b.Home, "Projects/main/.git/worktrees/work")
	if err := os.MkdirAll(filepath.Dir(admin), 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(skip.Path, admin); err != nil {
		t.Fatal(err)
	}
	writeClue(t, b.Home, "Projects/private/disallowed/go.mod", "")
	b.Excluded = []Location{skip}
	inspect := func() Look {
		t.Helper()
		got, err := b.Inspect(t.Context(), []Location{b.location(filepath.Join(b.Home, "Projects"))})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	got := inspect()
	if len(got.Rows) != 3 || got.Rows[2].Git != "pointer" || got.Rows[2].Main != "" {
		t.Fatalf("excluded case variant or moved admin admitted: %+v", got)
	}
	b.Excluded = nil
	for _, mode := range []string{"permission", "edited"} {
		var d Document
		l := inspect()
		if len(l.Proofs) != 1 {
			t.Fatal("missing initial link", l)
		}
		d.RememberLook(b, l)
		if mode == "permission" {
			if err := os.Chmod(work, 0); err != nil {
				t.Fatal(err)
			}
		} else {
			info, err := os.Stat(work)
			if err != nil {
				t.Fatal(err)
			}
			writeClue(t, b.Home, "Projects/work/.git", "gitdir: ../main/.git/worktrees/fake")
			if err := os.Chtimes(work, info.ModTime(), info.ModTime()); err != nil {
				t.Fatal(err)
			}
		}
		if !d.Recheck(t.Context(), b) || len(d.Looks["Software"].Snapshot.Proofs) != 0 {
			t.Fatal("stale proof", mode)
		}
		if err := os.Chmod(work, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

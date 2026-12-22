package downloads

import (
	"io/fs"
	"os"
	"regexp"
	"slices"
	"testing"
)

func TestOriCarriesExactlyWhatTheBuildShips(t *testing.T) {
	build, err := os.ReadFile("build.mjs")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`for \(const file of \[([^\]]*)\]\)`).FindSubmatch(build)
	if list == nil {
		t.Fatal("build.mjs no longer lists its files where this test reads them")
	}
	var shipped, carried []string
	for _, name := range regexp.MustCompile(`'([^']+)'`).FindAllSubmatch(list[1], -1) {
		shipped = append(shipped, string(name[1]))
	}
	if err := fs.WalkDir(Files, ".", func(path string, entry fs.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			carried = append(carried, path)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	slices.Sort(shipped)
	slices.Sort(carried)
	if len(shipped) == 0 || !slices.Equal(shipped, carried) {
		t.Fatalf("build.mjs ships %v; Ori carries %v", shipped, carried)
	}
}

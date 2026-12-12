//go:build darwin && cgo

package filesearch

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestExplicitDownloadDate(t *testing.T) {
	f := setup(t)
	p := filepath.Join(f.docs, "Mix.wav")
	must(t, os.WriteFile(p, nil, 0600))
	must(t, unix.Setxattr(p, "com.apple.metadata:kMDItemDownloadedDate", []byte(`<?xml version="1.0"?><plist version="1.0"><date>2026-01-01T00:00:00Z</date></plist>`), 0))
	_, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	p1, err := f.Search(t.Context(), "local", Request{Filters: Filters{Date: "downloaded", From: &from}})
	must(t, err)
	if len(p1.Hits) != 1 || !p1.Hits[0].Downloaded.Equal(from) {
		t.Fatal(p1)
	}
}

// Opt-in only: an explicitly staged, disposable Spotlight-indexed fixture.
func TestLiveScopedSpotlight(t *testing.T) {
	root := os.Getenv("ORI_TEST_SPOTLIGHT_FIXTURE")
	if root == "" {
		t.Skip("requires an indexed disposable fixture")
	}
	v := Source{root: root}
	w, err := rootWitness(root)
	must(t, err)
	v.witness = w
	paths, err := HostNativeSearch()(t.Context(), []string{root}, "probe7610")
	must(t, err)
	if !slices.Contains(paths, filepath.Join(root, "OriProbe7610.wav")) {
		t.Fatal("fixture missing")
	}
	for _, p := range paths {
		rel, err := filepath.Rel(root, p)
		must(t, err)
		if !filepath.IsLocal(rel) {
			t.Fatal("unscoped native result")
		}
	}
	if _, ok := inspect(v, "OriProbe7610.wav"); !ok {
		t.Fatal("file not verified")
	}
	if _, ok := inspect(v, "vendor/OriProbe7610.wav"); ok {
		t.Fatal("excluded folder")
	}
}

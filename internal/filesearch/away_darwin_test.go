package filesearch

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestAwayScopeHonorsExclusionsWithoutLoadingLibraryText(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	_, err := f.DB.ExecContext(ctx, `INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES('demo','local',?,'w',1,'ready');
	 INSERT INTO library_sources(source,epoch,exclusions,snapshot) VALUES('demo','e','["Private"]','not an index')`, f.docs)
	must(t, err)
	root, err := f.AwayRoot(ctx, "local", "documents", []string{filepath.Join(f.docs, "Other workspace")})
	must(t, err)
	if !slices.Equal(root.Exclude, []string{"Other workspace", "Private"}) {
		t.Fatal(root.Exclude)
	}
	_, err = f.DB.ExecContext(ctx, `UPDATE library_sources SET exclusions='[]'`)
	must(t, err)
	next, err := f.AwayRoot(ctx, "local", "documents", nil)
	must(t, err)
	if len(next.Exclude) != 0 {
		t.Fatal(next.Exclude)
	}
	if _, err := f.AwayRoot(ctx, "local", "documents", []string{f.home}); !errors.Is(err, ErrOverlap) {
		t.Fatal(err)
	}
}

func TestAwayStopsBeforeNextRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "large.bin")
	must(t, os.WriteFile(path, make([]byte, 128<<10), 0600))
	file, err := os.Open(path)
	must(t, err)
	defer func() { _ = file.Close() }()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r := interruptible{ctx, file}
	data := make([]byte, 128<<10)
	if n, err := r.Read(data); err != nil || n != 64<<10 {
		t.Fatal(n, err)
	}
	cancel()
	if n, err := r.Read(data); !errors.Is(err, context.Canceled) || n != 0 {
		t.Fatal(n, err)
	}
}

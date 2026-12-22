package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestCollectionForgetAcrossExclusionAndInPlaceEdit(t *testing.T) {
	s, scope, d := singleSaved(t)
	id := makeCollection(t, s, d)
	finishSaved(t, s, savedRequest(t, s, d, true))
	open := collectionRequest(CollectionRequest{ID: id})
	item := scanDo(t, s, open).Matches.Items[0]
	scanDo(t, s, chooseFile(s, id, item, "exclude", false))
	old := scope.Root.Exclude
	scope.Root.Exclude = append(old, "Other")
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Paper.txt"), []byte("Edited invoice for tax year 2025."), 0600); err != nil {
		t.Fatal(err)
	}
	finishSaved(t, s, savedRequest(t, s, d, true))
	q := FileRequest{Key: "documents", Workspace: scope.Workspace}
	change(t, s, fileNamed(t, s, q, "Paper.txt"), FileEdit{Action: "forget"})
	scope.Root.Exclude = old
	finishSaved(t, s, savedRequest(t, s, d, true))
	if items := scanDo(t, s, open).Matches.Items; len(items) != 1 || items[0].Manual != "" {
		t.Fatal(items)
	}
}

func TestCollectionReplayAndUncertainReread(t *testing.T) {
	s, scope, d := singleSaved(t)
	for _, dir := range []string{"Personal", "Business"} {
		path := filepath.Join(scope.Root.Path, dir)
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(path, "Receipt.txt"), []byte("Other"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	id := makeCollection(t, s, d)
	finishSaved(t, s, savedRequest(t, s, d, true))
	open := collectionRequest(CollectionRequest{ID: id})
	other := collectionRequest(CollectionRequest{ID: id, Others: true})
	items := scanDo(t, s, other).Matches.Items
	if len(items) != 2 || items[0].Name != items[1].Name || items[0].Path == items[1].Path || items[0].Path == "" {
		t.Fatal(items)
	}
	include := chooseFile(s, id, items[0], "include", true)
	scanDo(t, s, include)
	for _, x := range scanDo(t, s, open).Matches.Items {
		if x.Manual == "include" {
			scanDo(t, s, chooseFile(s, id, x, "clear", false))
		}
	}
	rejectScan(t, s, include)
	scanDo(t, s, chooseFile(s, id, scanDo(t, s, other).Matches.Items[0], "include", true))
	// A real inventory of the same objects, but a failed parser checkpoint.
	ack := scanDo(t, s, savedRequest(t, s, d, true))
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	sel := run.Selected[0]
	if ok, err := s.inventory(t.Context(), "me", run, sel); err != nil || !ok {
		t.Fatal(ok, err)
	}
	for _, x := range items {
		if err := s.checkpoint(t.Context(), "me", run, sel, x.Path, retryNextTime, `{"status":"unreadable"}`, nil); err != nil {
			t.Fatal(err)
		}
	}
	scanDo(t, s, Request{Action: "scan-stop", Review: ack.Review, Revision: ack.Revision})
	got := scanDo(t, s, open).Matches.Items
	if len(got) != 2 {
		t.Fatal(got)
	}
	for _, x := range got {
		if x.NonMatch && (x.Manual != "include" || !x.Unchecked || x.Path != items[0].Path) {
			t.Fatal(x)
		}
	}
	if others := scanDo(t, s, other).Matches.Items; len(others) != 0 {
		t.Fatal("offered unreadable non-match", others)
	}
}

func TestCollectionPollDoesNotBlockStop(t *testing.T) {
	s, _, d := singleSaved(t)
	id := makeCollection(t, s, d)
	finishSaved(t, s, savedRequest(t, s, d, true))
	ack := scanDo(t, s, savedRequest(t, s, d, true))
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	resolve := s.resolve
	s.resolve = func(ctx context.Context, owner, key string) (Scope, error) {
		once.Do(func() { close(entered); <-release })
		return resolve(ctx, owner, key)
	}
	result := make(chan error, 1)
	go func() { _, err := s.Do(t.Context(), "me", collectionRequest(CollectionRequest{ID: id})); result <- err }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("missing access check")
	}
	stop := make(chan error, 1)
	go func() {
		_, err := s.Do(t.Context(), "me", Request{Action: "scan-stop", Revision: ack.Revision, Review: ack.Review})
		stop <- err
	}()
	select {
	case err := <-stop:
		close(release)
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("poll blocked stop")
	}
	if err := <-result; !errors.Is(err, ErrChanged) {
		t.Fatal("returned superseded projection", err)
	}
}

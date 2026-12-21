package awayreview

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func TestPickerReviewIsNotAccess(t *testing.T) {
	s, _ := fixture(t)
	pick := Request{Action: "scan-pick", Revision: s.revision}
	if _, err := s.Do(t.Context(), "me", pick); !errors.Is(err, filesearch.ErrUnavailable) {
		t.Fatal(err)
	}
	root := filesearch.AwayRoot{Path: "/Vol/One/Notes", Label: "One/Notes", Witness: "vol-A:1", Exclude: []string{"Secret"}}
	s.host.ChosenRoot = func(context.Context, string, string) (filesearch.AwayRoot, error) { return root, nil }
	s.host.PickFolder = func(context.Context) (string, bool, error) { return "", false, nil }
	if v := scanDo(t, s, pick); v.Choice != nil || s.choice.Token != "" {
		t.Fatal(v)
	}
	s.host.PickFolder = func(context.Context) (string, bool, error) { return root.Path, true, nil }
	offer := scanDo(t, s, pick).Choice
	if offer.Contents || offer.Location != root.Label || offer.Token == "" || offer.Excluded[0] != "Secret" {
		t.Fatal(offer)
	}
	r := Request{Action: "scan-review", Revision: s.revision, Choice: &FolderChoice{offer.Token, true}}
	if _, err := s.Do(t.Context(), "another", r); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	preview := scanDo(t, s, r).Choice
	if !preview.Contents || preview.Token == offer.Token {
		t.Fatal(preview)
	}
	rejectScan(t, s, r)
	scanDo(t, s, Request{Action: "scan-discard", Revision: s.revision, Choice: &preview.FolderChoice})
	if s.choice.Token != "" {
		t.Fatal("cancel left a token")
	}
	for _, change := range []func(){
		func() { root.Witness = "vol-B:1" }, func() { root.Exclude = nil },
		func() { s.choice.expires = time.Now() }, func() { s.choice.revision = "stale" },
	} {
		r.Choice = &scanDo(t, s, pick).Choice.FolderChoice
		change()
		rejectScan(t, s, r)
		if s.choice.Token != "" {
			t.Fatal("retained stale selection")
		}
	}
	if s.worker != nil || scanDo(t, s, Request{Action: "summary"}).Saved {
		t.Fatal("starting picker granted access")
	}
}

func TestPendingDialogDoesNotBlockForgetOrSurviveIt(t *testing.T) {
	s, _ := fixture(t)
	started, release := make(chan struct{}), make(chan struct{})
	s.host.PickFolder = func(context.Context) (string, bool, error) {
		close(started)
		<-release
		return "late", true, nil
	}
	s.host.ChosenRoot = func(context.Context, string, string) (filesearch.AwayRoot, error) {
		t.Error("resolved a late choice")
		return filesearch.AwayRoot{}, nil
	}
	result := make(chan error, 1)
	r := Request{Action: "scan-pick", Revision: s.revision}
	go func() { _, err := s.Do(t.Context(), "me", r); result <- err }()
	<-started
	rejectScan(t, s, r)
	scanDo(t, s, Request{Action: "forget", Revision: s.revision})
	close(release)
	if err := <-result; !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
}

package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Interleave two services on the same database after the first one reads its
// epoch but before its write. Their in-memory toolbar revisions are unrelated.
func TestConnectionEpochRejectsCompetingWrites(t *testing.T) {
	for _, action := range []string{"forget", "reject", "replace", "withdraw", "shallow"} {
		t.Run(action, func(t *testing.T) {
			s, scopes, a := connectionFixture(t)
			other := New(s.db, s.resolve, s.host)
			defer other.Close()
			ctx := t.Context()
			reviewAll(t, s, "one", "")
			endReview(t, s)
			v := historyView(t, s, "one")
			fields := map[string]SharedFields{"documents": {}, "downloads": {}}
			r := shareRequest(v, fields)
			at := 1
			if action != "withdraw" && action != "shallow" {
				v = shareFolders(t, s, fields)
				r = decisionRequest(v, "confirm", "")
				at = 2 // already scanned the files
			}
			calls := 0
			s.host.Assistant = func(context.Context, string) Assistant {
				calls++
				if calls != at {
					return *a
				}
				var err error
				switch action {
				case "forget":
					q := connectionFile(t, v, "documents")
					q.Source = ""
					change(t, other, q, FileEdit{Action: "forget"})
				case "reject":
					decide(t, other, historyView(t, other, "one"), "reject", "")
				case "replace":
					err = os.WriteFile(filepath.Join(scopes["documents"].Root.Path, "Private.txt"), []byte("Replaced"), 0600)
				case "withdraw":
					_, err = other.Do(ctx, "me", Request{Action: "withdraw", Revision: other.revision, Withdraw: "documents"})
				case "shallow":
					sel := other.offer(ctx, "me", "documents").Selection
					err = other.save(ctx, "me", session{ID: "cut", State: "waiting", Selected: []Selection{sel}})
				}
				if err != nil {
					t.Fatal(err)
				}
				return *a
			}
			if _, err := s.Do(ctx, "me", r); !errors.Is(err, ErrChanged) || calls != at {
				t.Fatal("stale write", calls, err)
			}
			var accepted int
			if err := s.db.QueryRow(`SELECT count(*) FROM away_connections WHERE choice='confirm'`).Scan(&accepted); err != nil || accepted != 0 {
				t.Fatal(accepted, err)
			}
		})
	}
}

func TestConnectionInspectionRechecksAfterExplanation(t *testing.T) {
	s, _, a := connectionFixture(t)
	v := connectedReview(t, s, "one")
	s.host.Choices = func(context.Context, string, string, Scope, string) Choices {
		a.ID = ""
		return Choices{}
	}
	refused(t, s, "me", connectionFile(t, v, "documents"))
}

func TestConnectionScanYieldsToWithdrawal(t *testing.T) {
	s, _, a := connectionFixture(t)
	v := connectedReview(t, s, "one")
	entered, resume := make(chan struct{}), make(chan struct{})
	s.host.Assistant = func(context.Context, string) Assistant {
		select {
		case <-entered:
		default:
			close(entered)
			<-resume
		}
		return *a
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := s.Do(ctx, "me", decisionRequest(v, "confirm", ""))
		result <- err
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		close(resume)
		t.Fatal("scan never started")
	}
	withdrawn := make(chan error, 1)
	go func() {
		_, err := s.Do(ctx, "me", Request{Action: "withdraw", Revision: v.Revision, Withdraw: "desktop"})
		withdrawn <- err
	}()
	select {
	case err := <-withdrawn:
		close(resume)
		if err != nil || !errors.Is(<-result, ErrChanged) {
			t.Fatal(err)
		}
	case <-ctx.Done():
		close(resume)
		t.Fatal("withdrawal blocked by scan")
	}
}

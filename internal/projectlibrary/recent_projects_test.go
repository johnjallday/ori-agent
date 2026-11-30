package projectlibrary

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type recentFixture struct {
	s      *RecentProjects
	k      Scope
	root   string
	p      RecentProviders
	calls  int
	result []int
	err    error
}

func newRecentFixture(t *testing.T, count int) *recentFixture {
	t.Helper()
	ws, k := libraryHome(t)
	s := NewStore(ws).WithProviderEvidence(func(Scope, *workspace.Workspace) bool { return true })
	initializeLibrary(t, s, k)
	doc, err := s.Read(k)
	if err != nil {
		t.Fatal(err)
	}
	p, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	identity := func(path string) string {
		t.Helper()
		info, e := os.Stat(path)
		if e != nil {
			t.Fatal(e)
		}
		id, e := directoryIdentity(info)
		if e != nil {
			t.Fatal(e)
		}
		return id
	}
	doc.Roots = []Root{{ID: "root", Path: p, FileIdentity: identity(p), Revision: 1, ApprovedAt: at}}
	doc.Scans = []Scan{{ID: "scan", RootID: "root", RootRevision: 1, Status: "complete", RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("f", 64), StartedAt: at, FinishedAt: &at}}
	for i := range count {
		id := fmt.Sprintf("song-%03d", i)
		folder := filepath.Join(p, id)
		if err = os.Mkdir(folder, 0o750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(folder, "Mix.rpp"), []byte("synthetic"), 0o600); err != nil {
			t.Fatal(err)
		}
		doc.Entries = append(doc.Entries, Entry{ID: id, Revision: 1, Fields: Fields{DisplayName: "Song " + id, NextAction: "owner note"}, Observations: []Observation{{RootID: "root", RelativeFolder: id, FileIdentity: identity(folder), Format: "reaper", Alternates: []string{"Mix.rpp"}, ScanID: "scan", Availability: "available", ScannedAt: at}}})
	}
	if !doc.valid(k) {
		t.Fatal("invalid catalog fixture")
	}
	data, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	err = ws.Update(k.HomeID, func(w *workspace.Workspace) error {
		w.Kind = "group"
		state := w.GetAssistantProgramState()
		state.ProjectLibrary = data
		w.SetAssistantProgramState(state)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err = db.Exec(`INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?, 'Synthetic Home', ?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, k.HomeID, k.OwnerUserID); err != nil {
		t.Fatal(err)
	}
	f := &recentFixture{k: k, root: p, p: RecentProviders{Home: "music1", Reader: "reader1"}, result: []int{}}
	f.s = NewRecentProjects(db, NewRoots(s, nil, nil, filejanitor.RootGuards{HomeDir: filepath.Dir(p)}), func(Scope, *workspace.Workspace) RecentProviders { return f.p }, func(_ context.Context, _ plugin.InstalledPlugin, _ string, _ []string) ([]int, error) {
		f.calls++
		return f.result, f.err
	}, nil)
	return f
}
func (f *recentFixture) view(t *testing.T) RecentView {
	t.Helper()
	v, err := f.s.View(t.Context(), f.k)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func (f *recentFixture) permission(t *testing.T, action string) RecentView {
	t.Helper()
	err := f.s.Permission(t.Context(), f.k, action, f.view(t).Epoch)
	if err != nil {
		t.Fatal(err)
	}
	return f.view(t)
}
func (f *recentFixture) refresh(t *testing.T) RecentView {
	t.Helper()
	err := f.s.Refresh(t.Context(), f.k, f.view(t).Epoch)
	if err != nil {
		t.Fatal(err)
	}
	return f.view(t)
}
func TestRecentProjectsOwnerLifecycle(t *testing.T) {
	f := newRecentFixture(t, 2)
	v := f.view(t)
	if v.Enabled || v.State != "unknown" || !v.Available || f.s.Refresh(t.Context(), f.k, v.Epoch) == nil || f.calls != 0 {
		t.Fatal(v)
	}
	grant := f.permission(t, "allow")
	if grant.Shared || grant.State != "unknown" || f.calls != 0 {
		t.Fatal(grant)
	}
	shared := f.permission(t, "share")
	if !shared.Shared || f.calls != 0 {
		t.Fatal(shared)
	}
	f.result = []int{1, 0}
	v = f.refresh(t)
	if v.State != "matches" || len(v.Rows) != 2 || v.Rows[0].ID != "song-001" || v.Rows[1].ID != "song-000" {
		t.Fatal(v)
	}
	record, err := f.s.record(t.Context(), f.k)
	if err != nil || strings.Contains(record.snapshot, f.root) || strings.Contains(record.snapshot, "Mix.rpp") || strings.Contains(record.snapshot, "owner note") || !strings.Contains(record.snapshot, "REAPER’s last-written Recent Projects list") {
		t.Fatal("snapshot persisted non-record data or lost its source")
	}
	success := *v.CheckedAt
	for _, result := range [][]int{nil, {-1}, {2}, {0, 0}} {
		f.result = result
		v = f.refresh(t)
		if v.State != "stale" || v.Reason != "incomplete" || !v.CheckedAt.Equal(success) || len(v.Rows) != 2 {
			t.Fatal(v)
		}
	}
	f.result = []int{}
	v = f.refresh(t)
	if v.State != "no_match" || v.Rows == nil || len(v.Rows) != 0 || v.CheckedAt.Before(success) {
		t.Fatal(v)
	}
	success = *v.CheckedAt
	f.err = errors.New("untrusted reader detail")
	v = f.refresh(t)
	if v.State != "stale" || !v.CheckedAt.Equal(success) || v.Reason != "incomplete" {
		t.Fatal(v)
	}
	calls := f.calls
	f.p.Reader = ""
	v = f.refresh(t)
	if v.State != "stale" || v.Reason != "provider_unavailable" || f.calls != calls {
		t.Fatal(v)
	}
	f.p.Home = ""
	v = f.permission(t, "forget")
	if v.Enabled || v.Shared || v.CheckedAt != nil || len(v.Rows) != 0 || v.Epoch == shared.Epoch {
		t.Fatal(v)
	}
	f.p.Reader, f.p.Home = "reader1", "music1"
	if f.s.Permission(t.Context(), f.k, "allow", "") == nil || f.s.Refresh(t.Context(), f.k, shared.Epoch) == nil {
		t.Fatal("stale grant resurrected")
	}
	v = f.permission(t, "allow")
	if v.State != "unknown" || v.Shared || v.CheckedAt != nil || v.Reason != "" {
		t.Fatal(v)
	}
	other := f.k
	other.OwnerUserID = "foreign"
	if _, err := f.s.View(t.Context(), other); err == nil {
		t.Fatal("foreign owner inherited grant")
	}
}
func TestRecentProjectsRevalidatesEntireComparedSet(t *testing.T) {
	for _, change := range []string{"forget", "regrant", "root", "provider", "unmatched file", "new refresh"} {
		t.Run(change, func(t *testing.T) {
			f := newRecentFixture(t, 2)
			g := f.permission(t, "allow")
			old := f.refresh(t)
			if old.State != "no_match" {
				t.Fatal(old)
			}
			started, release := make(chan struct{}), make(chan struct{})
			f.s.read = func(context.Context, plugin.InstalledPlugin, string, []string) ([]int, error) {
				close(started)
				<-release
				return []int{0}, nil
			}
			done := make(chan error, 1)
			go func() { done <- f.s.Refresh(t.Context(), f.k, g.Epoch) }()
			<-started
			switch change {
			case "forget", "regrant":
				f.permission(t, "forget")
				if change == "regrant" {
					f.permission(t, "allow")
				}
			case "provider":
				f.p.Reader = "reinstalled"
			case "unmatched file":
				if err := os.Rename(filepath.Join(f.root, "song-001", "Mix.rpp"), filepath.Join(f.root, "gone")); err != nil {
					t.Fatal(err)
				}
			case "root":
				r := f.s.roots
				doc, err := r.library.Read(f.k)
				if err != nil {
					t.Fatal(err)
				}
				review, err := r.ReviewRevoke(f.k, "root", doc.Revision)
				if err != nil {
					t.Fatal(err)
				}
				if _, _, err = r.CommitRevoke(f.k, "root", review.Token, "revoke"); err != nil {
					t.Fatal(err)
				}
			case "new refresh":
				r := NewRecentProjects(f.s.db, f.s.roots, f.s.providers, func(context.Context, plugin.InstalledPlugin, string, []string) ([]int, error) { return []int{1}, nil }, nil)
				if err := r.Refresh(t.Context(), f.k, g.Epoch); err != nil {
					t.Fatal(err)
				}
			}
			close(release)
			err := <-done
			v := f.view(t)
			switch change {
			case "new refresh":
				if !errors.Is(err, ErrConflict) || len(v.Rows) != 1 || v.Rows[0].ID != "song-001" {
					t.Fatal(v, err)
				}
			case "forget", "regrant":
				if !errors.Is(err, ErrConflict) || v.CheckedAt != nil || v.State != "unknown" || len(v.Rows) != 0 {
					t.Fatal(v, err)
				}
			default:
				if err != nil || v.State != "stale" || !v.CheckedAt.Equal(*old.CheckedAt) || len(v.Rows) != 0 {
					t.Fatal(v, err)
				}
			}
		})
	}
}
func TestRecentProjectsNeverBatchesGuessesOrReadsEmptySet(t *testing.T) {
	for _, tc := range []struct {
		n     int
		want  string
		calls int
	}{{0, "no_candidates", 0}, {256, "", 1}, {257, "over_limit", 0}} {
		t.Run(fmt.Sprint(tc.n), func(t *testing.T) {
			f := newRecentFixture(t, tc.n)
			f.permission(t, "allow")
			v := f.refresh(t)
			if v.Reason != tc.want || f.calls != tc.calls {
				t.Fatal(v.Reason, f.calls)
			}
		})
	}
	t.Run("ambiguous identity", func(t *testing.T) {
		f := newRecentFixture(t, 2)
		f.permission(t, "allow")
		a, b := filepath.Join(f.root, "song-000", "Mix.rpp"), filepath.Join(f.root, "song-001", "Mix.rpp")
		if err := os.Remove(b); err != nil {
			t.Fatal(err)
		}
		if err := os.Link(a, b); err != nil {
			t.Fatal(err)
		}
		if v := f.refresh(t); v.Reason != "ambiguous_candidates" || f.calls != 0 {
			t.Fatal(v)
		}
	})
}
func TestRecentProjectsWireUsesFreshExactPathBytes(t *testing.T) {
	f := newRecentFixture(t, 2)
	f.permission(t, "allow")
	var prior string
	f.s.read = func(_ context.Context, _ plugin.InstalledPlugin, nonce string, keys []string) ([]int, error) {
		key, err := hex.DecodeString(nonce)
		if err != nil || len(key) != 16 || prior == nonce || len(keys) != 2 {
			t.Fatal("invalid or reused comparison")
		}
		prior = nonce
		h := hmac.New(sha256.New, key)
		_, _ = h.Write([]byte(filepath.Join(f.root, "song-001", "Mix.rpp")))
		i := slices.Index(keys, hex.EncodeToString(h.Sum(nil)))
		if i < 0 {
			t.Fatal("absent exact path")
		}
		return []int{i}, nil
	}
	for range 2 {
		v := f.refresh(t)
		if v.State != "matches" || len(v.Rows) != 1 || v.Rows[0].ID != "song-001" {
			t.Fatal(v)
		}
	}
}

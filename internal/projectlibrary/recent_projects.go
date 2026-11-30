package projectlibrary

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"golang.org/x/sync/singleflight"
)

type RecentRow struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	WorkspaceID string `json:"workspace_id,omitempty"`
	Note        string `json:"recap,omitempty"`
	Next        string `json:"next_action,omitempty"`
}
type RecentView struct {
	State     string      `json:"state"`
	Reason    string      `json:"reason,omitempty"`
	Source    string      `json:"source"`
	CheckedAt *time.Time  `json:"last_checked,omitempty"`
	Rows      []RecentRow `json:"rows"`
	Epoch     string      `json:"epoch"`
	Enabled   bool        `json:"enabled"`
	Shared    bool        `json:"shared"`
	Available bool        `json:"available"`
}

// Losing the private reader need not hide a dated record from the authorized
// Manager; losing the pinned Home installation always prevents sharing it.
type RecentProviders struct {
	Home, Reader string
	Plugin       plugin.InstalledPlugin
}
type RecentProviderCheck func(Scope, *workspace.Workspace) RecentProviders
type RecentReader func(context.Context, plugin.InstalledPlugin, string, []string) ([]int, error)
type RecentProjects struct {
	db        *database.DB
	roots     *Roots
	providers RecentProviderCheck
	read      RecentReader
	gate      *resetstate.WorkGate
	checks    singleflight.Group
}

func NewRecentProjects(db *database.DB, roots *Roots, providers RecentProviderCheck, read RecentReader, gate *resetstate.WorkGate) *RecentProjects {
	return &RecentProjects{db: db, roots: roots, providers: providers, read: read, gate: gate}
}

type recentSnapshot struct {
	Source  string    `json:"source"`
	IDs     []string  `json:"entry_ids"`
	Checked time.Time `json:"checked_at"`
	Digest  string    `json:"compared_digest"`
	Count   int       `json:"compared_count"`
}
type recentRecord struct {
	epoch, provider, attempt, refresh, snapshot string
	shared                                      bool
}

func (s *RecentProjects) record(ctx context.Context, k Scope) (recentRecord, error) {
	var r recentRecord
	err := s.db.QueryRowContext(ctx, `SELECT epoch,provider,shared,attempt,refresh_id,snapshot FROM music_recent_projects WHERE home_id=? AND owner_id=?`, k.HomeID, k.OwnerUserID).Scan(&r.epoch, &r.provider, &r.shared, &r.attempt, &r.refresh, &r.snapshot)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return r, err
}
func (s *RecentProjects) home(k Scope) (*workspace.Workspace, folderdigest.ProjectApp, error) {
	app, reviewed := folderdigest.ProjectAppForHome(k.ProviderID, k.ProgramID)
	if s == nil || s.db == nil || s.roots == nil || s.roots.library == nil || !k.valid() || !reviewed {
		return nil, app, ErrUnavailable
	}
	h, err := s.roots.library.workspaces.Get(k.HomeID)
	if err != nil || !ownedVisibleWorkspace(h, k.HomeID, k.OwnerUserID) || h.Kind != "group" || h.GetAssistantProjectLink() != nil {
		return nil, app, ErrUnavailable
	}
	st := h.GetAssistantProgramState()
	if st == nil || st.Key.Normalize() != (workspace.AssistantProgramKey{OwnerUserID: k.OwnerUserID, PluginID: k.ProviderID, ProgramID: k.ProgramID}) {
		return nil, app, ErrUnavailable
	}
	return h, app, nil
}
func (s *RecentProjects) evidence(k Scope) RecentProviders {
	h, _, err := s.home(k)
	if err != nil || s.providers == nil {
		return RecentProviders{}
	}
	return s.providers(k, h)
}
func (p RecentProviders) stamp() string {
	if p.Home == "" || p.Reader == "" {
		return ""
	}
	return p.Home + ":" + p.Reader // sharing is bound separately to the Home installation
}

// Consent changes compare the displayed epoch. Forget leaves only a new
// epoch/tombstone: even a delayed first opt-in cannot revive a removed grant.
// The local Home row is not present in exported/imported workspace state.
func (s *RecentProjects) Permission(ctx context.Context, k Scope, action, expected string) error {
	if _, _, err := s.home(k); err != nil {
		return err
	}
	release, err := s.gate.Enter()
	if err != nil {
		return err
	}
	defer release()
	var provider string
	switch action {
	case "allow", "share":
		provider = s.evidence(k).stamp()
		if s.read == nil || provider == "" {
			return ErrUnavailable
		}
	case "unshare", "forget":
	default:
		return ErrConflict
	}
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO music_recent_projects(home_id,owner_id) VALUES(?,?) ON CONFLICT DO NOTHING`, k.HomeID, k.OwnerUserID); err != nil {
			return err
		}
		var out sql.Result
		var err error
		epoch := newID()
		switch action {
		case "allow":
			out, err = tx.ExecContext(ctx, `UPDATE music_recent_projects SET epoch=?,provider=?,shared=0,snapshot='',attempt='',refresh_id='' WHERE home_id=? AND owner_id=? AND epoch=? AND provider=''`, epoch, provider, k.HomeID, k.OwnerUserID, expected)
		case "forget":
			out, err = tx.ExecContext(ctx, `UPDATE music_recent_projects SET epoch=?,provider='',shared=0,snapshot='',attempt='',refresh_id='' WHERE home_id=? AND owner_id=? AND epoch=?`, epoch, k.HomeID, k.OwnerUserID, expected)
		case "share":
			out, err = tx.ExecContext(ctx, `UPDATE music_recent_projects SET epoch=?,shared=1,refresh_id='' WHERE home_id=? AND owner_id=? AND epoch=? AND provider=?`, epoch, k.HomeID, k.OwnerUserID, expected, provider)
		case "unshare":
			out, err = tx.ExecContext(ctx, `UPDATE music_recent_projects SET epoch=?,shared=0,refresh_id='' WHERE home_id=? AND owner_id=? AND epoch=? AND provider<>''`, epoch, k.HomeID, k.OwnerUserID, expected)
		}
		return changedRecent(out, err)
	})
}
func changedRecent(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		return ErrConflict
	}
	return nil
}

// View is inert. In particular an unconsented Home doesn't even construct a
// comparison set. A failed attempt or changed input never updates CheckedAt.
func (s *RecentProjects) View(ctx context.Context, k Scope) (RecentView, error) {
	var v RecentView
	_, app, err := s.home(k)
	if err != nil {
		return v, err
	}
	r, err := s.record(ctx, k)
	if err != nil {
		return v, err
	}
	p := s.evidence(k).stamp()
	v = RecentView{Rows: []RecentRow{}, State: "unknown", Source: app.RecentSource(), Epoch: r.epoch, Enabled: r.provider != "", Shared: r.shared, Available: p != "" && s.read != nil && (r.provider == "" || r.provider == p)}
	if !v.Enabled || r.snapshot == "" {
		v.Reason = r.attempt
		if !v.Available {
			v.Reason = "provider_unavailable"
		}
		return v, nil
	}
	var snap recentSnapshot
	if json.Unmarshal([]byte(r.snapshot), &snap) != nil || snap.Source != v.Source || snap.Checked.IsZero() || !validDigest(snap.Digest) || snap.Count < 1 || snap.Count > 256 || snap.IDs == nil || len(snap.IDs) > 99 {
		return RecentView{}, ErrCorrupt
	}
	v.CheckedAt = &snap.Checked
	err = s.roots.withRecentSet(ctx, k, app, func(set recentSet) error {
		for _, id := range snap.IDs {
			if row, ok := set.rows[id]; ok {
				v.Rows = append(v.Rows, row)
			}
		}
		v.State = "stale"
		switch {
		case !v.Available:
			v.Reason = "provider_unavailable"
		case r.attempt != "ok":
			v.Reason = r.attempt
		case set.reason != "":
			v.Reason = set.reason
		case snap.Digest != set.digest || len(set.files) != snap.Count || len(v.Rows) != len(snap.IDs):
			v.Reason = "library_changed"
		case len(v.Rows) == 0:
			v.State = "no_match"
		default:
			v.State = "matches"
		}
		after, err := s.record(ctx, k)
		if err != nil || r != after {
			return ErrConflict
		}
		return nil
	})
	if err != nil {
		return RecentView{}, err
	}
	return v, nil
}

// Coalesce overlapping visits with the same grant, not different grants.
// A second process claiming this Home supersedes the older refresh by ID.
func (s *RecentProjects) Refresh(ctx context.Context, k Scope, epoch string) error {
	_, app, err := s.home(k)
	if err != nil {
		return err
	}
	_, err, _ = s.checks.Do(recentHash(selectionScope(k), epoch), func() (any, error) { return nil, s.refresh(ctx, k, epoch, app) })
	return err
}
func (s *RecentProjects) refresh(ctx context.Context, k Scope, epoch string, app folderdigest.ProjectApp) error {
	release, err := s.gate.Enter()
	if err != nil {
		return err
	}
	defer release()
	r, err := s.record(ctx, k)
	if err != nil {
		return err
	}
	if r.provider == "" || r.epoch != epoch {
		return ErrConflict
	}
	id := newID()
	err = changedRecent(s.db.ExecContext(ctx, `UPDATE music_recent_projects SET refresh_id=?,attempt='incomplete' WHERE home_id=? AND owner_id=? AND epoch=? AND provider=?`, id, k.HomeID, k.OwnerUserID, epoch, r.provider))
	if err != nil {
		return err
	}
	finish := func(reason string, snap *recentSnapshot) error {
		if snap == nil {
			return changedRecent(s.db.ExecContext(ctx, `UPDATE music_recent_projects SET attempt=? WHERE home_id=? AND owner_id=? AND epoch=? AND refresh_id=?`, reason, k.HomeID, k.OwnerUserID, epoch, id))
		}
		data, err := json.Marshal(snap)
		if err != nil {
			return err
		}
		return changedRecent(s.db.ExecContext(ctx, `UPDATE music_recent_projects SET attempt='ok',snapshot=? WHERE home_id=? AND owner_id=? AND epoch=? AND refresh_id=?`, string(data), k.HomeID, k.OwnerUserID, epoch, id))
	}
	p := s.evidence(k)
	if p.stamp() != r.provider || s.read == nil {
		return finish("provider_unavailable", nil)
	}
	var before recentSet
	if err = s.roots.withRecentSet(ctx, k, app, func(set recentSet) error { before = set; return nil }); err != nil {
		return err
	}
	if before.reason != "" {
		return finish(before.reason, nil)
	}
	nonce, keys, err := before.wire()
	if err != nil {
		return finish("incomplete", nil)
	}
	current, err := s.record(ctx, k)
	if err != nil || current.epoch != epoch || current.refresh != id {
		return ErrConflict
	}
	p = s.evidence(k)
	if p.stamp() != r.provider {
		return finish("provider_unavailable", nil)
	}
	indices, err := s.read(ctx, p.Plugin, nonce, keys)
	if err != nil || indices == nil || len(indices) > 99 {
		return finish("incomplete", nil)
	}
	ids := []string{}
	seen := map[int]bool{}
	entries := map[string]bool{}
	for _, i := range indices {
		if i < 0 || i >= len(keys) || seen[i] {
			return finish("incomplete", nil)
		}
		seen[i] = true
		entry := before.files[i].id
		if !entries[entry] {
			entries[entry] = true
			ids = append(ids, entry)
		}
	}
	return s.roots.withRecentSet(ctx, k, app, func(now recentSet) error {
		if s.evidence(k).stamp() != r.provider {
			return finish("provider_unavailable", nil)
		}
		if now.reason != "" {
			return finish(now.reason, nil)
		}
		if now.digest != before.digest {
			return finish("incomplete", nil)
		}
		return finish("ok", &recentSnapshot{Source: app.RecentSource(), IDs: ids, Checked: s.roots.library.now().UTC(), Digest: now.digest, Count: len(now.files)})
	})
}

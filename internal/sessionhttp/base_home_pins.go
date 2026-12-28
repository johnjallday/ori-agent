package sessionhttp

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/session"
)

type homePinReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// Resolve both valid choices before filling holes. Otherwise losing slot one
// can also displace slot two when it contains the oldest remaining member.
func resolveHomePins(ctx context.Context, db homePinReader, owner, base, parent string, members []session.BasePinMember) (*session.BaseHomePins, error) {
	if len(members) < 4 {
		return nil, nil
	}
	var pins session.BaseHomePins
	var revision int64
	err := db.QueryRowContext(ctx, `SELECT revision,first_id,second_id FROM base_home_pins WHERE owner_id=? AND base_id=?`, owner, base).Scan(&revision, &pins.IDs[0], &pins.IDs[1])
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	slices.SortFunc(members, func(a, b session.BasePinMember) int {
		if order := a.CreatedAt.Compare(b.CreatedAt); order != 0 {
			return order
		}
		return cmp.Compare(a.ID, b.ID)
	})
	for i, id := range pins.IDs {
		if !slices.ContainsFunc(members, func(m session.BasePinMember) bool { return m.ID == id }) || (i == 1 && id == pins.IDs[0]) {
			pins.IDs[i] = ""
		}
	}
	for i, id := range pins.IDs {
		if id != "" {
			continue
		}
		for _, m := range members {
			if !slices.Contains(pins.IDs[:], m.ID) {
				pins.IDs[i] = m.ID
				break
			}
		}
	}
	pins.Version, err = digestJSON([]any{owner, base, parent, revision, pins.IDs, members})
	return &pins, err
}

func (h *Handler) attachBaseHomePins(ctx context.Context, owner string, roots []session.Workspace) {
	if owner == "" || h.store == nil || h.store.DB() == nil {
		return
	}
	for i := range roots {
		base := &roots[i]
		h.attachBaseHomePins(ctx, owner, base.Children)
		if !base.IsGroup() || base.NavigationKind == "" || base.OwnerUserID != owner {
			continue
		}
		var members []session.BasePinMember
		var visit func([]session.Workspace)
		visit = func(rows []session.Workspace) {
			for j := range rows {
				row := &rows[j]
				// The tree already excludes missing and trashed branches.
				if row.OwnerUserID != owner {
					continue
				}
				if !row.IsGroup() {
					members = append(members, session.BasePinMember{ID: row.ID, ParentID: row.ParentID, CreatedAt: row.CreatedAt.UTC()})
				}
				visit(row.Children)
			}
		}
		visit(base.Children)
		// Missing preferences leave the tree navigable but unable to submit
		// a replacement. Never issue a new version from a failed read.
		if pins, err := resolveHomePins(ctx, h.store.DB(), owner, base.ID, base.ParentID, members); err == nil {
			base.HomePins = pins
		} else {
			base.HomePinsUnavailable = true
		}
	}
}

var errHomePinsChanged = errors.New("base shortcuts or membership changed")

// ReplaceBaseHomePin changes a single reviewed shortcut. No owner, second
// choice, file, desk resource, map anchor or membership is supplied by the UI.
func (h *Handler) ReplaceBaseHomePin(w http.ResponseWriter, r *http.Request) {
	home, owner, ok := h.ownedWorkspace(w, r)
	if !ok {
		return
	}
	var change struct {
		Version   string `json:"version"`
		Replace   string `json:"replace_id"`
		Workspace string `json:"workspace_id"`
	}
	if !decodeStrictAction(w, r, &change, "Invalid Home shortcut") {
		return
	}
	if change.Version == "" || change.Replace == "" || change.Workspace == "" || change.Replace == change.Workspace {
		_ = orihttp.RespondBadRequest(w, "Choose a workspace and a different shortcut")
		return
	}
	ctx, base := r.Context(), home.ID
	if h.store == nil || h.store.DB() == nil || h.workspaceStore == nil {
		_ = orihttp.RespondNotFound(w, "Base unavailable")
		return
	}
	row, err := h.store.GetWorkspace(ctx, base)
	if err != nil || row == nil || !row.IsGroup() || h.navigationKind(owner, row, h.hydrateWorkspaceMetadataInto(row)) == "" {
		_ = orihttp.RespondNotFound(w, "Base unavailable")
		return
	}
	err = h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		// Acquire SQLite's writer lock before reading choices or members.
		// Two first-time saves must not both act on the default pair.
		if _, err := tx.ExecContext(ctx, `INSERT INTO base_home_pins(owner_id,base_id,revision,first_id,second_id)
            SELECT ?,id,0,'','' FROM workspaces WHERE id=? AND owner_user_id=?
            ON CONFLICT(owner_id,base_id) DO NOTHING`, owner, base, owner); err != nil {
			return err
		}
		var valid bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=? AND kind='group'
            AND owner_user_id=? AND status='active' AND COALESCE(parent_id,'')=? AND version=?)`, base, owner, row.ParentID, home.Version).Scan(&valid); err != nil {
			return err
		}
		if !valid {
			return errHomePinsChanged
		}
		members, err := session.BasePinMembers(ctx, tx, owner, base)
		if err != nil {
			return err
		}
		pins, err := resolveHomePins(ctx, tx, owner, base, row.ParentID, members)
		if err != nil {
			return err
		}
		if pins == nil || pins.Version != change.Version {
			return errHomePinsChanged
		}
		slot := slices.Index(pins.IDs[:], change.Replace)
		if slot < 0 || slices.Contains(pins.IDs[:], change.Workspace) ||
			!slices.ContainsFunc(members, func(m session.BasePinMember) bool { return m.ID == change.Workspace }) {
			return errHomePinsChanged
		}
		pins.IDs[slot] = change.Workspace
		_, err = tx.ExecContext(ctx, `UPDATE base_home_pins SET revision=revision+1,first_id=?,second_id=? WHERE owner_id=? AND base_id=?`, pins.IDs[0], pins.IDs[1], owner, base)
		return err
	})
	if errors.Is(err, errHomePinsChanged) {
		_ = orihttp.RespondConflict(w, "The Base changed. Review its current shortcuts.")
	} else if err != nil {
		_ = orihttp.RespondInternalError(w, "Could not save the Home shortcut")
	} else {
		_ = orihttp.RespondSuccess(w, map[string]bool{"saved": true})
	}
}

package projectlibrary

import (
	"context"
	"strings"
	"time"
)

// Deliberately not an embedding of RecentView: the model cannot see a
// workspace link, note, grant epoch, compared-set witness, or a sixth title.
type ManagerRecentRow struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ManagerRecents contains only the shared, foreground chat projection.
type ManagerRecents struct {
	State     string             `json:"state"`
	Reason    string             `json:"reason,omitempty"`
	Source    string             `json:"source"`
	CheckedAt *time.Time         `json:"last_checked,omitempty"`
	Rows      []ManagerRecentRow `json:"rows"`
	More      bool               `json:"has_more"`
}

// ManagerGrant is an exposure hint for the interactive chat adapter, not a
// permission token given to the model. Recheck it before AND after projection.
func (s *RecentProjects) ManagerGrant(ctx context.Context, owner string, who ManagerAuthority) (string, error) {
	if s == nil || s.db == nil || s.roots == nil || s.roots.library == nil || s.providers == nil || owner == "" || who.HomeID == "" || who.Run != (ManagerRunContext{}) {
		return "", ErrUnavailable
	}
	k := Scope{OwnerUserID: owner, HomeID: who.HomeID, ProviderID: "music-project-management", ProgramID: "music-producer-assistant"}
	// All other foreground chats stop at this indexed lookup. Without a
	// separately shared grant, don't load a catalog or inspect any file.
	r, err := s.record(ctx, k)
	if err != nil || !r.shared || r.epoch == "" {
		return "", ErrUnavailable
	}
	bound, err := s.roots.library.authorizeManager(who)
	if err != nil || bound != k {
		return "", ErrUnavailable
	}
	home, err := s.home(k)
	if err != nil {
		return "", ErrUnavailable
	}
	var exact bool
	for _, i := range home.GetAgentInstances() {
		if i.ID == who.AgentInstanceID && i.RoleID == "portfolio_manager" {
			exact = true
			break
		}
	}
	if !exact {
		return "", ErrUnavailable
	}
	music, _, ok := strings.Cut(r.provider, ":")
	if !ok || music == "" || music != s.providers(k, home).Music {
		return "", ErrUnavailable
	}
	return r.epoch, nil
}

// ForManager returns the Dashboard's state with no owner controls, links,
// or saved notes. It never refreshes from the plugin.
func (s *RecentProjects) ForManager(ctx context.Context, owner string, who ManagerAuthority, epoch string) (ManagerRecents, error) {
	var out ManagerRecents
	if g, err := s.ManagerGrant(ctx, owner, who); err != nil || g != epoch {
		return out, ErrUnavailable
	}
	k := Scope{OwnerUserID: owner, HomeID: who.HomeID, ProviderID: "music-project-management", ProgramID: "music-producer-assistant"}
	v, err := s.View(ctx, k)
	if err != nil || !v.Shared || !v.Enabled || v.Epoch != epoch {
		return out, ErrUnavailable
	}
	out = ManagerRecents{State: v.State, Reason: v.Reason, Source: v.Source, CheckedAt: v.CheckedAt, Rows: []ManagerRecentRow{}, More: len(v.Rows) > 5}
	for _, row := range v.Rows[:min(len(v.Rows), 5)] {
		out.Rows = append(out.Rows, ManagerRecentRow{ID: row.ID, Name: row.Name})
	}
	if g, err := s.ManagerGrant(ctx, owner, who); err != nil || g != epoch {
		return ManagerRecents{}, ErrUnavailable
	}
	return out, nil
}

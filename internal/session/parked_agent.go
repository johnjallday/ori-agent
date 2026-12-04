package session

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ParkedManagerSharedDataKey marks a trashed workspace whose own manager was
// parked with it: shared_data[key] = {"name": <the name it was parked under>}.
const ParkedManagerSharedDataKey = workspace.ParkedManagerSharedDataKey

// parkedAgentPrefix starts every parked alias. An agent name can never hold a
// slash, so no live agent can share an alias.
const parkedAgentPrefix = "parked/"

// ParkedAgentName is the agent_name a parked manager's conversations carry
// while its workspace is in the Trash. Nothing that reads or deletes by an
// agent's name can reach them, so a later agent with the manager's old name
// neither lists nor deletes them.
func ParkedAgentName(workspaceID string) string {
	return parkedAgentPrefix + workspaceID
}

// IsParkedAgentName reports whether name is a parked alias.
func IsParkedAgentName(name string) bool {
	return strings.HasPrefix(name, parkedAgentPrefix)
}

// ParkedManagerExempt reports whether a workspace row's reference to name is
// its own parked manager: the row is trashed and its parked-manager record
// names name. Only that one reference stops protecting the name.
func ParkedManagerExempt(status, parkedName, name string) bool {
	parkedName = strings.TrimSpace(parkedName)
	return status == string(WorkspaceStatusTrashed) && parkedName != "" && strings.EqualFold(parkedName, strings.TrimSpace(name))
}

// ParkedManagerName reads a workspace's parked-manager record, or "".
func ParkedManagerName(sharedData map[string]any) string {
	raw, ok := sharedData[ParkedManagerSharedDataKey].(map[string]any)
	if !ok {
		return ""
	}
	name, _ := raw["name"].(string)
	return strings.TrimSpace(name)
}

// AgentSessionRekeyer moves conversations from one agent name to another
// without touching when they were last updated, so parking and returning a
// manager never re-sorts its history.
type AgentSessionRekeyer interface {
	RekeyAgentSessions(ctx context.Context, from, to string) (int, error)
}

// RekeyAgentSessions moves every session (and its review issues) under from
// to to, in one transaction. It is idempotent: a retry affects zero rows.
func (s *SQLiteStore) RekeyAgentSessions(ctx context.Context, from, to string) (int, error) {
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if from == "" || to == "" {
		return 0, errors.New("both session agent names are required")
	}
	if from == to {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, "UPDATE sessions SET agent_name = ? WHERE agent_name = ?", to, from)
	if err != nil {
		return 0, fmt.Errorf("failed to move sessions to another agent name: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE review_issues SET agent_name = ? WHERE agent_name = ?", to, from); err != nil {
		return 0, fmt.Errorf("failed to move review issues to another agent name: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return int(count), nil
}

// RekeyAgentSessions moves sessions in SQLite and clears the bounded cache so
// a cached copy cannot bring the old name back.
func (h *hybridStore) RekeyAgentSessions(ctx context.Context, from, to string) (int, error) {
	count, err := h.sqlite.RekeyAgentSessions(ctx, from, to)
	if err != nil {
		return 0, err
	}
	h.cache.Clear()
	return count, nil
}

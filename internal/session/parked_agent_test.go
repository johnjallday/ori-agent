package session

import (
	"context"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
)

func openParkedAgentStore(t *testing.T) (*SQLiteStore, func(string, ...any)) {
	t.Helper()
	db := testdb.Open(t)
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	return NewSQLiteStore(db), exec
}

// A trashed workspace's own parked manager stops protecting its name, so a new
// agent with that name can be cleaned up. Every other name the trashed row
// lists, and the same name in a row that is not trashed, still counts.
func TestReferenceCheckSkipsOnlyATrashedRowsParkedManager(t *testing.T) {
	s, exec := openParkedAgentStore(t)
	ctx := context.Background()
	if err := s.CreateWorkspace(ctx, &Workspace{ID: "old", Name: "Portfolio", FolderSlug: "portfolio", Status: WorkspaceStatusTrashed}); err != nil {
		t.Fatal(err)
	}
	exec(`UPDATE workspaces SET agent_instances=?, shared_data=? WHERE id='old'`,
		`[{"name":"Portfolio Manager"},{"name":"Shared Writer"}]`,
		`{"entry_agent_name":"Portfolio Manager","`+ParkedManagerSharedDataKey+`":{"name":"Portfolio Manager"}}`)

	if found, err := s.HasWorkspaceAgentReference(ctx, "portfolio manager", "new"); err != nil || found {
		t.Fatalf("a trashed row's parked manager still protects the name: found=%v err=%v", found, err)
	}
	if found, err := s.HasWorkspaceAgentReference(ctx, "Shared Writer", "new"); err != nil || !found {
		t.Fatalf("a restorable workspace no longer protects a shared agent it lists: found=%v err=%v", found, err)
	}

	// The same record on a live row (a restore that has not cleared it yet)
	// does not exempt anything.
	exec(`UPDATE workspaces SET status='active' WHERE id='old'`)
	if found, err := s.HasWorkspaceAgentReference(ctx, "Portfolio Manager", "new"); err != nil || !found {
		t.Fatalf("a live row's manager stopped protecting its name: found=%v err=%v", found, err)
	}
}

// Parking moves a manager's conversations to an alias no agent can hold, so
// deleting a later agent with the manager's old name cannot reach them, and
// their place in the history does not move.
func TestRekeyAgentSessionsKeepsHistoryOutOfReach(t *testing.T) {
	s, exec := openParkedAgentStore(t)
	ctx := context.Background()
	for _, id := range []string{"chat-1", "chat-2"} {
		if err := s.CreateSession(ctx, &Session{ID: id, Title: id, AgentName: "Portfolio Manager"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.CreateSession(ctx, &Session{ID: "other", Title: "other", AgentName: "Scout"}); err != nil {
		t.Fatal(err)
	}
	past := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	exec(`UPDATE sessions SET updated_at=? WHERE id='chat-1'`, past)
	exec(`INSERT INTO review_issues (id, session_id, agent_name, issue_type) VALUES ('issue-1', 'chat-1', 'Portfolio Manager', 'loop')`)

	alias := ParkedAgentName("ws-old")
	if count, err := s.RekeyAgentSessions(ctx, "Portfolio Manager", alias); err != nil || count != 2 {
		t.Fatalf("rekey = %d, %v", count, err)
	}
	if deleted, err := s.DeleteSessionsByAgent(ctx, "Portfolio Manager"); err != nil || deleted != 0 {
		t.Fatalf("deleting a new namesake reached the parked conversations: %d %v", deleted, err)
	}
	got, err := s.GetSession(ctx, "chat-1")
	if err != nil || got.AgentName != alias || !got.UpdatedAt.Equal(past) {
		t.Fatalf("parked conversation = %+v, %v", got, err)
	}
	var issueAgent string
	if err := s.db.QueryRow(`SELECT agent_name FROM review_issues WHERE id='issue-1'`).Scan(&issueAgent); err != nil || issueAgent != alias {
		t.Fatalf("review issue agent = %q, %v", issueAgent, err)
	}

	if count, err := s.RekeyAgentSessions(ctx, alias, "Portfolio Manager 2"); err != nil || count != 2 {
		t.Fatalf("return rekey = %d, %v", count, err)
	}
	if count, err := s.RekeyAgentSessions(ctx, alias, "Portfolio Manager 2"); err != nil || count != 0 {
		t.Fatalf("a repeated rekey is not a no-op: %d, %v", count, err)
	}
	if other, _ := s.GetSession(ctx, "other"); other.AgentName != "Scout" {
		t.Fatalf("an unrelated conversation moved: %+v", other)
	}
}

func TestParkedAgentNameCannotBeAnAgentName(t *testing.T) {
	alias := ParkedAgentName("ws-1")
	if !IsParkedAgentName(alias) || IsParkedAgentName("Portfolio Manager") {
		t.Fatalf("alias %q is not told apart from an agent name", alias)
	}
}

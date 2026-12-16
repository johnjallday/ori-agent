package workspaceapp

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestWorkspaceAppScheduledAccessAndRetry(t *testing.T) {
	h, c := fixture(t)
	ctx := context.Background()
	db, e := database.Open(ctx, &database.Config{InMemory: true})
	if e != nil {
		t.Fatal(e)
	}
	defer func() { _ = db.Close() }()
	h.FollowUps = followup.NewService(followup.NewSQLiteStore(db))
	h.HQ = func(context.Context, string) string { return "hq" }
	ws, e := h.Workspaces.Get(c.Workspace)
	if e != nil {
		t.Fatal(e)
	}
	now := time.Date(2031, 1, 1, 11, 0, 0, 0, time.UTC)
	s := statementState(t)
	connect(t, &s, 0)
	connect(t, &s, 1)
	refresh(t, &s, 0)
	s.Sources[issuers[0].Account].Mode = "automatic" // legacy grant
	if e = s.schedule(command{Action: "schedule", Mode: "automatic", Zone: "UTC", At: "09:00"}, now); e != nil {
		t.Fatal(e)
	}
	if _, e = h.store(ctx, "local", c, &s, false); e != nil {
		t.Fatal(e)
	}
	tick := func() { h.Poll([]*workspace.Workspace{ws}, now.Add(24*time.Hour)) }
	tick()
	tick()
	c.Action = "open"
	out := call(t, h, c, 200)
	if len(out.Runs) != 1 || len(out.Records) != 1 || out.Sources[issuers[0].Account].Preview != nil || out.Sources[issuers[0].Account].Mode != "off" || out.Sources[issuers[1].Account].Preview != nil || !strings.Contains(fmt.Sprint(out.Runs), "skipped") {
		t.Fatal("manual grant or retry", out.Runs)
	}
	items, e := h.FollowUps.List(ctx, followup.Filter{UserID: "local", WorkspaceID: "hq"})
	if e != nil || len(items) != 2 || len(out.Pending) != 0 {
		t.Fatal(e, len(items), out.Pending)
	}
	for _, item := range items {
		if strings.Contains(fmt.Sprint(item), "Pine") {
			t.Fatal("private activity")
		}
	}
	c.Action = "revoke"
	c.Revision = out.Revision
	c.Issuer = issuers[0]
	out = call(t, h, c, 200)
	if len(out.Records) != 1 || out.Sources[c.Issuer.Account] != nil {
		t.Fatal("revoke")
	}
	if e = h.Vault.Lock(ctx, c.Vault); e != nil {
		t.Fatal(e)
	}
	now = now.AddDate(0, 0, 2)
	tick()
	c.Action = "run"
	c.Revision = out.Revision
	call(t, h, c, 423)
}
func TestWorkspaceAppAskPauseCancel(t *testing.T) {
	h, c := fixture(t)
	s := statementState(t)
	now := time.Now()
	c.Action = "schedule"
	c.Zone = "UTC"
	c.At = "08:00"
	c.Mode = "ask"
	if s.schedule(c, now) != nil {
		t.Fatal("schedule")
	}
	ctx := context.Background()
	next := s.Routine.Next
	if e := h.run(ctx, "local", c, &s, next, true); e != nil || !s.Routine.Waiting {
		t.Fatal("ask", e)
	}
	for _, a := range []string{"cancel", "pause", "cancel", "resume"} {
		wantPaused := a == "pause" || (a == "cancel" && s.Routine.Paused)
		c.Action = a
		if s.schedule(c, next) != nil || s.Routine.Waiting || s.Routine.Paused != wantPaused {
			t.Fatal(a)
		}
	}
}

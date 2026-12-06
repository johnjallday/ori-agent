package maccalendar

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// connect serves svc over an in-memory transport and returns a client session.
func connect(t *testing.T, store Store) *mcp.ClientSession {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	server := NewMCPServer(NewService(store, newYork), "test")
	serverSession, err := server.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serverSession.Close() })
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "test"}, nil)
	session, err := client.Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func TestMCPServer_OffersOnlyReadOnlyToolsAndNoWayToAskForAccess(t *testing.T) {
	session := connect(t, newFakeStore(AccessNotAsked))
	tools, err := session.ListTools(context.Background(), &mcp.ListToolsParams{})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tool := range tools.Tools {
		names = append(names, tool.Name)
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("tool %s is not marked read-only", tool.Name)
		}
		lower := strings.ToLower(tool.Name + " " + tool.Description)
		for _, word := range []string{"request", "permission", "authori", "create", "update", "delete"} {
			if strings.Contains(lower, word) {
				t.Errorf("tool %s mentions %q: the MCP surface must not ask for access or write", tool.Name, word)
			}
		}
	}
	if strings.Join(names, ",") != "get_event,list_calendars,list_events" {
		t.Fatalf("tools = %v, want exactly the three read tools", names)
	}
}

func TestMCPServer_ReadsWithoutAccessAreToolErrorsAndNeverAsk(t *testing.T) {
	store := newFakeStore(AccessNotAsked)
	session := connect(t, store)
	calls := []*mcp.CallToolParams{
		{Name: ToolListCalendars, Arguments: map[string]any{}},
		{Name: ToolListEvents, Arguments: map[string]any{"start": "2026-12-05T00:00:00Z", "end": "2026-12-06T00:00:00Z"}},
		{Name: ToolGetEvent, Arguments: map[string]any{"id": "x"}},
	}
	for _, params := range calls {
		res, err := session.CallTool(context.Background(), params)
		if err != nil {
			t.Fatalf("%s: %v", params.Name, err)
		}
		if !res.IsError {
			t.Fatalf("%s: a read without access returned a result, want a tool error", params.Name)
		}
		text := res.Content[0].(*mcp.TextContent).Text
		if !strings.Contains(text, "calendar access is not allowed (not_asked)") {
			t.Fatalf("%s: error text = %q", params.Name, text)
		}
	}
	if store.requests != 0 {
		t.Fatalf("an MCP call asked for access %d times", store.requests)
	}
}

func TestMCPServer_ListsCalendarsAndEventsAsStructuredContent(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{{ID: "work", Title: "Meetings", AccountName: "Work", Color: "#112233"}}
	store.events = []RawEvent{{
		Identifier: "E1", CalendarID: "work", Title: "Standup",
		Start: time.Date(2026, 12, 5, 9, 0, 0, 0, newYork), End: time.Date(2026, 12, 5, 9, 15, 0, 0, newYork),
		OccurrenceDate: time.Date(2026, 12, 5, 9, 0, 0, 0, newYork), Recurring: true,
	}}
	session := connect(t, store)
	ctx := context.Background()

	res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: ToolListCalendars, Arguments: map[string]any{}})
	if err != nil || res.IsError {
		t.Fatalf("list_calendars: %v %+v", err, res)
	}
	var cals ListCalendarsOutput
	decodeStructured(t, res, &cals)
	if len(cals.Calendars) != 1 || cals.Calendars[0].AccountName != "Work" || cals.Calendars[0].Color != "#112233" {
		t.Fatalf("calendars: %+v", cals)
	}

	res, err = session.CallTool(ctx, &mcp.CallToolParams{Name: ToolListEvents, Arguments: map[string]any{
		"calendar_id": "work", "start": "2026-12-05T00:00:00-05:00", "end": "2026-12-06T00:00:00-05:00",
	}})
	if err != nil || res.IsError {
		t.Fatalf("list_events: %v %+v", err, res)
	}
	var events ListEventsOutput
	decodeStructured(t, res, &events)
	if len(events.Events) != 1 || events.Events[0].ID != "E1#20261205T140000Z" {
		t.Fatalf("events: %+v", events)
	}

	res, err = session.CallTool(ctx, &mcp.CallToolParams{Name: ToolGetEvent, Arguments: map[string]any{"id": events.Events[0].ID}})
	if err != nil || res.IsError {
		t.Fatalf("get_event: %v %+v", err, res)
	}
	var evt EventInfo
	decodeStructured(t, res, &evt)
	if evt.Title != "Standup" || evt.StartTime != "2026-12-05T09:00:00-05:00" {
		t.Fatalf("event: %+v", evt)
	}
}

func TestMCPServer_ListEventsRequiresTheWindow(t *testing.T) {
	session := connect(t, newFakeStore(AccessAllowed))
	res, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: ToolListEvents, Arguments: map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	if !res.IsError {
		t.Fatal("list_events with no window must be a tool error")
	}
}

func decodeStructured(t *testing.T, res *mcp.CallToolResult, into any) {
	t.Helper()
	raw, err := json.Marshal(res.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatalf("structured content %s: %v", raw, err)
	}
}

func TestRun_Subcommands(t *testing.T) {
	ctx := context.Background()

	var out, errOut bytes.Buffer
	store := newFakeStore(AccessDenied)
	if code := Run(ctx, []string{CommandStatus}, store, RunOptions{}, &out, &errOut); code != 0 {
		t.Fatalf("status exit %d: %s", code, errOut.String())
	}
	if strings.TrimSpace(out.String()) != `{"access":"denied"}` {
		t.Fatalf("status printed %q", out.String())
	}
	if store.requests != 0 {
		t.Fatal("status asked for access")
	}

	out.Reset()
	store = newFakeStore(AccessNotAsked)
	if code := Run(ctx, []string{CommandRequestAccess, "-timeout", "1s"}, store, RunOptions{}, &out, &errOut); code != 0 {
		t.Fatalf("request-access exit %d: %s", code, errOut.String())
	}
	if strings.TrimSpace(out.String()) != `{"access":"allowed"}` || store.requests != 1 {
		t.Fatalf("request-access printed %q after %d requests", out.String(), store.requests)
	}

	out.Reset()
	if code := Run(ctx, []string{CommandStatus}, UnsupportedStore{Reason: ReasonSandboxed}, RunOptions{}, &out, &errOut); code != 0 {
		t.Fatalf("unsupported status exit %d", code)
	}
	if strings.TrimSpace(out.String()) != `{"access":"unsupported","reason":"sandboxed"}` {
		t.Fatalf("unsupported status printed %q", out.String())
	}

	for _, args := range [][]string{nil, {"delete-everything"}, {CommandRequestAccess, "-timeout", "soon"}} {
		errOut.Reset()
		if code := Run(ctx, args, newFakeStore(AccessAllowed), RunOptions{}, &out, &errOut); code != 2 {
			t.Errorf("%v: exit %d, want 2", args, code)
		}
	}
}

func TestRun_MCPServesTheTools(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	done := make(chan int, 1)
	go func() {
		done <- Run(ctx, []string{CommandMCP}, newFakeStore(AccessAllowed), RunOptions{Transport: serverTransport}, &bytes.Buffer{}, &bytes.Buffer{})
	}()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "test"}, nil)
	session, err := client.Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: ToolListCalendars, Arguments: map[string]any{}})
	if err != nil || res.IsError {
		t.Fatalf("list_calendars through Run: %v %+v", err, res)
	}
	_ = session.Close()
	cancel()
	if code := <-done; code != 0 {
		t.Fatalf("mcp exit %d", code)
	}
}

package orchestrationhttp

import (
	"bufio"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// workspace-first-run-polish 4.0: a workspace page left open past the
// server's write limit kept logging a stream error (the 6-minute WriteTimeout
// cut the workflow stream). The stream now lifts the deadline for itself, as
// the Map activity stream does; every other request keeps the limit.
func TestWorkflowStream_OutlivesTheServerWriteLimit(t *testing.T) {
	const limit = 300 * time.Millisecond
	store := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Stream"})
	ws.ID = "ws-stream"
	if err := store.Save(ws); err != nil {
		t.Fatalf("save: %v", err)
	}
	bus := workspace.NewEventBus(10, 10)
	stream := NewStreamingHandler(store, nil, bus)

	mux := http.NewServeMux()
	mux.HandleFunc("/stream", stream.WorkflowStatusStreamHandler)
	mux.HandleFunc("/slow", func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(2 * limit)
		_, _ = io.WriteString(w, "late")
	})
	server := httptest.NewUnstartedServer(mux)
	server.Config.WriteTimeout = limit
	server.Start()
	defer server.Close()

	response, err := http.Get(server.URL + "/stream?workspace_id=" + ws.ID)
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	lines := make(chan string, 64)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(response.Body)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
	}()
	waitFor := func(prefix string, within time.Duration) {
		t.Helper()
		deadline := time.After(within)
		for {
			select {
			case line, open := <-lines:
				if !open {
					t.Fatalf("the stream closed before %q", prefix)
				}
				if strings.HasPrefix(line, prefix) {
					return
				}
			case <-deadline:
				t.Fatalf("no %q within %s", prefix, within)
			}
		}
	}
	waitFor("event: status", 2*time.Second)

	// Well past the write limit, an event still arrives on the same stream.
	time.Sleep(3 * limit)
	bus.Publish(workspace.Event{Type: workspace.EventTaskCreated, WorkspaceID: ws.ID, Timestamp: time.Now()})
	waitFor("event: task.created", 2*time.Second)

	// Any other request still has the limit: its late write never arrives.
	slow, err := http.Get(server.URL + "/slow")
	if err == nil {
		body, readErr := io.ReadAll(slow.Body)
		_ = slow.Body.Close()
		if readErr == nil && string(body) == "late" {
			t.Fatalf("an ordinary request outlived the write limit")
		}
	}
}

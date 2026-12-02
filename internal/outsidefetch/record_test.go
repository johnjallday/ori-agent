package outsidefetch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type memoryRecorder struct{ entries []RecordEntry }

func (m *memoryRecorder) Record(entry RecordEntry) { m.entries = append(m.entries, entry) }

// PRD 37: every outside request is recorded at Ori's one outbound point, sent
// or refused, with its host, its path without the query, its result, size and
// whether a key went with it. A reused answer asked nothing of the service and
// is not listed. Nothing recorded holds a key, a query or a body.
func TestEveryOutsideRequestIsRecordedWithoutKeyQueryOrBody(t *testing.T) {
	fetcher := keyedFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/away" {
			http.Redirect(w, r, "https://undeclared.example.net/", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"secret_body_text":true}`))
	}))
	recorder := &memoryRecorder{}
	fetcher.SetRecorder(recorder)
	keys := &fakeKeys{secret: Secret{Value: fixtureSecret, Version: "v1"}}
	fetcher.SetKeySource(keys)
	ask := func(url, keyID string, reuse int) {
		request := keyedRequest(url, keyID)
		request.ReuseSeconds = reuse
		_, _ = fetcher.Fetch(context.Background(), request)
	}
	ask("https://example.com/v1/items?token=abc&id=7#frag", "example", 300)
	ask("https://example.com/v1/items?token=abc&id=7", "example", 300) // reused: not listed
	ask("https://other.example.org/plain", "", 0)
	ask("https://evil.example.net/steal?data=1", "", 0)
	ask("https://user:pass@example.com/creds", "", 0)
	ask("https://example.com/away", "example", 0)
	keys.set(Secret{}, ErrVaultLocked)
	ask("https://example.com/v1/items", "example", 0)
	ask("https://example.com/v1/items", "nope", 0)

	want := []RecordEntry{
		{Host: "example.com", Path: "/v1/items", Status: 200, Size: len(`{"secret_body_text":true}`), KeyAttached: true},
		{Host: "other.example.org", Path: "/plain", Status: 200, Size: len(`{"secret_body_text":true}`)},
		{Host: "evil.example.net", Path: "/steal", Code: CodeHostNotDeclared},
		{Host: "example.com", Path: "/creds", Code: CodeHostNotDeclared},
		{Host: "example.com", Path: "/away", Code: CodeRedirectNotAllowed, KeyAttached: true},
		{Host: "example.com", Path: "/v1/items", Code: CodeVaultLocked},
		{Host: "example.com", Path: "/v1/items", Code: CodeKeyNotDeclared},
	}
	if len(recorder.entries) != len(want) {
		t.Fatalf("recorded %d entries: %+v", len(recorder.entries), recorder.entries)
	}
	for index, entry := range recorder.entries {
		if entry.PluginID != "demo" || entry.WorkspaceID != "ws-1" || entry.At.IsZero() {
			t.Fatalf("entry %d identity = %+v", index, entry)
		}
		entry.PluginID, entry.WorkspaceID, entry.At = "", "", time.Time{}
		if entry != want[index] {
			t.Fatalf("entry %d = %+v\nwant     %+v", index, entry, want[index])
		}
	}
	encoded, _ := json.Marshal(recorder.entries)
	for _, forbidden := range []string{fixtureSecret, "token", "abc", "data=1", "secret_body_text", "pass", "frag", "Authorization"} {
		if strings.Contains(string(encoded), forbidden) {
			t.Fatalf("the record holds %q: %s", forbidden, encoded)
		}
	}
}

func TestRequestLogKeepsTheNewest200PerPluginAndDeletesOnUninstall(t *testing.T) {
	dir := t.TempDir()
	log := NewRequestLog(dir)
	base := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	for index := 0; index < recordCompactAt+50; index++ {
		log.Record(RecordEntry{At: base.Add(time.Duration(index) * time.Second), PluginID: "dashboard-demo", WorkspaceID: "ws-1", Host: "reqres.in", Path: fmt.Sprintf("/api/%d", index), Status: 200})
	}
	log.Record(RecordEntry{At: base, PluginID: "other-plugin", Host: "date.nager.at", Path: "/", Status: 200})

	entries, err := log.List("dashboard-demo")
	if err != nil || len(entries) != MaxRecorded {
		t.Fatalf("listed %d, %v", len(entries), err)
	}
	if entries[0].Path != fmt.Sprintf("/api/%d", recordCompactAt+49) || entries[MaxRecorded-1].Path != fmt.Sprintf("/api/%d", recordCompactAt+50-MaxRecorded) {
		t.Fatalf("not the newest first: %s … %s", entries[0].Path, entries[MaxRecorded-1].Path)
	}
	// The file itself stays bounded.
	stored, err := readRecord(log.path("dashboard-demo"))
	if err != nil || len(stored) >= recordCompactAt {
		t.Fatalf("file holds %d entries, %v", len(stored), err)
	}
	// A fresh log over the same directory continues where it was.
	again := NewRequestLog(dir)
	if listed, _ := again.List("dashboard-demo"); len(listed) != MaxRecorded || listed[0].Path != entries[0].Path {
		t.Fatalf("reopened = %d entries", len(listed))
	}
	if err := log.DeletePlugin("dashboard-demo"); err != nil {
		t.Fatal(err)
	}
	if listed, _ := log.List("dashboard-demo"); len(listed) != 0 {
		t.Fatalf("after uninstall = %d entries", len(listed))
	}
	if listed, _ := log.List("other-plugin"); len(listed) != 1 {
		t.Fatal("another plugin's record was deleted")
	}
	// No plugin name reaches outside the directory.
	log.Record(RecordEntry{PluginID: "../../escape", Host: "x.example.com", Status: 200})
	files, _ := os.ReadDir(dir)
	for _, file := range files {
		if strings.Contains(file.Name(), "escape") || filepath.Ext(file.Name()) != ".jsonl" {
			t.Fatalf("unexpected file %q", file.Name())
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "..", "..", "escape")); err == nil {
		t.Fatal("a plugin name escaped the record directory")
	}
}

func TestRecordTargetKeepsHostAndPathOnly(t *testing.T) {
	for raw, want := range map[string][2]string{
		"https://API.Example.com/v1/x?q=1#f":     {"api.example.com", "/v1/x"},
		"https://example.com":                    {"example.com", "/"},
		"https://u:p@example.com/a%20b?secret=1": {"example.com", "/a%20b"},
		"not a url at all %zz":                   {"", ""},
		"":                                       {"", ""},
	} {
		host, path := recordTarget(raw, nil)
		if host != want[0] || path != want[1] {
			t.Fatalf("%q = %q %q, want %q", raw, host, path, want)
		}
	}
	long := "https://example.com/" + strings.Repeat("a", 1000)
	if _, path := recordTarget(long, nil); len(path) > maxRecordPath+len("…") {
		t.Fatalf("path not bounded: %d bytes", len(path))
	}
}

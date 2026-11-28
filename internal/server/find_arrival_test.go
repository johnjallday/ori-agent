package server

import (
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/web"
)

func TestFindArrivalBindsTermToExactFilesDestination(t *testing.T) {
	for _, tc := range []struct {
		path, workspace, posted, origin, term string
		want                                  int
	}{
		{"/?view=tree", "", "", "http://example.com", "a & b", 200},
		{"/workspaces/records?mode=files", "records-id", "records-id", "http://example.com", "a & b", 200},
		{"/workspaces/records?mode=files", "new-id", "records-id", "http://example.com", "a & b", 400},
		{"/?view=tree", "", "records-id", "http://example.com", "x", 400},
		{"/?view=map", "", "", "http://example.com", "x", 400},
		{"/?view=tree", "", "", "http://elsewhere.test", "x", 403},
		{"/?view=tree", "", "", "http://example.com", strings.Repeat("x", 129), 400},
	} {
		values := url.Values{"term": {tc.term}, "workspace": {tc.posted}, "row": {"id"}}
		r := httptest.NewRequest("POST", tc.path, strings.NewReader(values.Encode()))
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		data := web.GetDefaultData()
		ok := findArrival(w, r, &data, tc.workspace)
		if ok != (tc.want == 200) || w.Code != tc.want {
			t.Fatalf("%s %s: %v, HTTP %d", tc.path, tc.posted, ok, w.Code)
		}
		if ok && (data.Extra["FindArrivalTerm"] != tc.term || w.Header().Get("Cache-Control") != "no-store") {
			t.Fatal("lost private arrival")
		}
	}
}

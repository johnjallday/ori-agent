package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

func everydayFixture(t *testing.T) (*Handler, map[string]string) {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	home := canonicalAnchorTestDir(t)
	roots := make(map[string]string)
	for _, key := range everydayKeys {
		roots[key] = filepath.Join(home, "redirected-"+key)
		if err := os.Mkdir(roots[key], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{
		KnownFolderRoot: func(key string) (string, error) { return roots[key], nil },
		ActiveHQ: func(_ context.Context, owner string) string {
			if owner == userprofile.LocalUserID {
				return "hq"
			}
			return ""
		},
	}))
	return h, roots
}

func everydayPost(h *Handler, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.HandleEverydayFolders(w, httptest.NewRequest("POST", "/", strings.NewReader(body)), userprofile.LocalUserID)
	return w
}

func everydayReview(t *testing.T, h *Handler) []everydayFolder {
	t.Helper()
	w := everydayPost(h, `{"hq":"hq","action":"review"}`)
	var result struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
		t.Fatalf("review: %d %s", w.Code, w.Body)
	}
	return result.Folders
}

func TestEverydayReviewMetadataOnly(t *testing.T) {
	h, roots := everydayFixture(t)
	rows := everydayReview(t, h)
	for i, row := range rows {
		if row.Key != everydayKeys[i] || row.Path != roots[row.Key] || row.Review == "" || row.WorkspaceID != "" {
			t.Fatalf("unexpected offer: %+v", row)
		}
	}
	if err := os.WriteFile(filepath.Join(roots["documents"], "workspace.json"), []byte(`{"name":"Private"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	roots["desktop"] = roots["downloads"]
	for _, row := range everydayReview(t, h) {
		if row.Problem == "" || row.Review != "" || strings.Contains(row.Problem, "Private") {
			t.Fatalf("unsafe offer: %+v", row)
		}
	}
	delete(roots, "desktop")
	if rows := everydayReview(t, h); rows[1].Review == "" || rows[2].Review != "" {
		t.Fatalf("unavailable peer: %+v", rows)
	}
	for _, bad := range []string{`{"hq":"other","action":"review"}`, `{"hq":"hq","action":"review","path":"/"}`, `{"hq":"hq","action":"review"}{}`} {
		if everydayPost(h, bad).Code < 400 {
			t.Fatalf("accepted %s", bad)
		}
	}
	if ids, err := h.workspaceStore.List(); err != nil || len(ids) != 0 {
		t.Fatalf("review created workspaces: %v / %v", ids, err)
	}
}

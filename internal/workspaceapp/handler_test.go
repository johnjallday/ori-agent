package workspaceapp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func fixture(t *testing.T) (*Handler, command) {
	t.Helper()
	ctx := context.Background()
	db, e := database.Open(ctx, &database.Config{InMemory: true})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = db.Close() })
	v := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	item := vault.Vault{Name: "Private"}
	if e = v.CreateVault(ctx, &item, "fixture-only-password"); e != nil {
		t.Fatal(e)
	}
	ws := workspace.NewInMemoryStore()
	for _, id := range []string{"one", "two", "other"} {
		owner := "local"
		if id == "other" {
			owner = "other"
		}
		if e = ws.Save(&workspace.Workspace{ID: id, Name: id, OwnerUserID: owner, Status: workspace.StatusActive}); e != nil {
			t.Fatal(e)
		}
	}
	return New(userprofile.LocalUserProvider{}, ws, v, nil), command{Workspace: "one", Vault: item.ID}
}
func call(t *testing.T, h *Handler, c command, status int) response {
	t.Helper()
	b, e := json.Marshal(c)
	if e != nil {
		t.Fatal(e)
	}
	r := httptest.NewRequest("POST", "http://localhost:8931/api/workspace-app", bytes.NewReader(b))
	r.RemoteAddr = "127.0.0.1:3251"
	r.Header.Set("Origin", "http://localhost:8931")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s: %d %s", c.Action, w.Code, w.Body.String())
	}
	var out response
	if status == 200 {
		if e = json.Unmarshal(w.Body.Bytes(), &out); e != nil {
			t.Fatal(e)
		}
	}
	return out
}
func TestWorkspaceAppReviewAndRecords(t *testing.T) {
	h, c := fixture(t)
	c.Action = "propose"
	c.Goal = "Track borrowed books with due dates"
	p := call(t, h, c, 200)
	if len(p.Proposal.Fields) != 3 || p.Active != nil {
		t.Fatal(p)
	}
	c.Action = "apply"
	c.Proposal, c.Review = p.Proposal, p.Review
	c.Workspace = "two"
	call(t, h, c, 409)
	c.Workspace = "other"
	call(t, h, c, 403)
	c.Workspace = "one"
	c.Proposal.Collection = "Other"
	call(t, h, c, 409)
	c.Proposal.Collection = "Borrowed books"
	call(t, h, c, 200)
	call(t, h, c, 409)
	c = command{Action: "save", Vault: c.Vault, Workspace: "one", Revision: 1, Values: map[string]string{"Name": "marker", "Due date": "2030-02-30", "Returned": "false"}}
	call(t, h, c, 422)
	c.Values["Due date"] = "2030-02-28"
	out := call(t, h, c, 200)
	if len(out.Records) != 1 {
		t.Fatal(out)
	}
	call(t, h, c, 409)
	c.Action = "open"
	c.Workspace = "two"
	if len(call(t, h, c, 200).Records) != 0 {
		t.Fatal("cross-workspace read")
	}
	c.Workspace = "one"
	if e := h.Vault.Lock(context.Background(), c.Vault); e != nil {
		t.Fatal(e)
	}
	call(t, h, c, 423)
}
func TestWorkspaceAppPrivacy(t *testing.T) {
	h, c := fixture(t)
	count := 0
	h.Destination = func() string { return "test" }
	h.Design = func(_ context.Context, d, g string) (Design, error) {
		count++
		if d != "test" || g != "track plants" {
			t.Fatal("unexpected disclosure")
		}
		return localDesign(g, nil)
	}
	c.Action = "propose"
	c.Goal = "track plants"
	c.Values = map[string]string{"private": "marker"}
	call(t, h, c, 200)
	c.Destination = "other"
	call(t, h, c, 422)
	c.Destination = "test"
	call(t, h, c, 200)
	if count != 1 {
		t.Fatal(count)
	}
	r := httptest.NewRequest("POST", "http://localhost:8931/api/workspace-app", nil)
	r.Header.Set("Origin", "null")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

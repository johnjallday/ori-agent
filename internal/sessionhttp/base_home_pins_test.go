package sessionhttp

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
)

func pinFixture(t *testing.T) (*Handler, string, []string) {
	t.Helper()
	h, base := newInterestBase(t)
	var ids []string
	for i := range 6 {
		createAgents := false
		id, err := h.createFromTemplate(t.Context(), createWorkspaceRequest{Name: fmt.Sprintf("Project %d", i), ParentID: base.ID, Blank: true, CreateTemplateAgents: &createAgents})
		if err != nil {
			t.Fatal(err)
		}
		// Only the tie-break test should depend on generated IDs.
		if _, err := h.store.DB().ExecContext(t.Context(), "UPDATE workspaces SET created_at=? WHERE id=?", fmt.Sprintf("2026-01-0%dT00:00:00Z", i+1), id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return h, base.ID, ids
}

func tryPin(h *Handler, base, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ReplaceBaseHomePin(w, assistantProgramRequest(http.MethodPost, "/home-pins", base, body))
	return w
}

func replacePin(version, from, to string) string {
	return fmt.Sprintf(`{"version":%q,"replace_id":%q,"workspace_id":%q}`, version, from, to)
}

func TestBaseHomePinsKeepRemainingSlotAndRejectStaleMembership(t *testing.T) {
	h, base, ids := pinFixture(t)
	ctx := t.Context()
	// Give all children the same instant to prove the tie break is not
	// the tree's order, the name or update time.
	if _, err := h.store.DB().ExecContext(ctx, `UPDATE workspaces SET created_at=CURRENT_TIMESTAMP WHERE parent_id=?`, base); err != nil {
		t.Fatal(err)
	}
	slices.Sort(ids)
	check := func(a, b string) string {
		t.Helper()
		pins := navigationRow(t, h, base).HomePins
		if pins == nil || pins.IDs != [2]string{a, b} || pins.Version == "" {
			t.Fatalf("unexpected Home pair: %+v want %s %s", pins, a, b)
		}
		return pins.Version
	}
	v := check(ids[0], ids[1])
	if w := tryPin(h, base, replacePin(v, ids[1], ids[5])); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	v = check(ids[0], ids[5])
	patchWorkspaceParent(t, h, ids[5], "", 200)
	if w := tryPin(h, base, replacePin(v, ids[0], ids[4])); w.Code != 409 {
		t.Fatalf("stale membership: %d", w.Code)
	}
	v = check(ids[0], ids[1])
	if w := tryPin(h, base, replacePin(v, ids[0], ids[4])); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	check(ids[4], ids[1])
	patchWorkspaceParent(t, h, ids[4], "", 200)
	check(ids[0], ids[1])
	patchWorkspaceParent(t, h, ids[3], "", 200)
	if navigationRow(t, h, base).HomePins != nil {
		t.Fatal("a three-member Base should show every project")
	}
}

func TestBaseHomePinsRejectForeignOrdinaryAndFailedSaves(t *testing.T) {
	h, base, ids := pinFixture(t)
	pins := navigationRow(t, h, base).HomePins
	if pins == nil {
		t.Fatal("no default pins")
	}
	original := *pins
	body := replacePin(pins.Version, pins.IDs[0], ids[4])
	group := createTestGroup(t, h, "Ordinary")
	for _, c := range []struct {
		base, body string
		want       int
	}{
		{base, `{"owner_id":"owner"}`, 400}, {base, `{"version":"a","version":"b"}`, 400},
		{group, body, 404}, {base, replacePin(pins.Version, pins.IDs[0], group), 409},
		{base, replacePin(pins.Version, pins.IDs[0], pins.IDs[1]), 409},
		{base, replacePin(pins.Version, ids[3], ids[4]), 409},
		{base, replacePin(pins.Version, pins.IDs[0], "missing"), 409},
	} {
		if w := tryPin(h, c.base, c.body); w.Code != c.want {
			t.Fatalf("%d want %d: %s", w.Code, c.want, w.Body)
		}
	}
	if _, err := h.store.DB().ExecContext(t.Context(), `CREATE TRIGGER fail_pin BEFORE UPDATE ON base_home_pins BEGIN SELECT RAISE(ABORT,'read-only'); END`); err != nil {
		t.Fatal(err)
	}
	if w := tryPin(h, base, body); w.Code != 500 {
		t.Fatalf("failed save: %d %s", w.Code, w.Body)
	}
	if got := navigationRow(t, h, base).HomePins; got == nil || *got != original {
		t.Fatalf("changed pair: %+v", got)
	}
	var count int
	if err := h.store.DB().QueryRowContext(t.Context(), `SELECT count(*) FROM base_home_pins`).Scan(&count); err != nil || count != 0 {
		t.Fatal("failed writes left a preference")
	}
	h.currentUserID = func(context.Context) (string, error) { return "someone-else", nil }
	if navigationRow(t, h, base).HomePins != nil || tryPin(h, base, body).Code != 404 {
		t.Fatal("foreign owner read or changed pins")
	}
}

func TestBaseHomePinsFirstWritersCannotClobberEachOther(t *testing.T) {
	h, base, ids := pinFixture(t)
	pins := navigationRow(t, h, base).HomePins
	if pins == nil {
		t.Fatal("no default pins")
	}
	results := make(chan int, 2)
	for i := range 2 {
		go func() { results <- tryPin(h, base, replacePin(pins.Version, pins.IDs[i], ids[4+i])).Code }()
	}
	codes := []int{<-results, <-results}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) {
		t.Fatalf("first writers: %v", codes)
	}
	got := navigationRow(t, h, base).HomePins
	if got == nil || (got.IDs != [2]string{ids[4], pins.IDs[1]} && got.IDs != [2]string{pins.IDs[0], ids[5]}) {
		t.Fatalf("unexpected winner: %+v", got)
	}
}

func TestBaseHomePinsFillVacancyWithoutStealingSecondChoice(t *testing.T) {
	h, base, ids := pinFixture(t)
	row := navigationRow(t, h, base)
	if row.HomePins == nil {
		t.Fatal("no default pins")
	}
	if _, err := h.store.DB().ExecContext(t.Context(), `INSERT INTO base_home_pins VALUES(?,?,1,?,?)`, row.OwnerUserID, base, "removed", row.HomePins.IDs[0]); err != nil {
		t.Fatal(err)
	}
	after := navigationRow(t, h, base).HomePins
	if after == nil || after.IDs != [2]string{row.HomePins.IDs[1], row.HomePins.IDs[0]} {
		t.Fatalf("stole remaining pin: %+v, members: %v", after, ids)
	}
}

func TestBaseHomePinsVisibleMembersAndNestedBase(t *testing.T) {
	h, base, ids := pinFixture(t)
	ctx := t.Context()
	for i, status := range []string{"completed", "failed", "cancelled", "active", "missing", "trashed"} {
		if _, err := h.store.DB().ExecContext(ctx, "UPDATE workspaces SET status=? WHERE id=?", status, ids[i]); err != nil {
			t.Fatal(err)
		}
	}
	top := navigationRow(t, h, base)
	if top.HomePins == nil || top.HomePins.IDs != [2]string{ids[0], ids[1]} || len(top.Children) != 4 {
		t.Fatalf("visible members: %+v", top.HomePins)
	}
	parent := createTestGroup(t, h, "Writing")
	patchWorkspaceParent(t, h, base, parent, 200)
	get := func() *session.BaseHomePins {
		t.Helper()
		row := navigationRow(t, h, parent)
		if len(row.Children) != 1 || row.Children[0].ID != base || row.Children[0].HomePins == nil {
			t.Fatal("nested Base missing its pair")
		}
		return row.Children[0].HomePins
	}
	if get().Version == top.HomePins.Version {
		t.Fatal("moving the Base should invalidate an open review")
	}
	for _, i := range []int{4, 5} {
		if w := tryPin(h, base, replacePin(get().Version, ids[0], ids[i])); w.Code != 409 {
			t.Fatalf("hidden member: %d", w.Code)
		}
	}
	if w := tryPin(h, base, replacePin(get().Version, ids[0], ids[2])); w.Code != 200 {
		t.Fatalf("nested pin: %d %s", w.Code, w.Body)
	}
	if get().IDs != [2]string{ids[2], ids[1]} {
		t.Fatalf("nested pair: %+v", get())
	}
}

func TestBaseHomePinsReadFailureIsNotADefaultPair(t *testing.T) {
	h, base, _ := pinFixture(t)
	if _, err := h.store.DB().ExecContext(t.Context(), "ALTER TABLE base_home_pins RENAME TO offline_pins"); err != nil {
		t.Fatal(err)
	}
	row := navigationRow(t, h, base)
	if row.HomePins != nil || !row.HomePinsUnavailable || len(row.Children) != 6 {
		t.Fatalf("preferences unavailable: %+v %t", row.HomePins, row.HomePinsUnavailable)
	}
}

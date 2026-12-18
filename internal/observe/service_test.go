package observe

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/vault"
)

type fixture struct {
	*Service
	id  string
	day time.Time
}

func setup(t *testing.T) *fixture {
	t.Helper()
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	v := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	item := vault.Vault{Name: "Test Personal"}
	if err := v.CreateVault(t.Context(), &item, "observe-test-password"); err != nil {
		t.Fatal(err)
	}
	f := &fixture{New(db.DB, v, func(context.Context) (string, bool) { return "home", true }), item.ID, time.Date(2026, 1, 10, 23, 58, 0, 0, time.FixedZone("west", -8*3600))}
	f.now = func() time.Time { return f.day }
	if _, err := f.control(t.Context(), request{Action: "view", HQ: "home", Vault: f.id}); !errors.Is(err, vault.ErrPermissionDenied) {
		t.Fatal("accepted a Vault without selection")
	}
	if _, err := f.control(t.Context(), request{Action: "select", HQ: "home", Vault: f.id}); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) act(t *testing.T, action string) response {
	t.Helper()
	q := request{Action: "view", Vault: f.id, HQ: "home", Web: true}
	out, err := f.control(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	if action == "view" {
		return out
	}
	q.Action, q.Version = action, out.Version
	out, err = f.control(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func (f *fixture) pair(t *testing.T) {
	t.Helper()
	code := f.act(t, "pair").Code
	g := f.open(t.Context(), true)
	if g.key == "" || g.key != code || !g.finish(randomKey()) || g.finish(randomKey()) || f.open(t.Context(), true).key != "" {
		t.Fatal("expected one-use code")
	}
}

func (f *fixture) relock(t *testing.T) {
	t.Helper()
	if err := f.vault.Lock(t.Context(), f.id); err != nil {
		t.Fatal(err)
	}
	if _, err := f.control(t.Context(), request{Action: "view", Vault: f.id, HQ: "home"}); !errors.Is(err, vault.ErrVaultLocked) {
		t.Fatal("read while locked", err)
	}
	if f.open(t.Context(), false).key != "" {
		t.Fatal("visit while locked")
	}
	if err := f.vault.Unlock(t.Context(), f.id, "observe-test-password"); err != nil {
		t.Fatal(err)
	}
}

func TestObserveDailyDeduplicationAndExpiry(t *testing.T) {
	f := setup(t)
	if f.open(t.Context(), false).key != "" {
		t.Fatal("live before opt in")
	}
	f.pair(t)
	visit := func(topic string) bool { return f.open(t.Context(), false).finish(topic) }
	if visit("python") || visit("unknown") || !visit("css") {
		t.Fatal("category controls")
	}
	before := f.act(t, "view")
	if !visit("css") || before.Version != f.act(t, "view").Version {
		t.Fatal("duplicate changed the Vault")
	}
	if !before.Days["2026-01-10"]["css"] {
		t.Fatal("not local day")
	}
	f.day = f.day.Add(3 * time.Minute)
	if !visit("css") || len(f.act(t, "view").Days) != 2 {
		t.Fatal("new day missing")
	}
	f.day = f.day.AddDate(0, 0, 89)
	if days := f.act(t, "view").Days; len(days) != 1 || !days["2026-01-11"]["css"] {
		t.Fatal("90 day cutoff")
	}
	if len(f.act(t, "clear").Days) != 0 || !f.act(t, "view").Paired {
		t.Fatal("clear")
	}
}

func TestObserveInterruptionsNeverReplay(t *testing.T) {
	f := setup(t)
	f.act(t, "pair")
	f.day = f.day.Add(6 * time.Minute)
	if f.open(t.Context(), true).key != "" {
		t.Fatal("expired invitation")
	}
	f.pair(t)
	for _, action := range []string{"pause", "lock", "clear", "categories", "disconnect"} {
		g := f.open(t.Context(), false)
		if action == "lock" {
			f.relock(t)
		} else {
			f.act(t, action)
		}
		if action == "pause" {
			f.relock(t)
			if !f.act(t, "view").Paused || f.open(t.Context(), false).key != "" {
				t.Fatal("unlock resumed a pause")
			}
			f.act(t, "resume")
		}
		if g.valid.Err() == nil || g.finish("css") || len(f.act(t, "view").Days) != 0 {
			t.Fatal("stale visit after", action)
		}
	}
	if f.open(t.Context(), false).key != "" {
		t.Fatal("revocation")
	}
}

func TestObserveSelectionRestartAndStaleControl(t *testing.T) {
	f := setup(t)
	f.pair(t)
	old := f.act(t, "view").Version
	f.Service = New(f.db, f.vault, f.home)
	f.now = func() time.Time { return f.day }
	g := f.open(t.Context(), false)
	if g.key == "" {
		t.Fatal("lost pairing")
	}
	if _, err := f.control(t.Context(), request{Action: "pause", HQ: "home", Vault: f.id, Version: old}); !errors.Is(err, vault.ErrAppChanged) {
		t.Fatal("stale control")
	}
	other := vault.Vault{Name: "Other"}
	if err := f.vault.CreateVault(t.Context(), &other, "observe-other-password"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.control(t.Context(), request{Action: "view", HQ: "home", Vault: other.ID}); err == nil {
		t.Fatal("unselected vault")
	}
	if _, err := f.control(t.Context(), request{Action: "select", HQ: "home", Vault: other.ID}); err != nil {
		t.Fatal(err)
	}
	if g.finish("css") || f.open(t.Context(), false).key != "" {
		t.Fatal("selection changed")
	}
}

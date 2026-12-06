package connections

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestMacCalendarStore_SaveKeepsTheFirstConnectedTimeAndEachUsersOwnTicks(t *testing.T) {
	dir := t.TempDir()
	store := NewMacCalendarStore(dir)
	if want := filepath.Join(dir, "connections", "mac-calendars.json"); store.PersistencePath() != want {
		t.Fatalf("path = %s, want %s", store.PersistencePath(), want)
	}
	if _, ok, err := store.Get("local"); err != nil || ok {
		t.Fatalf("no file is no connection: ok=%v err=%v", ok, err)
	}

	first := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)
	conn, err := store.Save("local", []string{" home ", "work", "home", ""}, first)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(conn.CalendarIDs, []string{"home", "work"}) || !conn.ConnectedAt.Equal(first) {
		t.Fatalf("saved: %+v", conn)
	}

	later := first.Add(time.Hour)
	conn, err = store.Save("LOCAL", []string{"work"}, later)
	if err != nil {
		t.Fatal(err)
	}
	if !conn.ConnectedAt.Equal(first) || !conn.UpdatedAt.Equal(later) || !slices.Equal(conn.CalendarIDs, []string{"work"}) {
		t.Fatalf("changing the ticks keeps when the user connected: %+v", conn)
	}

	if _, ok, _ := store.Get("someone-else"); ok {
		t.Fatal("another user sees no connection they did not make")
	}
	if _, err := store.Save("someone-else", []string{"x"}, later); err != nil {
		t.Fatal(err)
	}
	got, ok, err := store.Get("local")
	if err != nil || !ok || !slices.Equal(got.CalendarIDs, []string{"work"}) {
		t.Fatalf("each user keeps their own ticks: %+v ok=%v err=%v", got, ok, err)
	}

	info, err := os.Stat(store.PersistencePath())
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("the file is the owner's only: %v", info.Mode().Perm())
	}
}

func TestMacCalendarStore_RefusesNoTickedCalendar(t *testing.T) {
	store := NewMacCalendarStore(t.TempDir())
	if _, err := store.Save("local", []string{" ", ""}, time.Now()); err == nil {
		t.Fatal("at least one calendar must stay ticked")
	}
	if _, err := os.Stat(store.PersistencePath()); !os.IsNotExist(err) {
		t.Fatalf("a refused save writes nothing: %v", err)
	}
}

func TestMacCalendarStore_DeleteIsIdempotentAndTheLastOneRemovesTheFile(t *testing.T) {
	store := NewMacCalendarStore(t.TempDir())
	if err := store.Delete("local"); err != nil {
		t.Fatalf("deleting nothing: %v", err)
	}
	now := time.Now()
	if _, err := store.Save("local", []string{"home"}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Save("other", []string{"home"}, now); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete("local"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := store.Get("local"); ok {
		t.Fatal("disconnected")
	}
	if _, ok, _ := store.Get("other"); !ok {
		t.Fatal("another user's connection stays")
	}
	if err := store.Delete("other"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(store.PersistencePath()); !os.IsNotExist(err) {
		t.Fatalf("the file goes with the last connection: %v", err)
	}
}

func TestMacCalendarStore_AnUnreadableFileIsAnErrorNotNoConnection(t *testing.T) {
	store := NewMacCalendarStore(t.TempDir())
	if err := os.MkdirAll(filepath.Dir(store.PersistencePath()), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(store.PersistencePath(), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.Get("local"); err == nil {
		t.Fatal("a broken file must not read as 'not connected'")
	}
}

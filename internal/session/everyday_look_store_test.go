package session

import (
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
)

func TestEverydayLookStoreKeepsOneAnswerForEachHQ(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := database.Open(ctx, &database.Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	store := NewEverydayLookStore(db)
	answer := []EverydayLookPlace{
		{WorkspaceID: "z", Name: "Music", Manager: "Music Manager", Review: "r1", Model: "m", ModelPin: "p"},
		{WorkspaceID: "a", Name: "Desktop", Manager: "Dee", Review: "r2"},
		{WorkspaceID: "m", Name: "Code", Manager: "Cody", Review: "r3", Model: "m", ModelPin: "p", Outcome: LookLeftOut},
	}
	for _, hq := range []string{"hq", "other"} {
		if err := store.Replace(ctx, "me", hq, answer[:2]); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Replace(ctx, "me", "hq", answer); err != nil {
		t.Fatal(err)
	}
	// Half an answer is never saved over a whole one.
	if store.Replace(ctx, "me", "hq", []EverydayLookPlace{{WorkspaceID: "new"}, {WorkspaceID: "z", Outcome: "invented"}}) == nil {
		t.Fatal("accepted an outcome nobody knows")
	}
	if err := store.Skip(ctx, "me", "hq", "z", LookNoModel); err != nil {
		t.Fatal(err)
	}
	if err := store.Skip(ctx, "me", "hq", "m", LookChanged); err != nil { // left out stays left out
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if db, err = database.Open(ctx, &database.Config{Path: path}); err != nil {
		t.Fatal(err)
	}
	store = NewEverydayLookStore(db)
	answer[0].Outcome = LookNoModel
	got, err := store.Places(ctx, "me", "hq")
	if err != nil || len(got) != 3 || got[0] != answer[0] || got[1] != answer[1] || got[2] != answer[2] {
		t.Fatalf("after a restart: %+v %v", got, err)
	}
	if other, err := store.Places(ctx, "me", "other"); err != nil || len(other) != 2 || other[0].Outcome != LookAllowed {
		t.Fatalf("the other HQ's: %+v %v", other, err)
	}
	for id, want := range map[string]string{"m": "", "z": "other", "gone": ""} {
		if hq, err := store.AllowedHQ(ctx, "me", id); err != nil || hq != want {
			t.Fatalf("%s: %q %v", id, hq, err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if counts, err := database.ResetAppRecords(ctx, path); err != nil || counts["everyday_look_places"] != 5 {
		t.Fatalf("reset: %d %v", counts["everyday_look_places"], err)
	}
}

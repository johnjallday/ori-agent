package dailybriefhttp

import (
	"context"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

type contactsGenerator struct{}

func (contactsGenerator) Generate(context.Context, dailybrief.GenerationRequest, dailybrief.Config) (dailybrief.GenerationResult, error) {
	return dailybrief.GenerationResult{Status: dailybrief.GenerationSucceeded, ContentJSON: `{"contacts":[{"key":"k","kind":"quiet"}]}`}, nil
}

func TestTodaysContacts_OnlyFromABriefForToday(t *testing.T) {
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	workspaces := session.NewSQLiteStore(db)
	hq := personalhq.NewService(userprofile.NewSQLiteStore(db), workspaces)
	service := dailybrief.NewService(dailybrief.NewSQLiteStore(db), contactsGenerator{})
	h := NewHandler(service, hq, nil)
	rows := func() int {
		t.Helper()
		today, err := h.TodaysContacts(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return len(today.Kept)
	}
	if rows() != 0 {
		t.Fatal("rows without an HQ")
	}
	designateHQ(t, hq, workspaces, "hq")
	if rows() != 0 {
		t.Fatal("rows without a brief")
	}
	const zone = "Pacific/Kiritimati" // 14 hours ahead, so a day is seldom UTC's
	cfg := dailybrief.Config{WorkspaceID: "hq", UserID: userprofile.LocalUserID, Timezone: zone}
	if _, err := service.UpdateConfig(t.Context(), cfg); err != nil {
		t.Fatal(err)
	}
	for _, days := range []int{-1, 0} {
		loc, err := time.LoadLocation(zone)
		if err != nil {
			t.Fatal(err)
		}
		day := time.Now().In(loc).AddDate(0, 0, days).Format(time.DateOnly)
		if _, err := service.RequestGeneration(t.Context(), cfg, userprofile.LocalUserID, dailybrief.TriggerManual, day); err != nil {
			t.Fatal(err)
		}
		if got := rows(); got != 1+days {
			t.Fatalf("a brief for %s: %d rows", day, got)
		}
	}
	today, err := h.TodaysContacts(t.Context())
	if err != nil || today.Now.Location().String() != zone {
		t.Fatalf("%v %v", today.Now, err)
	}
}

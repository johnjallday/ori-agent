package observe

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestReflectionRequiresDistinctDaysInOneWeek(t *testing.T) {
	days := map[string]map[string]bool{
		"2026-03-08": {"css": true, "javascript": true},
		"2026-03-02": {"python": true, "css": true},
		"2026-03-01": {"python": true},
	}
	items := reflections(time.Date(2026, 3, 8, 23, 0, 0, 0, time.Local), days)
	if len(items) != 1 || items[0].Topic != "css" || len(items[0].Days) != 2 || items[0].Days[0] != "2026-03-02" {
		t.Fatal(items)
	}
}

type memoryStub struct {
	beforePublish func()
	version       int64
	saved         []string
}

func (m *memoryStub) Version(context.Context, string) (int64, error) {
	if m.version == 0 {
		return 0, errors.New("offline")
	}
	return m.version, nil
}
func (m *memoryStub) Save(_ context.Context, version int64, _ string, text string, authorize func() error) error {
	if m.beforePublish != nil {
		m.beforePublish()
	}
	if err := authorize(); err != nil {
		return err
	}
	if version != m.version {
		return errors.New("changed")
	}
	m.saved = append(m.saved, text)
	return nil
}

func TestReviewRequiresCurrentExplicitConfirmation(t *testing.T) {
	f := setup(t)
	m := &memoryStub{version: 1}
	f.Memory = m
	f.pair(t)
	q := request{HQ: "home", Vault: f.id, Action: "review"}
	for i := 0; i < 2; i++ {
		f.day = f.day.AddDate(0, 0, 1)
		if !f.open(t.Context(), false).finish("css") {
			t.Fatal("visit failed")
		}
		q.Version = f.act(t, "view").Version
		if i == 0 {
			if _, err := f.control(t.Context(), q); err == nil {
				t.Fatal("insufficient evidence")
			}
		}
	}
	for _, step := range []string{"cancel", "unavailable", "new relationship", "timeout", "relock", "lock during save", "confirmed"} {
		q.Version = f.act(t, "view").Version
		out, err := f.control(t.Context(), q)
		if err != nil || out.Review == "" {
			t.Fatal("review", err)
		}
		save := request{Action: "confirm", Vault: f.id, HQ: "home", Review: out.Review, Version: out.Version, Text: "I prefer short examples."}
		switch step {
		case "cancel":
			if _, err := f.control(t.Context(), request{Action: "cancel-review", Vault: f.id, HQ: "home", Review: out.Review, Version: out.Version}); err != nil {
				t.Fatal(err)
			}
		case "unavailable":
			m.version = 0
		case "new relationship":
			m.version++
		case "timeout":
			f.day = f.day.Add(6 * time.Minute)
		case "relock":
			f.relock(t)
		case "lock during save":
			// A knowledge writer may be waiting for a filesystem lock. Vault
			// lock must finish in the meantime and invalidate this transfer.
			m.beforePublish = func() { f.relock(t) }
		}
		_, err = f.control(t.Context(), save)
		m.beforePublish = nil
		if step == "confirmed" {
			if err != nil || len(m.saved) != 1 || m.saved[0] != save.Text {
				t.Fatal("incorrect explicit transfer", err)
			}
			if _, err = f.control(t.Context(), save); err == nil || len(m.saved) != 1 {
				t.Fatal("replay")
			}
		} else if err == nil || len(m.saved) != 0 {
			t.Fatal("leaked", step)
		}
		m.version = 1
	}
}

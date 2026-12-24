package beeperhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// fakeCards notes what each press asked for, and makes no card.
type fakeCards struct {
	ready SayHi
	asked []string
}

func (c *fakeCards) SayHiReady(context.Context) SayHi { return c.ready }
func (c *fakeCards) SayHi(_ context.Context, key string) (string, error) {
	c.asked = append(c.asked, "say hi "+key)
	return "conversation", nil
}
func (c *fakeCards) BirthdayNote(_ context.Context, key string, early bool) (string, error) {
	what := "birthday "
	if early {
		what = "early birthday "
	}
	c.asked = append(c.asked, what+key)
	return "conversation", nil
}

func TestBriefRoutes(t *testing.T) {
	c := newChangeRoutes(t)
	c.mux.HandleFunc("GET /api/contacts/brief", c.h.Brief)
	c.mux.HandleFunc("POST /api/contacts/brief/{key}/draft", c.h.BriefDraft)
	c.mux.HandleFunc("DELETE /api/contacts/connection", c.h.Disconnect)
	_, people := c.do("GET", "/api/contacts/people", "")
	dana, mina, jun := keyIn(people, "close", "Dana Kim"), keyIn(people, "close", "Mina Cho"), keyIn(people, "close", "Jun Park")

	now := time.Now().UTC()
	day := func(days int) string { return now.AddDate(0, 0, days).Format(time.DateOnly) }
	today := briefcontacts.Today{Now: now, Kept: []dailybrief.BriefContact{
		{Key: dana, Kind: dailybrief.ContactBirthday, Day: day(0)},
		{Key: mina, Kind: dailybrief.ContactBirthday, Day: day(3)},
		{Key: jun, Kind: dailybrief.ContactQuiet},
	}}
	cards := &fakeCards{ready: SayHi{Ready: true}}
	c.h.SetMessageCards(cards)
	c.h.SetBrief(briefcontacts.NewService(c.h.service, c.h.changes), func(context.Context) (briefcontacts.Today, error) { return today, nil })
	rows := func() []any {
		t.Helper()
		code, body := c.do("GET", "/api/contacts/brief", "")
		if code != http.StatusOK {
			t.Fatalf("%d %v", code, body)
		}
		return body["rows"].([]any)
	}
	draft := func(key string, kind dailybrief.ContactKind) (int, string) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"kind": kind})
		code, said := c.do("POST", "/api/contacts/brief/"+key+"/draft", string(body))
		message, _ := said["message"].(string)
		return code, message
	}

	if got := rows(); len(got) != 3 || got[0].(map[string]any)["name"] != "Dana Kim" {
		t.Fatalf("%v", got)
	}
	for _, press := range []struct {
		key  string
		kind dailybrief.ContactKind
		want string
	}{
		{dana, dailybrief.ContactBirthday, "birthday " + dana},
		{mina, dailybrief.ContactBirthday, "early birthday " + mina},
		{jun, dailybrief.ContactQuiet, "say hi " + jun},
	} {
		cards.asked = nil
		if code, message := draft(press.key, press.kind); code != http.StatusOK || strings.Join(cards.asked, ",") != press.want {
			t.Fatalf("%d %s: %v, want %s", code, message, cards.asked, press.want)
		}
	}

	// A row that is not in today's brief, or not for that reason, makes no card.
	cards.asked = nil
	refused := func(key string, kind dailybrief.ContactKind, want string) {
		t.Helper()
		if code, message := draft(key, kind); code != http.StatusConflict || !strings.Contains(message, want) || len(cards.asked) != 0 {
			t.Fatalf("%d %q, asked %v; want %q", code, message, cards.asked, want)
		}
	}
	refused(keyIn(people, "others", "Lena Fischer"), dailybrief.ContactQuiet, "no longer in today’s brief")
	refused(jun, dailybrief.ContactBirthday, "no longer in today’s brief")

	// Written to today: from this tab or another, and no second card.
	person, err := c.h.service.PersonToWrite(t.Context(), "local", dana)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.h.service.NoteSent(t.Context(), "local", person.Chat); err != nil {
		t.Fatal(err)
	}
	if got := rows()[0].(map[string]any); got["wrote_today"] != true {
		t.Fatalf("%v", got)
	}
	refused(dana, dailybrief.ContactBirthday, "You wrote today")

	// Taken out of Keep close in another tab: nobody wrote, and it says so.
	c.do("PUT", "/api/contacts/people/"+jun, `{"close":false}`)
	refused(jun, dailybrief.ContactQuiet, "no longer in Keep close")
	c.do("PUT", "/api/contacts/people/"+jun, `{"close":true}`)

	// The other person wrote meanwhile.
	c.stand.ChangeChat("!"+standin.ChatMark+"-jun:standin.test", func(chat *standin.Chat) { chat.Ago = time.Hour })
	c.do("POST", "/api/contacts/people/read", "")
	if got := rows(); len(got) != 2 {
		t.Fatalf("%v", got)
	}
	refused(jun, dailybrief.ContactQuiet, "talked since")

	// Not one of these answers held anything of Beeper's or a year of birth.
	for _, never := range []string{standin.PreviewMark, standin.ChatMark, "_ba_", "555 01", "1990"} {
		if strings.Contains(c.said.String(), never) {
			t.Errorf("a route said %q", never)
		}
	}
	c.do("DELETE", "/api/contacts/connection", "")
	if got := rows(); len(got) != 0 {
		t.Fatalf("after Disconnect: %v", got)
	}
	refused(mina, dailybrief.ContactBirthday, "no longer on the list")
}

package beeper

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// numbers says who can be reached, each as name, number and app.
func (f *fixture) numbers() string {
	f.t.Helper()
	found, err := f.CloseNumbers(context.Background(), robin)
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, one := range found {
		if one.Key != f.keyOf(one.Names[0], one.App) {
			f.t.Fatalf("%s has another row's key", one.Names[0])
		}
		out = append(out, fmt.Sprintf("%s %s %s", strings.Join(one.Names, "/"), one.Number, one.App))
	}
	return strings.Join(out, ", ")
}

func (f *fixture) keyOf(name, app string) string {
	for _, c := range f.people().Close {
		if c.Name == name && c.App == app {
			return c.Key
		}
	}
	return ""
}

func closeOnly(f *fixture, names ...string) {
	f.t.Helper()
	f.connectAndChoose()
	f.readPeople()
	for _, name := range names {
		f.keep(name, true)
	}
}

func TestCloseNumbers(t *testing.T) {
	f := newFixture(t)
	closeOnly(f, "Dana Kim", "Omar Reyes", "Sam Ortega")
	const want = "Dana Kim +15550199142 WhatsApp, Omar Reyes +15550199145 Signal, Sam Ortega +15550199147 Telegram (Robin Vale)"
	for _, page := range []int{0, 1} { // at once, and page by page
		f.stand.Set(func(b *standin.Beeper) { b.ContactsPage = page })
		if got := f.numbers(); got != want {
			t.Fatalf("got %q", got)
		}
	}
	f.stand.Set(func(b *standin.Beeper) { b.ContactsPage = 0 })

	// Another name Beeper knows for the same ID is one of theirs. The same name
	// under another ID says nothing.
	f.stand.Set(func(b *standin.Beeper) {
		b.MoreContacts = []map[string]any{
			{"id": "@15550199145:standin.test", "fullName": "Omar R.", "phoneNumber": "+15550199145"},
			{"id": "@somebody-else:standin.test", "fullName": "Dana Kim", "phoneNumber": "+15550199177"},
		}
	})
	if got := f.numbers(); !strings.Contains(got, "Omar Reyes/Omar R. +15550199145") || !strings.Contains(got, "Dana Kim +15550199142") {
		t.Fatalf("got %q", got)
	}
	// Two numbers under one ID: Ori does not choose.
	f.stand.Set(func(b *standin.Beeper) {
		b.MoreContacts = []map[string]any{{"id": "@15550199142:standin.test", "phoneNumber": "+15550199178"}}
	})
	if got := f.numbers(); strings.Contains(got, "Dana Kim") {
		t.Fatalf("got %q", got)
	}
	// No number, one that is not whole, and the person's own.
	f.stand.Set(func(b *standin.Beeper) {
		b.MoreContacts = []map[string]any{{"id": "@me:standin.test", "phoneNumber": "+15550199147", "isSelf": true}}
		b.Numbers["Dana Kim"], b.Numbers["Omar Reyes"] = "", "0199145"
	})
	if got := f.numbers(); got != "" {
		t.Fatalf("got %q", got)
	}
	// Nothing of it is on the list or in its record.
	f.holdsNoWords(fmt.Sprintf("%+v %+v", f.people(), f.kept()))
}

func TestCloseNumbers_NobodyToAskAbout(t *testing.T) {
	f := newFixture(t)
	if _, err := f.CloseNumbers(t.Context(), robin); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("error is %v", err)
	}
	closeOnly(f)
	before := len(f.stand.Requests())
	if got := f.numbers(); got != "" || len(f.stand.Requests()) != before {
		t.Fatalf("got %q after %d requests", got, len(f.stand.Requests())-before)
	}
	// A chat that is gone costs the others nothing.
	f.keep("Dana Kim", true)
	f.keep("Omar Reyes", true)
	f.stand.ChangeChat("!standin-chat-dana-kim:standin.test", func(chat *standin.Chat) { chat.Gone = true })
	if got := f.numbers(); got != "Omar Reyes +15550199145 Signal" {
		t.Fatalf("got %q", got)
	}
}

func TestCloseNumbers_WhenBeeperCannotBeRead(t *testing.T) {
	for name, c := range map[string]struct {
		change func(b *standin.Beeper)
		want   error
	}{
		"no contact list": {func(b *standin.Beeper) { b.NoContacts = true }, ErrUnexpected},
		"nonsense":        {func(b *standin.Beeper) { b.Nonsense = true }, ErrUnexpected},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			closeOnly(f, "Dana Kim")
			f.stand.Set(c.change)
			if found, err := f.CloseNumbers(t.Context(), robin); !errors.Is(err, c.want) || found != nil {
				t.Fatalf("%v, %d found", err, len(found))
			}
		})
	}
	f := newFixture(t)
	closeOnly(f, "Dana Kim")
	f.stand.EndTokens()
	if _, err := f.CloseNumbers(t.Context(), robin); !errors.Is(err, ErrTokenRefused) {
		t.Fatalf("error is %v", err)
	}
	f.state(StateReconnect)
}

func TestReachablePrintsNothing(t *testing.T) {
	one := Reachable{Names: []string{"Dana Kim"}, Number: "+15550199142"}
	for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
		if text := fmt.Sprintf(format, one); strings.Contains(text, "Dana") || strings.Contains(text, "0199") {
			t.Errorf("%s prints %q", format, text)
		}
	}
}

// Ori only reads for this.
func TestCloseNumbers_ReadsOnly(t *testing.T) {
	f := newFixture(t)
	closeOnly(f, "Dana Kim")
	f.numbers()
	for _, request := range f.stand.Requests() {
		if method, path, _ := strings.Cut(request, " "); method != http.MethodGet && strings.HasPrefix(path, "/v1/") {
			t.Fatal(request)
		}
	}
	if kept, err := f.ContactChanges(t.Context(), robin); err != nil || len(kept.Made)+len(kept.NotNow) != 0 {
		t.Fatalf("%v, something is kept", err)
	}
	if err := f.UpdateContactChanges(t.Context(), "nobody", func(*vault.ContactChanges) bool { return true }); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("error is %v", err)
	}
}

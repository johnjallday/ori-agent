package briefcontacts

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/contactchange"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/vault"
	beeperstandin "github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
	bookstandin "github.com/johnjallday/ori-agent/tests/fixtures/fake-mac-contacts/standin"
)

const (
	robin = "robin"
	// Dana Kim's made-up birthday is 14 March.
	danaSoon = "2026-03-10"
)

// fixture is the section over a stand-in Beeper, a stand-in address book and a
// real vault store.
type fixture struct {
	*Service
	t      *testing.T
	stand  *beeperstandin.Beeper
	server *httptest.Server
	book   *bookstandin.AddressBook
	list   *beeper.Service
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	stand := beeperstandin.New()
	server := httptest.NewServer(stand.Handler())
	t.Cleanup(server.Close)
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(beeper.EnvStandInPort, port)
	target := beeper.Resolve()
	if target.Address() != server.URL {
		t.Fatalf("the target is %q", target.Address())
	}
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	list := beeper.NewService(beeper.NewClient(target), store, vault.NewKeyring(store, vault.NewMemorySecretStore()))
	book := bookstandin.New()
	if err := book.Set(func(s *bookstandin.State) { s.Access = maccontacts.AccessAllowed }); err != nil {
		t.Fatal(err)
	}
	changes := contactchange.NewService(list, maccontacts.NewStandInHost(book.Run, 300*time.Millisecond))
	return &fixture{Service: NewService(list, changes), t: t, stand: stand, server: server, book: book, list: list}
}

func (f *fixture) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

// connect is a connection with every working account but those named, the list
// read once, and Ori's suggestion for Keep close.
func (f *fixture) connect(without ...string) {
	f.t.Helper()
	ctx := f.t.Context()
	page, err := f.list.Connect(ctx, robin, "http://localhost:8765/api/contacts/callback")
	f.must(err)
	back, err := f.stand.Answer(page, true)
	f.must(err)
	address, err := url.Parse(back)
	f.must(err)
	query := address.Query()
	_, err = f.list.Finish(ctx, robin, query.Get("state"), query.Get("code"), query.Get("error"))
	f.must(err)
	var keys []string
	for _, account := range f.list.Status(ctx, robin).Accounts {
		if account.Problem == "" && !slices.Contains(without, account.Name) {
			keys = append(keys, account.Key)
		}
	}
	f.must(f.list.Choose(ctx, robin, keys))
	_, err = f.list.ReadPeople(ctx, robin)
	f.must(err)
	_, err = f.list.SuggestClose(ctx, robin)
	f.must(err)
}

func (f *fixture) person(name string) beeper.Contact {
	f.t.Helper()
	list, err := f.list.People(f.t.Context(), robin)
	f.must(err)
	for _, person := range slices.Concat(list.Close, list.Others) {
		if person.Name == name {
			return person
		}
	}
	f.t.Fatalf("%s is not on the list", name)
	return beeper.Contact{}
}

func (f *fixture) born(card string, month, day int) {
	f.t.Helper()
	if !f.book.Edit(card, func(c *maccontacts.Card) { c.Birthday = &maccontacts.Birthday{Month: month, Day: day, Year: 1987} }) {
		f.t.Fatalf("no card %s", card)
	}
}

// says is the section of a brief for day, with the names the list has.
func (f *fixture) says(day string) string {
	f.t.Helper()
	list, err := f.list.People(f.t.Context(), robin)
	f.must(err)
	var out []string
	for _, row := range f.BriefContacts(f.t.Context(), robin, day) {
		name := "?"
		for _, person := range slices.Concat(list.Close, list.Others) {
			if person.Key == row.Key {
				name = person.Name
			}
		}
		out = append(out, strings.TrimSpace(name+" "+string(row.Kind)+" "+row.Day))
	}
	return strings.Join(out, ", ")
}

func (f *fixture) want(day, want string) {
	f.t.Helper()
	if got := f.says(day); got != want {
		f.t.Fatalf("%s: %q, want %q", day, got, want)
	}
}

func TestBriefContacts_WhoAndInWhichOrder(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.want(danaSoon, "Dana Kim birthday 2026-03-14, Jun Park quiet")
	f.want("2026-03-14", "Dana Kim birthday 2026-03-14, Jun Park quiet")
	f.want("2026-03-07", "Dana Kim birthday 2026-03-14, Jun Park quiet")
	f.want("2026-03-06", "Jun Park quiet")
	f.want("2026-03-15", "Jun Park quiet")

	// Someone in Everyone else has birthdays too, but is not missed.
	f.must(f.list.KeepClose(t.Context(), robin, f.person("Dana Kim").Key, false))
	f.want(danaSoon, "Dana Kim birthday 2026-03-14, Jun Park quiet")

	// The quietest first, one row for someone who is both, three at most.
	f.must(f.list.KeepClose(t.Context(), robin, f.person("Lena Fischer").Key, true))
	f.want(danaSoon, "Dana Kim birthday 2026-03-14, Lena Fischer quiet, Jun Park quiet")
	f.born("card-jun", 3, 12)
	f.want(danaSoon, "Jun Park birthday 2026-03-12, Dana Kim birthday 2026-03-14, Lena Fischer quiet")
	f.born("card-mina", 3, 10)
	f.want(danaSoon, "Mina Cho birthday 2026-03-10, Jun Park birthday 2026-03-12, Dana Kim birthday 2026-03-14")
}

func TestBriefContacts_InDoubtNoBirthday(t *testing.T) {
	const priyaSoon = "2026-10-30"
	f := newFixture(t)
	f.connect()
	// Two people on the list are called Priya Nair.
	f.want(priyaSoon, "Jun Park quiet")

	// With one of them, her contact counts once for its two cards.
	one := newFixture(t)
	one.connect("Signal")
	one.want(priyaSoon, "Priya Nair birthday 2026-11-02, Jun Park quiet")
	one.born("card-priya-mac", 11, 3)
	one.want(priyaSoon, "Jun Park quiet")

	// Another contact with the name has no birthday, or only may have the name.
	for _, other := range []maccontacts.Card{
		{Given: "dana", Family: "KIM"},
		{Given: "Kim", Family: "Dana"},
		{Given: "Dana", Middle: "Lee", Family: "Kim"},
		{Given: "D", Nickname: "Dana Kim"},
	} {
		f := newFixture(t)
		f.connect()
		f.must(f.book.Set(func(s *bookstandin.State) {
			other.ID, other.Person = "card-other", "card-other"
			s.Book.Cards = append(s.Book.Cards, other)
		}))
		f.want(danaSoon, "Jun Park quiet")
	}
}

func TestBriefContacts_WhatCannotBeReadIsLeftOut(t *testing.T) {
	t.Run("not connected", func(t *testing.T) {
		f := newFixture(t)
		if rows := f.BriefContacts(t.Context(), robin, danaSoon); rows != nil {
			t.Fatalf("%v", rows)
		}
		if len(f.stand.Requests()) != 0 || len(f.book.Runs()) != 0 {
			t.Fatalf("asked Beeper %v and the address book %v", f.stand.Requests(), f.book.Runs())
		}
	})
	t.Run("no account chosen", func(t *testing.T) {
		f := newFixture(t)
		page, err := f.list.Connect(t.Context(), robin, "http://localhost:8765/api/contacts/callback")
		f.must(err)
		back, err := f.stand.Answer(page, true)
		f.must(err)
		address, _ := url.Parse(back)
		_, err = f.list.Finish(t.Context(), robin, address.Query().Get("state"), address.Query().Get("code"), "")
		f.must(err)
		asked := len(f.stand.Requests())
		if rows := f.BriefContacts(t.Context(), robin, danaSoon); rows != nil || len(f.stand.Requests()) != asked || len(f.book.Runs()) != 0 {
			t.Fatalf("%v", rows)
		}
	})
	for name, breaks := range map[string]func(*fixture){
		"Beeper closed":       func(f *fixture) { f.server.Close() },
		"Beeper not Beeper's": func(f *fixture) { f.stand.Set(func(b *beeperstandin.Beeper) { b.Nonsense = true }) },
		"token ended":         func(f *fixture) { f.stand.EndTokens() },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connect()
			breaks(f)
			f.want(danaSoon, "")
			if len(f.book.Runs()) != 0 {
				t.Fatalf("the address book was read: %v", f.book.Runs())
			}
		})
	}
	t.Run("Beeper slow", func(t *testing.T) {
		f := newFixture(t)
		f.connect()
		f.stand.Set(func(b *beeperstandin.Beeper) { b.Slow = true })
		ctx, stop := context.WithTimeout(t.Context(), 200*time.Millisecond)
		defer stop()
		if rows := f.BriefContacts(ctx, robin, danaSoon); rows != nil {
			t.Fatalf("%v", rows)
		}
	})
	for name, change := range map[string]func(*bookstandin.State){
		"not asked":  func(s *bookstandin.State) { s.Access = maccontacts.AccessNotAsked },
		"denied":     func(s *bookstandin.State) { s.Access = "denied" },
		"no answer":  func(s *bookstandin.State) { s.Fault = "slow" },
		"crash":      func(s *bookstandin.State) { s.Fault = "crash" },
		"unreadable": func(s *bookstandin.State) { s.Fault = "read" },
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connect()
			f.must(f.book.Set(change))
			f.want(danaSoon, "Jun Park quiet")
			if f.book.State().Asked != 0 {
				t.Fatal("macOS was made to ask")
			}
		})
	}
}

// What a brief keeps names nobody.
func TestBriefContacts_KeptRowsNameNobody(t *testing.T) {
	f := newFixture(t)
	f.connect()
	kept, err := json.Marshal(f.BriefContacts(t.Context(), robin, danaSoon))
	f.must(err)
	if !strings.Contains(string(kept), f.person("Dana Kim").Key) {
		t.Fatalf("%s", kept)
	}
	for _, never := range []string{"Dana", "Kim", "Jun", "WhatsApp", "555", "1987", "1990", beeperstandin.ChatMark, "_ba_", bookstandin.BookMark, "talked", "wrote"} {
		if strings.Contains(string(kept), never) {
			t.Errorf("a brief keeps %q: %s", never, kept)
		}
	}
}

func TestComing(t *testing.T) {
	for _, c := range []struct {
		month, day int
		today      string
		want       string
	}{
		{1, 2, "2026-12-28", "2027-01-02"},
		{1, 4, "2026-12-28", "2027-01-04"},
		{1, 5, "2026-12-28", ""},
		{12, 28, "2026-12-28", "2026-12-28"},
		{12, 27, "2026-12-28", ""},
		{2, 29, "2027-02-25", "2027-02-28"},
		{2, 29, "2027-03-01", ""},
		{2, 29, "2028-02-25", "2028-02-29"},
		{2, 30, "2026-02-25", ""},
		{0, 0, "2026-12-28", ""},
		{13, 1, "2026-12-28", ""},
	} {
		today, err := time.Parse(time.DateOnly, c.today)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		if day, soon := coming(maccontacts.Birthday{Month: c.month, Day: c.day}, today); soon {
			got = day.Format(time.DateOnly)
		}
		if got != c.want {
			t.Errorf("%d/%d from %s: %q, want %q", c.month, c.day, c.today, got, c.want)
		}
	}
}

// shows is today's rows, as name, reason and whether Ori wrote.
func (f *fixture) shows(kept []dailybrief.BriefContact, now time.Time) string {
	f.t.Helper()
	rows, err := f.Shown(f.t.Context(), robin, kept, now)
	f.must(err)
	var out []string
	for _, row := range rows {
		one := row.Name + " " + string(row.Kind)
		if row.WroteToday {
			one += " wrote"
		}
		out = append(out, one)
	}
	return strings.Join(out, ", ")
}

func TestShown_IsWhatTheListSaysNow(t *testing.T) {
	f := newFixture(t)
	f.stand.Set(func(b *beeperstandin.Beeper) { b.HoldActivity = true })
	f.connect()
	kept := f.BriefContacts(t.Context(), robin, danaSoon)
	now := time.Now().UTC()
	expect := func(want string) {
		t.Helper()
		if got := f.shows(kept, now); got != want {
			t.Fatalf("%q, want %q", got, want)
		}
	}
	expect("Dana Kim birthday, Jun Park quiet")
	asked := len(f.stand.Requests())
	expect("Dana Kim birthday, Jun Park quiet")
	if len(f.stand.Requests()) != asked {
		t.Fatal("showing a brief asked Beeper")
	}

	// Ori's own sends, and only those, read as "You wrote today".
	for _, name := range []string{"Dana Kim", "Jun Park"} {
		to, err := f.list.PersonToWrite(t.Context(), robin, f.person(name).Key)
		f.must(err)
		f.must(f.list.NoteSent(t.Context(), robin, to.Chat))
	}
	expect("Dana Kim birthday wrote, Jun Park quiet wrote")
	if got := f.shows(kept, now.AddDate(0, 0, 1)); got != "Dana Kim birthday" {
		t.Fatalf("the day after: %q", got)
	}

	// Disconnect takes them out of every brief, and a new connection does not
	// bring them back into this one.
	_ = f.list.Disconnect(t.Context(), robin) // gone here, whatever Beeper says
	expect("")
	f.connect()
	expect("")
}

func TestShown_TheOtherPersonWrote(t *testing.T) {
	f := newFixture(t)
	f.connect()
	kept := f.BriefContacts(t.Context(), robin, danaSoon)
	f.stand.ChangeChat("!"+beeperstandin.ChatMark+"-jun:standin.test", func(chat *beeperstandin.Chat) { chat.Ago = time.Hour })
	_, err := f.list.ReadPeople(t.Context(), robin)
	f.must(err)
	if got := f.shows(kept, time.Now()); got != "Dana Kim birthday" {
		t.Fatalf("%q", got)
	}
	_, err = f.Find(t.Context(), robin, kept[1], time.Now())
	if !errors.Is(err, ErrSettled) {
		t.Fatal(err)
	}
	_, err = f.Find(t.Context(), robin, dailybrief.BriefContact{Key: "nobody", Kind: dailybrief.ContactQuiet}, time.Now())
	if !errors.Is(err, beeper.ErrNotListed) {
		t.Fatal(err)
	}
}

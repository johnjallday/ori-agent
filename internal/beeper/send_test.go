package beeper

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

func (f *fixture) dana() ChatRef {
	f.t.Helper()
	return f.find("Dana Kim").People[0].Chat
}

// ask is a Send press that has to ask. ended gets what the card would hear.
func (f *fixture) ask(ended *[]error) *SendApproval {
	f.t.Helper()
	asked, err := f.AskToSend(context.Background(), robin, callback, func(_ context.Context, err error) { *ended = append(*ended, err) })
	if err != nil {
		f.t.Fatal(err)
	}
	return asked
}

func (f *fixture) allowSending() {
	f.t.Helper()
	var ended []error
	if notice, err := f.deliver(f.answer(f.ask(&ended).Page, true)); notice != NoticeSend || err != nil || len(ended) != 1 || ended[0] != nil {
		f.t.Fatalf("%q %v %v", notice, err, ended)
	}
}

func (f *fixture) sendTo(chat ChatRef, text string) (bool, error) {
	return f.Send(context.Background(), robin, chat, text, func() error { return nil })
}

func TestSend_AsksOnceThenSends(t *testing.T) {
	f := newFixture(t)
	f.connectAndChoose()
	dana := f.dana()
	claims := 0
	claim := func() error { claims++; return nil }
	if _, err := f.Send(context.Background(), robin, dana, "hello", claim); !errors.Is(err, ErrMustAsk) || claims != 0 {
		t.Fatalf("%v after %d claims", err, claims)
	}
	var ended []error
	asked := f.ask(&ended)
	if !strings.Contains(asked.Page, "scope=read+write") {
		t.Fatal(asked.Page)
	}
	// The station does not show a request that is a card's.
	if status := f.state(StateConnected); status.CanSend || f.MaySend(context.Background(), robin) {
		t.Fatal("it may not send yet")
	}
	if notice, err := f.deliver(f.answer(asked.Page, true)); notice != NoticeSend || err != nil || len(ended) != 1 || ended[0] != nil || asked.Ended() != nil {
		t.Fatalf("%q %v %v", notice, err, ended)
	}
	if status := f.state(StateConnected); !status.CanSend || names(status.Accounts, true) != "WhatsApp, Signal, Telegram (Robin Vale)" {
		t.Fatalf("%+v", status)
	}
	if f.tokenStates() != "revoked works" {
		t.Fatal(f.tokenStates())
	}
	if moved, err := f.Send(context.Background(), robin, dana, "hello", claim); moved || err != nil || claims != 1 {
		t.Fatalf("%v %v after %d claims", moved, err, claims)
	}
	sent := f.stand.Sent()
	if len(sent) != 1 || sent[0].Title != "Dana Kim" || sent[0].Text != "hello" {
		t.Fatalf("%+v", sent)
	}
	// The one writing request Ori has.
	if writes := f.stand.Writes(); len(writes) != 1 || !strings.HasPrefix(writes[0], "POST /v1/chats/") || !strings.HasSuffix(writes[0], "/messages") {
		t.Fatalf("%v", writes)
	}
	if slices.ContainsFunc(f.stand.Requests(), func(r string) bool { return strings.Contains(r, "/oauth/authorize/callback") }) {
		t.Fatal("Ori pressed on Beeper's page")
	}

	// Connecting in the station asks to read only, and the next Send asks again.
	f.connect()
	if f.state(StateConnected).CanSend {
		t.Fatal("a reconnect may only read")
	}
	if _, err := f.sendTo(dana, "again"); !errors.Is(err, ErrMustAsk) {
		t.Fatal(err)
	}
}

func TestAskToSend_EndsWithoutAYes(t *testing.T) {
	for name, c := range map[string]struct {
		setUp func(*fixture)
		allow bool
		want  error
	}{
		"no":               {want: ErrSaidNo},
		"only reading":     {setUp: func(f *fixture) { f.stand.Set(func(b *standin.Beeper) { b.GiveOnly = "read" }) }, allow: true, want: ErrWrongAccess},
		"more than asked":  {setUp: func(f *fixture) { f.stand.Set(func(b *standin.Beeper) { b.GiveOnly = "read write admin" }) }, allow: true, want: ErrWrongAccess},
		"the vault closed": {setUp: func(f *fixture) { f.keyring = vault.NewKeyring(f.vaults, nil) }, allow: true, want: ErrNotKept},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connectAndChoose()
			if c.setUp != nil {
				c.setUp(f)
			}
			var ended []error
			asked := f.ask(&ended)
			if notice, err := f.deliver(f.answer(asked.Page, c.allow)); notice != NoticeSend || err != nil {
				t.Fatalf("%q %v", notice, err)
			}
			if len(ended) != 1 || !errors.Is(ended[0], c.want) || !errors.Is(asked.Ended(), c.want) {
				t.Fatalf("%v", ended)
			}
			f.readsAsBefore()
		})
	}
}

// readsAsBefore holds when the connection that reads, and its ticks, are what
// they were, with nothing said in the station.
func (f *fixture) readsAsBefore() {
	f.t.Helper()
	status := f.state(StateConnected)
	if status.CanSend || status.Notice != "" || names(status.Accounts, true) != "WhatsApp, Signal, Telegram (Robin Vale)" {
		f.t.Fatalf("%+v", status)
	}
	states := strings.Fields(f.tokenStates())
	if states[0] != "works" || slices.Contains(states[1:], "works") {
		f.t.Fatal(states)
	}
	if len(f.stand.Sent()) != 0 {
		f.t.Fatal("something was sent")
	}
}

func TestAskToSend_GivenUpOrLate(t *testing.T) {
	for name, c := range map[string]struct {
		do   func(*fixture, *SendApproval)
		want error
	}{
		"the card gave it up": {func(_ *fixture, a *SendApproval) { a.GiveUp() }, ErrGivenUp},
		"nobody pressed": {func(f *fixture, _ *SendApproval) {
			f.now = func() time.Time { return time.Now().Add(approvalWindow + time.Second) }
		}, ErrNoAnswer},
		"another Send asked": {func(f *fixture, _ *SendApproval) { f.ask(new([]error)) }, ErrGivenUp},
		"the station asked and was cancelled": {func(f *fixture, _ *SendApproval) {
			if _, err := f.Connect(context.Background(), robin, callback); err != nil {
				f.t.Fatal(err)
			}
			f.state(StateWaiting)
			f.Cancel(robin)
		}, ErrGivenUp},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connectAndChoose()
			var ended []error
			asked := f.ask(&ended)
			late := f.answer(asked.Page, true)
			c.do(f, asked)
			if err := asked.Ended(); !errors.Is(err, c.want) {
				t.Fatal(err)
			}
			if _, err := f.deliver(late); !errors.Is(err, ErrNoRequest) || len(ended) != 0 {
				t.Fatalf("%v %v", err, ended)
			}
			f.now = time.Now
			f.readsAsBefore()
		})
	}
}

func TestSend_CertainlyNotSent(t *testing.T) {
	danaID := "!" + standin.ChatMark + "-dana-kim:standin.test"
	change := func(change func(*standin.Chat)) func(*fixture) {
		return func(f *fixture) { f.stand.ChangeChat(danaID, change) }
	}
	for name, c := range map[string]struct {
		do   func(*fixture)
		text string
		want error
	}{
		"empty":            {text: " \n", want: ErrEmptyText},
		"closed":           {do: func(f *fixture) { f.server.Close() }, want: ErrClosed},
		"account unticked": {do: func(f *fixture) { f.choose("Signal") }, want: ErrNotChosen},
		"disconnected":     {do: func(f *fixture) { _ = f.Disconnect(context.Background(), robin) }, want: ErrNotConnected},
		"token over":       {do: func(f *fixture) { f.stand.EndTokens() }, want: ErrTokenRefused},
		"vault locked":     {do: func(f *fixture) { f.store = lockedStore{f.store} }, want: vault.ErrVaultLocked},
		"chat gone":        {do: change(func(c *standin.Chat) { c.Gone = true }), want: ErrChatGone},
		"now a group":      {do: change(func(c *standin.Chat) { c.Type, c.With = "group", []string{"Dana Kim", "Omar Reyes"} }), want: ErrChatChanged},
		"another account":  {do: change(func(c *standin.Chat) { c.Account = "local-signal_ba_robin" }), want: ErrChatChanged},
		"takes nothing":    {do: change(func(c *standin.Chat) { c.ReadOnly = true }), want: ErrChatReadOnly},
		"too long":         {do: change(func(c *standin.Chat) { c.MaxText = 3 }), want: TooLongError{Max: 3}},
		"refused":          {do: func(f *fixture) { f.stand.Set(func(b *standin.Beeper) { b.RefuseSend = true }) }, want: ErrChatGone},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connectAndChoose()
			f.allowSending()
			dana := f.dana()
			if c.do != nil {
				c.do(f)
			}
			text := c.text
			if text == "" {
				text = "hello"
			}
			if _, err := f.sendTo(dana, text); !errors.Is(err, c.want) {
				t.Fatal(err)
			}
			if sent := f.stand.Sent(); len(sent) != 0 {
				t.Fatalf("%+v", sent)
			}
		})
	}
}

func TestSend_NotClaimedIsNotSent(t *testing.T) {
	f := newFixture(t)
	f.connectAndChoose()
	f.allowSending()
	if _, err := f.Send(context.Background(), robin, f.dana(), "hello", func() error { return errors.New("disk full") }); !errors.Is(err, ErrNotClaimed) {
		t.Fatal(err)
	}
	if len(f.stand.Writes()) != 0 {
		t.Fatal(f.stand.Writes())
	}
}

// After the request left, only Beeper's own no is a no.
func TestSend_WhatAnAnswerProves(t *testing.T) {
	const no = `{"code":"X","message":"no"}`
	for name, c := range map[string]struct {
		status int
		body   string
		want   error
	}{
		"401":              {401, no, ErrTokenRefused},
		"403":              {403, no, ErrNoLongerSends},
		"404":              {404, no, ErrChatGone},
		"429":              {429, no, ErrRefused},
		"400":              {400, no, ErrRefused},
		"400 from a proxy": {400, "<h1>Bad</h1>", ErrUnclear},
		"408":              {408, no, ErrUnclear},
		"409":              {409, no, ErrUnclear},
		"302":              {302, "", ErrUnclear},
		"500":              {500, no, ErrUnclear},
		"nonsense":         {200, "hello", ErrUnclear},
		"no pending ID":    {200, `{"chatID":"!c"}`, ErrUnclear},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connectAndChoose()
			f.allowSending()
			dana := f.dana()
			posts := 0
			f.stand.Set(func(b *standin.Beeper) {
				b.AnswerSend = func(w http.ResponseWriter) {
					posts++
					w.WriteHeader(c.status)
					_, _ = w.Write([]byte(c.body))
				}
			})
			if _, err := f.sendTo(dana, "hello"); !errors.Is(err, c.want) || posts != 1 {
				t.Fatalf("%v after %d posts", err, posts)
			}
			if c.want == ErrNoLongerSends && f.MaySend(context.Background(), robin) {
				t.Fatal("the next Send has to ask again")
			}
			if c.want == ErrTokenRefused {
				f.state(StateReconnect)
			}
		})
	}
}

func TestSend_LateAnswerIsUnclear(t *testing.T) {
	f := newFixture(t)
	f.connectAndChoose()
	f.allowSending()
	dana := f.dana()
	f.client.requestTimeout = 300 * time.Millisecond
	f.stand.Set(func(b *standin.Beeper) { b.LateSend = true })
	if _, err := f.sendTo(dana, "hello"); !errors.Is(err, ErrUnclear) {
		t.Fatal(err)
	}
	if len(f.stand.Writes()) != 1 {
		t.Fatal(f.stand.Writes())
	}
}

func TestSend_WhatTheAppSaysAfterwards(t *testing.T) {
	f := newFixture(t)
	f.connectAndChoose()
	f.allowSending()
	dana := f.dana()
	f.client.lookWindow = 50 * time.Millisecond
	for status, want := range map[string]error{"SUCCESS": nil, "PENDING": nil, "": nil, "FAIL_RETRIABLE": ErrUndelivered, "FAIL_PERMANENT": ErrUndelivered} {
		f.stand.Set(func(b *standin.Beeper) { b.SendStatus = status })
		if moved, err := f.sendTo(dana, "hello"); moved || !errors.Is(err, want) {
			t.Errorf("%q: %v", status, err)
		}
	}
	f.stand.Set(func(b *standin.Beeper) { b.SendStatus, b.SendsTo = "SUCCESS", "!elsewhere" })
	if moved, err := f.sendTo(dana, "hello"); !moved || err != nil {
		t.Fatal(moved, err)
	}
}

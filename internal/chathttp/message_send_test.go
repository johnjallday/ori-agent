package chathttp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// sendFixture is a message card over the real connection service and a stand-in
// Beeper, as the server wires them.
type sendFixture struct {
	*messageFixture
	stand   *standin.Beeper
	close   func()
	service *beeper.Service
	answers strings.Builder // everything the card's route ever answered
}

const callbackURL = "http://localhost:8765/api/contacts/callback"

func newSendFixture(t *testing.T) *sendFixture {
	t.Helper()
	f := &sendFixture{messageFixture: newMessageFixture(t), stand: standin.New()}
	server := httptest.NewServer(f.stand.Handler())
	t.Cleanup(server.Close)
	f.close = server.Close
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(beeper.EnvStandInPort, port)
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	f.service = beeper.NewService(beeper.NewClient(beeper.Resolve()), store, vault.NewKeyring(store, vault.NewMemorySecretStore()))
	f.h.SetMessageSender(f.service)
	f.connect(t)
	var keys []string
	for _, account := range f.service.Status(t.Context(), "robin").Accounts {
		if !strings.Contains(account.Name, "Vale Studio") {
			keys = append(keys, account.Key)
		}
	}
	if err := f.service.Choose(t.Context(), "robin", keys); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *sendFixture) connect(t *testing.T) {
	t.Helper()
	page, err := f.service.Connect(t.Context(), "robin", callbackURL)
	if err != nil {
		t.Fatal(err)
	}
	if notice, err := f.deliver(f.page(t, page, true)); notice != "" || err != nil {
		t.Fatal(notice, err)
	}
}

// page is the person's press on Beeper's page; its answer is not delivered yet.
func (f *sendFixture) page(t *testing.T, address string, allow bool) url.Values {
	t.Helper()
	back, err := f.stand.Answer(address, allow)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(back)
	if err != nil {
		t.Fatal(err)
	}
	return parsed.Query()
}

func (f *sendFixture) deliver(answer url.Values) (beeper.Notice, error) {
	return f.service.Finish(context.Background(), "robin", answer.Get("state"), answer.Get("code"), answer.Get("error"))
}

func (f *sendFixture) danas(t *testing.T) *session.WriteCard {
	t.Helper()
	found, err := f.service.FindPeople(t.Context(), "robin", "Dana")
	if err != nil {
		t.Fatal(err)
	}
	return f.card(t, found.People...)
}

func keyOf(t *testing.T, card *session.WriteCard, name string) string {
	t.Helper()
	for _, person := range card.Message().People {
		if person.Name == name {
			return person.Key
		}
	}
	t.Fatal("not on the card: " + name)
	return ""
}

type sendReply struct {
	Card *session.WriteCard `json:"write_card"`
	Page string             `json:"approval_url"`
	code int
}

func (f *sendFixture) put(t *testing.T, body map[string]any) sendReply {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8765/api/chat/write-card", bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Session-ID", f.sid)
	rec := httptest.NewRecorder()
	f.h.WriteCardHandler(rec, req)
	out := sendReply{code: rec.Code}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Error(err)
	}
	f.answers.WriteString(rec.Body.String())
	return out
}

func (f *sendFixture) press(t *testing.T, card *session.WriteCard, name, text string) sendReply {
	t.Helper()
	return f.put(t, map[string]any{"id": card.ID, "choice": "send", "person": keyOf(t, card, name), "text": text})
}

func (f *sendFixture) look(t *testing.T, card *session.WriteCard) sendReply {
	t.Helper()
	return f.put(t, map[string]any{"id": card.ID, "choice": "status"})
}

// is checks the card as answered and as saved.
func (f *sendFixture) is(t *testing.T, card *session.WriteCard, state, line string) *session.MessageCard {
	t.Helper()
	shown := f.look(t, card).Card
	saved := f.saved(t, card.ID)
	if shown.State != saved.State || shown.Message().Line != saved.Message().Line {
		t.Fatalf("shown %q %q, saved %q %q", shown.State, shown.Message().Line, saved.State, saved.Message().Line)
	}
	if saved.State != state || !strings.Contains(saved.Message().Line, line) || (line == "") != (saved.Message().Line == "") {
		t.Fatalf("%s: %q, want %s: %q", saved.State, saved.Message().Line, state, line)
	}
	return saved.Message()
}

func (f *sendFixture) sent(t *testing.T, want ...string) {
	t.Helper()
	var got []string
	for _, message := range f.stand.Sent() {
		got = append(got, message.Title+": "+message.Text)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("sent %q, want %q", got, want)
	}
	if writes := f.stand.Writes(); len(writes) != len(want) {
		t.Fatalf("writes %v", writes)
	}
}

// allowed gets the connection that may send, by way of one card.
func (f *sendFixture) allowed(t *testing.T) {
	t.Helper()
	asked, err := f.service.AskToSend(t.Context(), "robin", callbackURL, func(context.Context, error) {})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.deliver(f.page(t, asked.Page, true)); err != nil {
		t.Fatal(err)
	}
}

func TestSendPress_AsksOnceAndSendsThatMessage(t *testing.T) {
	logs := captureLogs(t)
	f := newSendFixture(t)
	card := f.danas(t)
	if !card.Message().AsksBeeper {
		t.Fatal("the page has to open a tab with this press")
	}
	first := f.press(t, card, "Dana Kim", "Ten minutes late, sorry!")
	if first.Page == "" || first.Card.State != "Waiting" || !first.Card.Message().Asking {
		t.Fatalf("%+v", first.Card)
	}
	f.sent(t)
	// Another press, even with other words, changes nothing now; a reload gets
	// the page's address again.
	again := f.press(t, card, "Dana Okafor", "other words")
	if again.Page != first.Page || again.Card.Message().Text != "Ten minutes late, sorry!" || f.look(t, card).Page != first.Page {
		t.Fatalf("%+v", again)
	}
	answer := f.page(t, first.Page, true)
	if notice, err := f.deliver(answer); notice != beeper.NoticeSend || err != nil {
		t.Fatal(notice, err)
	}
	f.is(t, card, session.MessageSent, "Sent to Dana Kim on WhatsApp.")
	f.sent(t, "Dana Kim: Ten minutes late, sorry!")
	if line := f.transcript(t, card.ID); line != "Ori's card: the message was sent." {
		t.Fatal(line)
	}

	// Over: a press, a repeated answer and Cancel send nothing and change nothing.
	f.press(t, card, "Dana Kim", "Ten minutes late, sorry!")
	_, _ = f.deliver(answer)
	f.put(t, map[string]any{"id": card.ID, "choice": "decline"})
	f.is(t, card, session.MessageSent, "Sent to Dana Kim on WhatsApp.")

	// Later messages do not ask.
	next := f.danas(t)
	if next.Message().AsksBeeper {
		t.Fatal("it may send already")
	}
	if done := f.press(t, next, "Dana Okafor", "Hello"); done.Page != "" || done.Card.State != session.MessageSent {
		t.Fatalf("%+v", done)
	}
	f.sent(t, "Dana Kim: Ten minutes late, sorry!", "Dana Okafor: Hello")

	// Nothing of Beeper's is anywhere in Ori.
	messages, err := f.h.sessionStore.GetMessages(t.Context(), f.sid)
	if err != nil {
		t.Fatal(err)
	}
	saved, _ := json.Marshal(messages)
	raw, _ := json.Marshal([]*session.WriteCard{f.saved(t, card.ID), f.saved(t, next.ID)})
	kept := string(saved) + string(raw) + f.answers.String() + logs()
	secrets := []string{standin.PreviewMark, standin.ChatMark, "local-whatsapp", "standin-pending", "555 01", "5550199"}
	for _, token := range f.stand.Tokens() {
		secrets = append(secrets, token.Value)
	}
	for _, secret := range secrets {
		if strings.Contains(kept, secret) {
			t.Errorf("Ori holds %q", secret)
		}
	}
	if strings.Contains(logs(), "minutes late") {
		t.Error("a log line holds the message")
	}
}

func captureLogs(t *testing.T) func() string {
	t.Helper()
	var mu sync.Mutex
	var all bytes.Buffer
	before := log.Writer()
	log.SetOutput(writerFunc(func(data []byte) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		return all.Write(data)
	}))
	t.Cleanup(func() { log.SetOutput(before) })
	return func() string { mu.Lock(); defer mu.Unlock(); return all.String() }
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(data []byte) (int, error) { return f(data) }

var _ io.Writer = writerFunc(nil)

func TestSendPress_ConcurrentPressesSendOnce(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	body, _ := json.Marshal(map[string]any{"id": card.ID, "choice": "send", "person": keyOf(t, card, "Dana Kim"), "text": "Hi"})
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			req := httptest.NewRequest(http.MethodPost, "http://localhost:8765/", bytes.NewReader(body))
			req.Header.Set("X-Session-ID", f.sid)
			f.h.WriteCardHandler(httptest.NewRecorder(), req)
		})
	}
	all.Wait()
	f.sent(t, "Dana Kim: Hi")
}

func TestSendPress_NoYesOnBeepersPage(t *testing.T) {
	for name, c := range map[string]struct {
		setUp func(*sendFixture)
		allow bool
		line  string
	}{
		"no":           {line: "You said no in Beeper. Not sent."},
		"only reading": {setUp: func(f *sendFixture) { f.stand.Set(func(b *standin.Beeper) { b.GiveOnly = "read" }) }, allow: true, line: "exactly reading and sending"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newSendFixture(t)
			if c.setUp != nil {
				c.setUp(f)
			}
			card := f.danas(t)
			asked := f.press(t, card, "Dana Kim", "Changed words")
			if _, err := f.deliver(f.page(t, asked.Page, c.allow)); err != nil {
				t.Fatal(err)
			}
			message := f.is(t, card, "Waiting", c.line)
			if message.Text != "Changed words" || message.Person != keyOf(t, card, "Dana Kim") || message.Asking || !message.AsksBeeper {
				t.Fatalf("%+v", message)
			}
			f.sent(t)
		})
	}
}

// The answer from Beeper's page can only let go the card that still waits for it.
func TestSendPress_LateAnswerForAClosedCard(t *testing.T) {
	for name, c := range map[string]struct {
		end         func(*testing.T, *sendFixture, *session.WriteCard)
		state, line string
	}{
		"cancelled": {func(t *testing.T, f *sendFixture, card *session.WriteCard) {
			f.put(t, map[string]any{"id": card.ID, "choice": "decline"})
		}, session.MessageNotSent, "Not sent."},
		"withdrawn": {func(t *testing.T, f *sendFixture, _ *session.WriteCard) { f.h.DismissHQCard(t.Context(), f.sid) }, "Not run", ""},
		"another hire": {func(_ *testing.T, f *sendFixture, _ *session.WriteCard) {
			f.valid = agenthttp.ErrMessageOwnerChanged
		}, "Expired", ""},
		"unreadable just now": {func(_ *testing.T, f *sendFixture, _ *session.WriteCard) {
			f.valid = context.DeadlineExceeded
		}, "Waiting", "Ori could not check this conversation. Not sent."},
		"the station asked": {func(t *testing.T, f *sendFixture, _ *session.WriteCard) {
			if _, err := f.service.Connect(t.Context(), "robin", callbackURL); err != nil {
				t.Fatal(err)
			}
		}, "Waiting", "Another request to Beeper took over. Not sent."},
	} {
		t.Run(name, func(t *testing.T) {
			f := newSendFixture(t)
			card := f.danas(t)
			late := f.page(t, f.press(t, card, "Dana Kim", "Hi").Page, true)
			c.end(t, f, card)
			_, _ = f.deliver(late)
			f.is(t, card, c.state, c.line)
			f.sent(t)
		})
	}
}

func TestSendPress_RefusedByOri(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	kim := keyOf(t, card, "Dana Kim")
	other := f.stand.Tokens()[0].Client
	for name, body := range map[string]map[string]any{
		"nobody picked":  {"text": "Hi"},
		"made-up person": {"text": "Hi", "person": other},
		"Beeper's ID":    {"text": "Hi", "person": "!" + standin.ChatMark + "-group:standin.test"},
		"no words":       {"text": " \n ", "person": kim},
		"too long":       {"text": strings.Repeat("é", beeper.MaxText+1), "person": kim},
	} {
		body["id"], body["choice"] = card.ID, "send"
		if out := f.put(t, body); out.code != http.StatusBadRequest {
			t.Errorf("%s: %d", name, out.code)
		}
	}
	f.is(t, card, "Waiting", "")
	f.sent(t)
}

func TestSendPress_NotSentKeepsTheCardOpen(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	danaID := "!" + standin.ChatMark + "-dana-kim:standin.test"
	fails := func(line, fix string) {
		t.Helper()
		f.press(t, card, "Dana Kim", "Hi there")
		message := f.is(t, card, "Waiting", line)
		if message.Text != "Hi there" || message.Fix != fix {
			t.Fatalf("%+v", message)
		}
		f.sent(t)
	}
	f.stand.ChangeChat(danaID, func(c *standin.Chat) { c.Gone = true })
	fails("This chat is no longer in Beeper. Not sent.", "")
	f.stand.ChangeChat(danaID, func(c *standin.Chat) { c.Gone, c.MaxText = false, 5 })
	fails("at most 5 characters. Not sent.", "")
	f.stand.ChangeChat(danaID, func(c *standin.Chat) { c.MaxText = 0 })
	f.stand.EndTokens()
	card = f.danasAfterReconnect(t, card)
	if !card.Message().AsksBeeper {
		t.Fatal("a reconnect only reads, so this Send asks")
	}
	done := f.press(t, card, "Dana Kim", "Hi there")
	if _, err := f.deliver(f.page(t, done.Page, true)); err != nil {
		t.Fatal(err)
	}
	f.is(t, card, session.MessageSent, "Sent to Dana Kim on WhatsApp.")
	f.sent(t, "Dana Kim: Hi there")
}

// danasAfterReconnect shows the way back from a connection that ran out.
func (f *sendFixture) danasAfterReconnect(t *testing.T, card *session.WriteCard) *session.WriteCard {
	t.Helper()
	f.press(t, card, "Dana Kim", "Hi there")
	if message := f.is(t, card, "Waiting", "Reconnect Beeper in the Contacts station"); message.Fix != session.MessageFixStation {
		t.Fatalf("%+v", message)
	}
	f.connect(t)
	return f.look(t, card).Card
}

func TestSendPress_BeeperClosed(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	f.close()
	f.press(t, card, "Dana Kim", "Hi there")
	if message := f.is(t, card, "Waiting", "Beeper isn’t open. Not sent."); message.Fix != session.MessageFixOpen || message.Text != "Hi there" {
		t.Fatalf("%+v", message)
	}
	if line := f.transcript(t, card.ID); line != "Ori's card: the message was not sent." {
		t.Fatal(line)
	}
}

// Whenever Ori cannot know, the card is over and nothing sends it again.
func TestSendPress_CouldNotTell(t *testing.T) {
	for name, c := range map[string]struct {
		set  func(*standin.Beeper)
		line string
	}{
		"broken answer": {func(b *standin.Beeper) { b.BrokenSend = true }, session.MessageUnclear},
		"not delivered": {func(b *standin.Beeper) { b.SendStatus = "FAIL_PERMANENT" }, "says it was not delivered. Look in Beeper."},
	} {
		t.Run(name, func(t *testing.T) {
			f := newSendFixture(t)
			f.allowed(t)
			f.stand.Set(c.set)
			card := f.danas(t)
			f.press(t, card, "Dana Kim", "Hi")
			f.is(t, card, session.MessageUnknown, c.line)
			f.press(t, card, "Dana Kim", "Hi")
			f.sent(t, "Dana Kim: Hi")
			if line := f.transcript(t, card.ID); !strings.Contains(line, "could not tell") {
				t.Fatal(line)
			}
		})
	}
}

// The claim is in the saved conversation before the request leaves.
func TestSendPress_SavedAsRunningBeforeItLeaves(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	var during *session.WriteCard
	f.stand.Set(func(b *standin.Beeper) {
		b.AnswerSend = func(w http.ResponseWriter) {
			during = f.saved(t, card.ID)
			_, _ = w.Write([]byte(`{"chatID":"!moved","pendingMessageID":"p"}`))
		}
	})
	f.press(t, card, "Dana Kim", "Hi")
	if during == nil || during.State != "Running" {
		t.Fatalf("%+v", during)
	}
	// Beeper put it in another chat, so the card does not name the app.
	f.is(t, card, session.MessageSent, "Sent to Dana Kim.")
}

func TestSendPress_NoConnectionService(t *testing.T) {
	f := newMessageFixture(t)
	card := f.card(t, beeper.Person{Name: "Dana Kim", App: "WhatsApp"})
	out, code := f.post(t, "/api/chat/write-card", f.sid, map[string]any{"id": card.ID, "choice": "send"})
	if code != 200 || out.Card.State != "Waiting" || !strings.Contains(out.Card.Message().Line, "Not sent.") {
		t.Fatalf("%d %+v", code, out.Card)
	}
}

var _ agenthttp.MessageCardBroker = (*Handler)(nil)

// A press counts although its tab closed, and a failed look at Ori's own
// records keeps the words on the card.
func TestSendPress_OwnerCheckFails(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	card := f.danas(t)
	f.valid = context.DeadlineExceeded
	f.press(t, card, "Dana Kim", "Changed words")
	if message := f.is(t, card, "Waiting", "Ori could not check"); message.Text != "Changed words" {
		t.Fatalf("%+v", message)
	}
	f.sent(t)
	f.valid = nil
	f.waitingCardOwner(t).Valid = func(ctx context.Context) error { return ctx.Err() }
	body, _ := json.Marshal(map[string]any{"id": card.ID, "choice": "send"})
	gone, cancel := context.WithCancel(t.Context())
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8765/api/chat/write-card", bytes.NewReader(body)).WithContext(gone)
	p := f.h.waitingCard(f.sid)
	p.mu.Lock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.h.answerMessage(httptest.NewRecorder(), req, p, cardAnswer{ID: card.ID, Choice: "send"})
	}()
	cancel()
	<-done
	p.mu.Unlock()
	f.is(t, card, session.MessageSent, "Sent to Dana Kim on WhatsApp.")
	f.sent(t, "Dana Kim: Changed words")
}

func (f *sendFixture) waitingCardOwner(t *testing.T) *agenthttp.MessageCardOwner {
	t.Helper()
	p := f.h.waitingCard(f.sid)
	if p == nil {
		t.Fatal("no card waits")
	}
	return &p.message.owner
}

// losesEnds is a conversation store that cannot save how a message ended.
type losesEnds struct {
	session.HybridStore
	session.WriteCardStore
	broken bool
}

func (s *losesEnds) SaveWriteCard(ctx context.Context, card session.WriteCard, create bool) error {
	if s.broken && card.State != "Waiting" && card.State != "Running" {
		return context.DeadlineExceeded
	}
	return s.WriteCardStore.SaveWriteCard(ctx, card, create)
}

// The end of a message that could not be saved is still shown, and is saved at
// the next look.
func TestSendPress_EndNotSaved(t *testing.T) {
	f := newSendFixture(t)
	f.allowed(t)
	store := &losesEnds{HybridStore: f.h.sessionStore, WriteCardStore: f.h.sessionStore.(session.WriteCardStore), broken: true}
	f.h.sessionStore = store
	card := f.danas(t)
	f.press(t, card, "Dana Kim", "Hi")
	if shown := f.look(t, card).Card; shown.State != session.MessageSent {
		t.Fatal(shown.State)
	}
	if saved := f.saved(t, card.ID); saved.State != "Running" {
		t.Fatal(saved.State)
	}
	f.press(t, card, "Dana Kim", "Hi")
	store.broken = false
	f.look(t, card)
	f.is(t, card, session.MessageSent, "Sent to Dana Kim on WhatsApp.")
	if f.h.waitingCard(f.sid) != nil {
		t.Fatal("the ended card is still held")
	}
	f.sent(t, "Dana Kim: Hi")
}

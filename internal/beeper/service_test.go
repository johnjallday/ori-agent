package beeper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

const (
	robin    = "robin"
	callback = "http://localhost:8765/api/contacts/callback"
)

// fixture is a service over a stand-in Beeper and a real vault store whose
// secrets are in memory.
type fixture struct {
	*Service
	t      *testing.T
	stand  *standin.Beeper
	server *httptest.Server
	vaults *vault.Store
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	stand := standin.New()
	server := httptest.NewServer(stand.Handler())
	t.Cleanup(server.Close)
	service := NewService(NewClient(targetOf(t, server)), store, vault.NewKeyring(store, vault.NewMemorySecretStore()))
	return &fixture{Service: service, t: t, stand: stand, server: server, vaults: store}
}

func (f *fixture) state(want State) Status {
	f.t.Helper()
	status := f.Status(context.Background(), robin)
	if status.State != want {
		f.t.Fatalf("state %q, want %q (%+v)", status.State, want, status)
	}
	return status
}

// press is Connect Beeper, then Approve or Deny on Beeper's page. It returns
// the query Beeper sends back, not yet delivered.
func (f *fixture) press(allow bool) url.Values {
	f.t.Helper()
	page, err := f.Connect(context.Background(), robin, callback)
	if err != nil {
		f.t.Fatal(err)
	}
	return f.answer(page, allow)
}

func (f *fixture) answer(page string, allow bool) url.Values {
	f.t.Helper()
	back, err := f.stand.Answer(page, allow)
	if err != nil {
		f.t.Fatal(err)
	}
	address, err := url.Parse(back)
	if err != nil {
		f.t.Fatal(err)
	}
	return address.Query()
}

func (f *fixture) deliver(answer url.Values) (Notice, error) {
	return f.Finish(context.Background(), robin, answer.Get("state"), answer.Get("code"), answer.Get("error"))
}

func (f *fixture) connect() {
	f.t.Helper()
	if notice, err := f.deliver(f.press(true)); notice != "" || err != nil {
		f.t.Fatalf("connect: %q %v", notice, err)
	}
}

func (f *fixture) choose(names ...string) {
	f.t.Helper()
	var keys []string
	for _, account := range f.Status(context.Background(), robin).Accounts {
		if slices.Contains(names, account.Name) {
			keys = append(keys, account.Key)
		}
	}
	if err := f.Choose(context.Background(), robin, keys); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) tokenStates() string {
	var states []string
	for _, token := range f.stand.Tokens() {
		states = append(states, token.State())
	}
	return strings.Join(states, " ")
}

func (f *fixture) holdsNothing() {
	f.t.Helper()
	if _, found, err := f.vaults.ReadBeeperLogin(context.Background(), robin); found || err != nil {
		f.t.Fatalf("a login is kept: found %v, %v", found, err)
	}
}

func names(accounts []Account, chosen bool) string {
	var out []string
	for _, account := range accounts {
		if !chosen || account.Chosen {
			out = append(out, account.Name)
		}
	}
	return strings.Join(out, ", ")
}

func TestService_ConnectAndChoose(t *testing.T) {
	f := newFixture(t)
	f.state(StateConnect)
	if registered := slices.Contains(f.stand.Requests(), "POST /oauth/register"); registered {
		t.Fatal("a status read registered a client")
	}

	page, err := f.Connect(context.Background(), robin, callback)
	if err != nil {
		t.Fatal(err)
	}
	asked, err := url.Parse(page)
	if err != nil {
		t.Fatal(err)
	}
	query := asked.Query()
	if query.Get("scope") != "read" || query.Get("code_challenge_method") != "S256" || query.Get("redirect_uri") != callback ||
		query.Get("state") == "" || "http://"+asked.Host != f.server.URL {
		t.Fatalf("approval page %s", page)
	}
	f.state(StateWaiting)
	if notice, err := f.deliver(f.answer(page, true)); notice != "" || err != nil {
		t.Fatalf("%q %v", notice, err)
	}

	status := f.state(StateChoose)
	if got := names(status.Accounts, false); got != "WhatsApp, Signal, Telegram (Robin Vale), Telegram (Vale Studio), Instagram" {
		t.Fatalf("accounts %s", got)
	}
	if status.Accounts[4].Problem == "" || status.Accounts[0].Problem != "" {
		t.Fatalf("a broken link must be marked: %+v", status.Accounts)
	}
	if status.EndsAt == nil || time.Until(*status.EndsAt) < 29*24*time.Hour {
		t.Fatalf("ends at %v", status.EndsAt)
	}

	if err := f.Choose(context.Background(), robin, []string{"no-such-key"}); !errors.Is(err, ErrNoChoice) {
		t.Fatalf("nothing ticked: %v", err)
	}
	f.choose("WhatsApp", "Telegram (Vale Studio)")
	status = f.state(StateConnected)
	if got := names(status.Accounts, true); got != "WhatsApp, Telegram (Vale Studio)" {
		t.Fatalf("chosen %s", got)
	}

	login, _, err := f.vaults.ReadBeeperLogin(context.Background(), robin)
	if err != nil || login.Scope != "read" || login.Address != f.server.URL {
		t.Fatalf("stored scope %q, address %q, %v", login.Scope, login.Address, err)
	}
	stored, _ := json.Marshal(login.Accounts)
	shown, _ := json.Marshal(status)
	if strings.Contains(string(stored)+string(shown), "555 01") {
		t.Fatalf("a phone number was taken: %s %s", stored, shown)
	}
	for _, secret := range []string{login.Token, login.ClientID, "local-whatsapp"} {
		if strings.Contains(string(shown), secret) {
			t.Fatalf("the page is told %q", secret)
		}
	}
	if other := f.Status(context.Background(), "someone-else"); other.State != StateConnect {
		t.Fatalf("another person sees %+v", other)
	}
	for _, request := range f.stand.Requests() {
		if request == "POST /oauth/authorize/callback" || strings.Contains(request, "/v1/chats") {
			t.Fatalf("Ori sent %s", request)
		}
	}
}

func TestService_WaysAConnectionIsNotKept(t *testing.T) {
	for name, tc := range map[string]struct {
		setUp  func(f *fixture)
		allow  bool
		want   Notice
		tokens string
	}{
		"refused on Beeper's page": {allow: false, want: NoticeRefused},
		"more than reading":        {setUp: func(f *fixture) { f.stand.GiveWrite = true }, allow: true, want: NoticeTooMuch, tokens: "revoked"},
		"no vault": {setUp: func(f *fixture) {
			f.keyring = vault.NewKeyring(f.vaults, nil)
		}, allow: true, want: NoticeNotKept, tokens: "revoked"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			if tc.setUp != nil {
				tc.setUp(f)
			}
			if notice, err := f.deliver(f.press(tc.allow)); notice != tc.want || err != nil {
				t.Fatalf("%q %v, want %q", notice, err, tc.want)
			}
			f.holdsNothing()
			if status := f.state(StateConnect); status.Notice != tc.want {
				t.Fatalf("notice %q", status.Notice)
			}
			if got := f.tokenStates(); got != tc.tokens {
				t.Fatalf("tokens %q, want %q", got, tc.tokens)
			}
		})
	}
}

func TestTokenFacts_ReadOnly(t *testing.T) {
	for scope, want := range map[string]bool{"read": true, " read ": true, "": false, "write": false, "read write": false, "read,write": false, "READ": false} {
		if got := (tokenFacts{Scope: scope}).exactly(scopeRead); got != want {
			t.Errorf("%q: %v", scope, got)
		}
	}
}

func TestService_AnswersThatChangeNothing(t *testing.T) {
	f := newFixture(t)
	nothing := func(answer url.Values) {
		t.Helper()
		if _, err := f.deliver(answer); !errors.Is(err, ErrNoRequest) {
			t.Fatalf("got %v", err)
		}
		f.holdsNothing()
	}
	nothing(url.Values{"state": {""}, "code": {"made-up"}})

	first := f.press(true)
	second := f.press(true) // a second press or a second tab
	nothing(first)
	nothing(url.Values{"state": {"made-up"}, "code": {second.Get("code")}})
	f.state(StateWaiting)

	f.Cancel(robin)
	nothing(second)
	f.state(StateConnect)

	late := f.press(true)
	f.now = func() time.Time { return time.Now().Add(approvalWindow) }
	if status := f.state(StateConnect); status.Notice != NoticeTimedOut {
		t.Fatalf("notice %q", status.Notice)
	}
	nothing(late)
	if len(f.stand.Tokens()) != 0 {
		t.Fatalf("tokens %s", f.tokenStates())
	}
	f.now = time.Now

	good := f.press(true)
	if notice, err := f.deliver(good); notice != "" || err != nil {
		t.Fatalf("%q %v", notice, err)
	}
	if _, err := f.deliver(good); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("the same answer twice: %v", err)
	}
	f.state(StateChoose)
}

// slowKeyring lets a test act between the token's arrival and its saving.
type slowKeyring struct {
	Keyring
	before func()
}

func (k slowKeyring) EnsureVault(ctx context.Context, name string) (string, error) {
	k.before()
	return k.Keyring.EnsureVault(ctx, name)
}

func TestService_GivenUpWhileTheTokenArrives(t *testing.T) {
	f := newFixture(t)
	f.keyring = slowKeyring{f.keyring, func() { f.Cancel(robin) }}
	if _, err := f.deliver(f.press(true)); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("got %v", err)
	}
	f.holdsNothing()
	if got := f.tokenStates(); got != "revoked" {
		t.Fatalf("tokens %q", got)
	}
	if status := f.state(StateConnect); status.Notice != "" {
		t.Fatalf("notice %q", status.Notice)
	}
}

func (f *fixture) asked(request string) int {
	count := 0
	for _, got := range f.stand.Requests() {
		if got == request {
			count++
		}
	}
	return count
}

func TestService_ReconnectBringsTheChoiceBack(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.choose("WhatsApp", "Signal")

	f.stand.EndTokens()
	if status := f.state(StateReconnect); names(status.Accounts, true) != "WhatsApp, Signal" || !status.Connected {
		t.Fatalf("%+v", status)
	}
	tried := f.asked("GET /v1/accounts")
	f.state(StateReconnect)
	if f.asked("GET /v1/accounts") != tried {
		t.Fatal("a refused token was tried again")
	}

	// A refusal on Beeper's page leaves what was there.
	if notice, err := f.deliver(f.press(false)); notice != NoticeRefused || err != nil {
		t.Fatalf("%q %v", notice, err)
	}
	if status := f.state(StateReconnect); status.Notice != NoticeRefused || names(status.Accounts, true) != "WhatsApp, Signal" {
		t.Fatalf("%+v", status)
	}

	f.stand.Link("local-signal_ba_robin", false)
	f.connect()
	for range 2 { // said until the person does something, not only once
		status := f.state(StateConnected)
		if names(status.Accounts, true) != "WhatsApp" || strings.Join(status.Dropped, " ") != "Signal" {
			t.Fatalf("%+v", status)
		}
	}
	f.stand.Link("local-signal_ba_robin", true)
	if status := f.state(StateConnected); names(status.Accounts, true) != "WhatsApp" {
		t.Fatalf("a dropped account came back: %+v", status)
	}
	f.choose("WhatsApp", "Signal")
	if status := f.state(StateConnected); status.Dropped != nil || names(status.Accounts, true) != "WhatsApp, Signal" {
		t.Fatalf("%+v", status)
	}

	// Without a reconnect, a chosen account that is gone is marked, not dropped.
	f.stand.Link("local-signal_ba_robin", false)
	status := f.state(StateConnected)
	if last := status.Accounts[len(status.Accounts)-1]; last.Name != "Signal" || last.Problem != problemGone || !last.Chosen {
		t.Fatalf("%+v", status)
	}
}

func TestService_AnEndDateThatPassedNeedsNoRequest(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.choose("WhatsApp")
	before := len(f.stand.Requests())
	f.now = func() time.Time { return time.Now().Add(31 * 24 * time.Hour) }
	f.state(StateReconnect)
	if len(f.stand.Requests()) != before {
		t.Fatal("an ended token was sent")
	}
}

func TestService_AReconnectRevokesTheOldToken(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.connect()
	if got := f.tokenStates(); got != "revoked works" {
		t.Fatalf("tokens %q", got)
	}
}

func TestService_ClosedAndNonsenseWhileConnected(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.choose("WhatsApp")
	f.stand.Set(func(b *standin.Beeper) { b.Nonsense = true })
	f.state(StateUnexpected)
	f.server.Close()
	if status := f.state(StateClosed); !status.Connected || names(status.Accounts, true) != "WhatsApp" {
		t.Fatalf("%+v", status)
	}
	if login, found, err := f.vaults.ReadBeeperLogin(context.Background(), robin); !found || err != nil || login.Refused {
		t.Fatalf("found %v, refused %v, %v", found, login.Refused, err)
	}
}

func TestService_VaultLocked(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.choose("WhatsApp")
	vaults, err := f.vaults.ListVaults(context.Background())
	if err != nil || len(vaults) != 1 {
		t.Fatalf("%v %v", vaults, err)
	}
	if err := f.vaults.Lock(context.Background(), vaults[0].ID); err != nil {
		t.Fatal(err)
	}
	before := len(f.stand.Requests())
	f.state(StateLocked)
	if _, err := f.Connect(context.Background(), robin, callback); !errors.Is(err, vault.ErrVaultLocked) {
		t.Fatalf("connect while locked: %v", err)
	}
	if len(f.stand.Requests()) != before {
		t.Fatal("asked Beeper although the vault is locked")
	}
	if err := f.Unlock(context.Background(), robin); err != nil {
		t.Fatal(err)
	}
	f.state(StateConnected)

	if err := f.vaults.Lock(context.Background(), vaults[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := f.Disconnect(context.Background(), robin); err != nil {
		t.Fatal(err)
	}
	if status := f.state(StateConnect); !status.Unrevoked {
		t.Fatalf("%+v", status)
	}
}

func TestService_Disconnect(t *testing.T) {
	for name, tc := range map[string]struct {
		setUp  func(f *fixture)
		state  State
		lost   bool
		tokens string
	}{
		"revoked":            {setUp: func(*fixture) {}, state: StateConnect, tokens: "revoked"},
		"Beeper closed":      {setUp: func(f *fixture) { f.server.Close() }, state: StateClosed, lost: true, tokens: "works"},
		"revocation refused": {setUp: func(f *fixture) { f.stand.NoRevoke = true }, state: StateConnect, lost: true, tokens: "works"},
		"already ran out": {setUp: func(f *fixture) {
			f.stand.EndTokens()
			f.state(StateReconnect)
			f.stand.Set(func(b *standin.Beeper) { b.NoRevoke = true })
		}, state: StateConnect, tokens: "ended"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.connect()
			f.choose("WhatsApp")
			tc.setUp(f)
			if err := f.Disconnect(context.Background(), robin); err != nil {
				t.Fatal(err)
			}
			f.holdsNothing()
			if status := f.state(tc.state); status.Unrevoked != tc.lost || status.Notice != "" || status.Connected || len(status.Accounts) != 0 {
				t.Fatalf("%+v", status)
			}
			if got := f.tokenStates(); got != tc.tokens {
				t.Fatalf("tokens %q, want %q", got, tc.tokens)
			}
		})
	}
}

func TestService_DisconnectGivesUpAWaitingRequest(t *testing.T) {
	f := newFixture(t)
	f.connect()
	late := f.press(true)
	if err := f.Disconnect(context.Background(), robin); err != nil {
		t.Fatal(err)
	}
	if _, err := f.deliver(late); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("got %v", err)
	}
	f.holdsNothing()
}

// slowStore lets a test act at the moment a login has been saved.
type slowStore struct {
	Store
	after func()
}

func (s *slowStore) SaveBeeperLogin(ctx context.Context, vaultID, userID string, login vault.BeeperLogin) error {
	err := s.Store.SaveBeeperLogin(ctx, vaultID, userID, login)
	if after := s.after; after != nil {
		s.after = nil
		after()
	}
	return err
}

func TestService_GivenUpWhileTheLoginIsSaved(t *testing.T) {
	f := newFixture(t)
	store := &slowStore{Store: f.store}
	f.store = store
	cancel := func() { f.Cancel(robin) }

	store.after = cancel
	if _, err := f.deliver(f.press(true)); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("got %v", err)
	}
	f.holdsNothing()

	// During a reconnect, the connection from before comes back.
	f.connect()
	f.choose("WhatsApp")
	store.after = cancel
	if _, err := f.deliver(f.press(true)); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("got %v", err)
	}
	if status := f.state(StateConnected); names(status.Accounts, true) != "WhatsApp" {
		t.Fatalf("%+v", status)
	}
	if got := f.tokenStates(); got != "revoked works revoked" {
		t.Fatalf("tokens %q", got)
	}
}

func TestService_ATokenBeeperWouldNotRevokeIsNamed(t *testing.T) {
	f := newFixture(t)
	f.stand.Set(func(b *standin.Beeper) { b.GiveWrite, b.NoRevoke = true, true })
	if notice, err := f.deliver(f.press(true)); notice != NoticeTooMuch || err != nil {
		t.Fatalf("%q %v", notice, err)
	}
	f.holdsNothing()
	if status := f.state(StateConnect); !status.Unrevoked || status.Notice != NoticeTooMuch {
		t.Fatalf("%+v", status)
	}
	f.stand.Set(func(b *standin.Beeper) { b.GiveWrite = false })
	f.connect()
	if status := f.state(StateChoose); status.Unrevoked {
		t.Fatal("a new press must clear it")
	}
	f.connect() // the token before this one could not be revoked
	if status := f.state(StateChoose); !status.Unrevoked {
		t.Fatalf("%+v", status)
	}
}

func TestService_EveryAppUnlinkedBeforeAReconnect(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.choose("WhatsApp")
	f.stand.EndTokens()
	f.stand.Link("", false)
	f.connect()
	if status := f.state(StateChoose); len(status.Accounts) != 0 || strings.Join(status.Dropped, " ") != "WhatsApp" {
		t.Fatalf("%+v", status)
	}
}

func TestService_NoAppsLinked(t *testing.T) {
	f := newFixture(t)
	f.connect()
	f.stand.Link("", false)
	if status := f.state(StateChoose); len(status.Accounts) != 0 {
		t.Fatalf("%+v", status)
	}
}

func TestNameAccounts(t *testing.T) {
	account := func(id, app, kind, fullName, username string) reportedAccount {
		var a reportedAccount
		a.AccountID, a.Network, a.Bridge.Type, a.User.FullName, a.User.Username = id, app, kind, fullName, username
		return a
	}
	listed := []reportedAccount{
		account("1", "WhatsApp", "local-whatsapp", "+1 555 010 0000", "robin"),
		account("2", "WhatsApp", "local-whatsapp", "robin@vale.test", "+1 555 010 0001"),
		account("3", "WhatsApp", "local-whatsapp", "", ""),
		account("4", "", "local-signal", "Robin Vale", ""),
		account("5", "", "", "", ""),
		account("6", "Matrix\n\x00"+strings.Repeat("x", 100), "", "", ""),
		account("", "Nameless", "", "", ""),
	}
	var got []string
	for _, found := range nameAccounts(listed) {
		got = append(got, found.name)
	}
	want := []string{"WhatsApp (robin)", "WhatsApp", "WhatsApp 2", "Signal", "Unknown app"}
	if len(got) != 6 || !slices.Equal(got[:5], want) || len([]rune(got[5])) > 61 || strings.ContainsAny(got[5], "\n\x00") {
		t.Fatalf("%q", got)
	}
}

func TestErrorsHoldNoToken(t *testing.T) {
	f := newFixture(t)
	f.connect()
	login, _, err := f.vaults.ReadBeeperLogin(context.Background(), robin)
	if err != nil {
		t.Fatal(err)
	}
	f.stand.Set(func(b *standin.Beeper) { b.NoRevoke = true })
	refused := f.client.revoke(context.Background(), login.ClientID, credentialOf(login))
	f.server.Close()
	closed := f.client.revoke(context.Background(), login.ClientID, credentialOf(login))
	if refused == nil || closed == nil || strings.Contains(fmt.Sprintf("%v %+v", refused, closed), login.Token) {
		t.Fatal("a failed revocation must be an error that holds no token")
	}
}

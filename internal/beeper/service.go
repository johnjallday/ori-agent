package beeper

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/vault"
)

const (
	// vaultName is the display name of the vault Ori opens by itself, should a
	// Beeper connection be the first thing kept in it.
	vaultName = "Ori sign-ins"

	// approvalWindow is how long Ori waits for the press on Beeper's page.
	approvalWindow = 5 * time.Minute
)

// State is what the station shows.
type State string

// The station's states. Each has its own words on the page.
const (
	StateConnect    State = "connect"    // Beeper answers, nothing is connected
	StateWaiting    State = "waiting"    // the press on Beeper's page is awaited
	StateChoose     State = "choose"     // connected, no account ticked yet
	StateConnected  State = "connected"  // connected, accounts chosen
	StateReconnect  State = "reconnect"  // the token ended or Beeper refuses it
	StateClosed     State = "closed"     // nothing answers
	StateSlow       State = "slow"       // no answer in time
	StateUnexpected State = "unexpected" // an answer Ori does not understand
	StateLocked     State = "locked"     // the vault with the connection is locked
	StateUnreadable State = "unreadable" // the connection could not be read
)

// Notice is how the last request to connect ended, when it did not connect.
type Notice string

// The ways a request ends without a connection.
const (
	NoticeRefused  Notice = "refused"    // Deny on Beeper's page
	NoticeTimedOut Notice = "timed_out"  // no press in time
	NoticeTooMuch  Notice = "too_much"   // Beeper gave more than reading
	NoticeNotKept  Notice = "not_kept"   // the vault could not take the token
	NoticeFailed   Notice = "incomplete" // Beeper did not finish the sign-in

	// NoticeSend is an answer to a Send press. Its card says how it went; the
	// station never shows it.
	NoticeSend Notice = "send"
)

// Account is one app as the station shows it. Key stands for Beeper's own ID,
// which the page never sees.
type Account struct {
	Key     string `json:"key"`
	Name    string `json:"name"`
	Problem string `json:"problem,omitempty"`
	Chosen  bool   `json:"chosen"`
}

// Status is everything the station's page is told.
type Status struct {
	State State `json:"state"`
	// Connected is true while Ori holds a connection, whether or not it works.
	Connected bool `json:"connected"`
	// CanSend is true when the connection may also send, on a press on a card.
	CanSend bool `json:"can_send,omitempty"`
	// Accounts are the apps Beeper lists, or only the chosen ones when Beeper
	// could not be asked.
	Accounts []Account  `json:"accounts,omitempty"`
	EndsAt   *time.Time `json:"ends_at,omitempty"`
	Notice   Notice     `json:"notice,omitempty"`
	// Unrevoked is true when Beeper did not confirm the end of a token that Ori
	// no longer holds, so Beeper may still list it.
	Unrevoked bool `json:"unrevoked,omitempty"`
	// Dropped names the chosen accounts that were gone after a reconnect.
	Dropped []string `json:"dropped,omitempty"`
	// List is the Contacts list in numbers, as last read; nil before that.
	List *ListSummary `json:"list,omitempty"`
}

// Refusals of a press, each with its own words on the page.
var (
	ErrNoRequest = errors.New("beeper: no request is waiting for this answer")
	ErrReplaced  = errors.New("beeper: a newer request took over")
	ErrNoChoice  = errors.New("beeper: choose at least one account")
)

// Store keeps a person's connection.
type Store interface {
	ReadBeeperLogin(ctx context.Context, userID string) (vault.BeeperLogin, bool, error)
	SaveBeeperLogin(ctx context.Context, vaultID, userID string, login vault.BeeperLogin) error
	UpdateBeeperLogin(ctx context.Context, userID string, change func(login *vault.BeeperLogin) bool) error
	// DeleteBeeperLogin forgets the connection and what is kept beside it.
	DeleteBeeperLogin(ctx context.Context, userID string) error
	ReadContactChanges(ctx context.Context, userID string) (vault.ContactChanges, error)
	UpdateContactChanges(ctx context.Context, userID string, change func(changes *vault.ContactChanges) bool) error
	ReadBeeperPeople(ctx context.Context, userID string) (vault.BeeperPeople, error)
	UpdateBeeperPeople(ctx context.Context, userID string, change func(people *vault.BeeperPeople) bool) error
}

// Keyring opens the vault Ori opens by itself.
type Keyring interface {
	EnsureVault(ctx context.Context, name string) (string, error)
	UnlockRemembered(ctx context.Context) error
}

// Service is a person's connection to Beeper. The connection is in the vault;
// a request that waits for approval is only in memory.
type Service struct {
	client  *Client
	store   Store
	keyring Keyring
	now     func() time.Time

	// writing is held while a connection is saved, changed or removed.
	writing sync.Mutex

	mu      sync.Mutex
	persons map[string]*person
}

type person struct {
	// round goes up with every press that gives up what was under way, so a
	// late answer to an earlier round changes nothing.
	round     int
	waiting   *approvalRequest
	finishing *approvalRequest // its answer came and is being worked through
	notice    Notice
	dropped   []string
	unrevoked bool

	connections int        // goes up with every Disconnect; see connectionOf
	counting    sync.Mutex // held while the suggestion for Keep close is made
	notCounted  time.Time  // when Beeper last did not let Ori count
}

type approvalRequest struct {
	scope string
	// then and ended belong to a Send press (AskToSend); then is nil for the
	// station's own request.
	then  func(context.Context, error)
	ended error

	state       string
	verifier    string
	clientID    string
	redirectURI string
	deadline    time.Time
}

// station is true for a request the station made and shows.
func (r *approvalRequest) station() bool { return r != nil && r.then == nil }

// NewService returns the connection service. store and keyring may be nil when
// Ori has no vault; then nothing can be connected.
func NewService(client *Client, store Store, keyring Keyring) *Service {
	return &Service{client: client, store: store, keyring: keyring, now: time.Now, persons: map[string]*person{}}
}

// Client is the client the service talks through.
func (s *Service) Client() *Client { return s.client }

// person returns userID's entry. s.mu is held.
func (s *Service) person(userID string) *person {
	p := s.persons[userID]
	if p == nil {
		p = &person{}
		s.persons[userID] = p
	}
	return p
}

// Status says what the station shows. It registers nothing, opens nothing and
// starts no request.
func (s *Service) Status(ctx context.Context, userID string) Status {
	s.mu.Lock()
	p := s.person(userID)
	s.expire(p)
	waiting, notice := p.waiting.station() || p.finishing.station(), p.notice
	s.mu.Unlock()
	if waiting {
		return Status{State: StateWaiting}
	}
	status := s.connection(ctx, userID)
	status.Notice = notice
	s.mu.Lock()
	defer s.mu.Unlock()
	status.Dropped, status.Unrevoked = slices.Clone(p.dropped), p.unrevoked
	return status
}

// expire gives up a request nobody answered in time. s.mu is held.
func (s *Service) expire(p *person) {
	if p.waiting != nil && !s.now().Before(p.waiting.deadline) {
		if p.waiting.station() {
			p.notice = NoticeTimedOut
		}
		p.waiting.ended = ErrNoAnswer
		p.waiting = nil
	}
}

func (s *Service) connection(ctx context.Context, userID string) (status Status) {
	login, found, err := s.read(ctx, userID)
	switch {
	case errors.Is(err, vault.ErrVaultLocked):
		return Status{State: StateLocked, Connected: true}
	case err != nil:
		return Status{State: StateUnreadable, Connected: found}
	case !found:
		if err := s.client.Open(ctx); err != nil {
			return Status{State: awayState(err)}
		}
		return Status{State: StateConnect}
	}
	defer func() { // last, for the accounts as they are by then
		if kept, err := s.store.ReadBeeperPeople(ctx, userID); err == nil {
			status.List = summaryOf(kept, appsOf(login), s.now())
		}
	}()
	status = Status{Connected: true, CanSend: maySend(login), Accounts: storedAccounts(login)}
	if !login.EndsAt.IsZero() {
		status.EndsAt = &login.EndsAt
	}
	if !s.usable(login) {
		status.State = StateReconnect
		return status
	}
	listed, err := s.client.accounts(ctx, credentialOf(login))
	if errors.Is(err, ErrTokenRefused) {
		s.markRefused(ctx, userID, login.Token)
		status.State = StateReconnect
		return status
	}
	if err != nil {
		status.State = awayState(err)
		return status
	}
	if login.Recheck {
		login.Accounts = s.recheck(ctx, userID, login, listed)
	}
	status.Accounts = shownAccounts(login, listed)
	status.State = StateConnected
	if len(login.Accounts) == 0 {
		status.State = StateChoose
	}
	return status
}

func awayState(err error) State {
	switch {
	case errors.Is(err, ErrClosed):
		return StateClosed
	case errors.Is(err, ErrSlow):
		return StateSlow
	default:
		return StateUnexpected
	}
}

// ProblemOf is the state that explains err, in the station's own words; empty
// without one. StateUnreadable is a failure of Ori's own records.
func ProblemOf(err error) State {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, vault.ErrVaultLocked):
		return StateLocked
	case errors.Is(err, ErrTokenRefused):
		return StateReconnect
	case errors.Is(err, ErrNotConnected):
		return StateConnect
	case errors.Is(err, ErrNoAccounts):
		return StateChoose
	case errors.Is(err, ErrClosed), errors.Is(err, ErrSlow), errors.Is(err, ErrUnexpected), errors.Is(err, ErrNotCounted):
		return awayState(err)
	default:
		return StateUnreadable
	}
}

func (s *Service) read(ctx context.Context, userID string) (vault.BeeperLogin, bool, error) {
	if s.store == nil {
		return vault.BeeperLogin{}, false, nil
	}
	return s.store.ReadBeeperLogin(ctx, userID)
}

// usable is false for a token that is not worth sending: it ended, Beeper
// refused it before, or another address issued it.
func (s *Service) usable(login vault.BeeperLogin) bool {
	return !s.over(login) && login.Address == s.client.target.Address()
}

// over is true for a token that ended or that Beeper refused.
func (s *Service) over(login vault.BeeperLogin) bool {
	return login.Refused || (!login.EndsAt.IsZero() && !s.now().Before(login.EndsAt))
}

func credentialOf(login vault.BeeperLogin) Credential {
	return Credential{Address: login.Address, Token: login.Token}
}

// markRefused remembers that Beeper refused a token, so it is not tried again.
// A newer token that was saved meanwhile is left alone.
func (s *Service) markRefused(ctx context.Context, userID, token string) {
	s.writing.Lock()
	defer s.writing.Unlock()
	_ = s.store.UpdateBeeperLogin(ctx, userID, func(login *vault.BeeperLogin) bool {
		if login.Token != token {
			return false
		}
		login.Refused = true
		return true
	})
}

// recheck drops the chosen accounts that Beeper no longer lists after a
// reconnect, remembers their names for the station, and returns the rest.
func (s *Service) recheck(ctx context.Context, userID string, login vault.BeeperLogin, listed []foundAccount) []vault.BeeperAccount {
	var kept []vault.BeeperAccount
	var dropped []string
	for _, account := range login.Accounts {
		if slices.ContainsFunc(listed, func(found foundAccount) bool { return found.id == account.ID }) {
			kept = append(kept, account)
		} else {
			dropped = append(dropped, account.Name)
		}
	}
	s.writing.Lock()
	defer s.writing.Unlock()
	done := false
	err := s.store.UpdateBeeperLogin(ctx, userID, func(current *vault.BeeperLogin) bool {
		if current.Token != login.Token || !current.Recheck {
			return false // another read did this, or the person chose again
		}
		current.Accounts, current.Recheck, done = kept, false, true
		return true
	})
	if err != nil || !done {
		return login.Accounts
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.person(userID).dropped = dropped
	return kept
}

func accountKey(id string) string {
	sum := sha256.Sum256([]byte("beeper-account:" + id))
	return hex.EncodeToString(sum[:8])
}

func storedAccounts(login vault.BeeperLogin) []Account {
	var out []Account
	for _, account := range login.Accounts {
		out = append(out, Account{Key: accountKey(account.ID), Name: account.Name, Chosen: true})
	}
	return out
}

// shownAccounts is Beeper's list with the person's ticks, then the chosen
// accounts Beeper does not list now.
func shownAccounts(login vault.BeeperLogin, listed []foundAccount) []Account {
	chosen := map[string]bool{}
	for _, account := range login.Accounts {
		chosen[account.ID] = true
	}
	out := make([]Account, 0, len(listed))
	for _, account := range listed {
		out = append(out, Account{Key: accountKey(account.id), Name: account.name, Problem: account.problem, Chosen: chosen[account.id]})
	}
	for _, account := range login.Accounts {
		if !slices.ContainsFunc(listed, func(found foundAccount) bool { return found.id == account.ID }) {
			out = append(out, Account{Key: accountKey(account.ID), Name: account.Name, Problem: problemGone, Chosen: true})
		}
	}
	return out
}

// Connect starts a request and returns the address of Beeper's page for it.
// Any request still waiting is given up. Ori registers itself anew each time:
// Beeper's documentation does not say how long it keeps a registration, and
// one it forgot would end on an error page that Ori never hears of.
func (s *Service) Connect(ctx context.Context, userID, redirectURI string) (string, error) {
	if _, _, err := s.read(ctx, userID); err != nil {
		return "", err
	}
	s.mu.Lock()
	p := s.person(userID)
	round := giveUp(p)
	s.mu.Unlock()

	return s.ask(ctx, p, round, redirectURI, &approvalRequest{scope: scopeRead})
}

// ask registers Ori for one request, makes it the one that waits, and returns
// the address of Beeper's page for it.
func (s *Service) ask(ctx context.Context, p *person, round int, redirectURI string, next *approvalRequest) (string, error) {
	clientID, err := s.client.register(ctx, redirectURI, next.scope)
	if err != nil {
		return "", err
	}
	next.state, next.verifier = randomText(), randomText()
	next.clientID, next.redirectURI, next.deadline = clientID, redirectURI, s.now().Add(approvalWindow)
	s.mu.Lock()
	defer s.mu.Unlock()
	if p.round != round {
		return "", ErrReplaced
	}
	p.waiting = next
	return s.client.approvalPage(next), nil
}

// begin ends whatever was under way and returns the new round. s.mu is held.
func begin(p *person) int {
	for _, request := range []*approvalRequest{p.waiting, p.finishing} {
		if request != nil {
			request.ended = ErrGivenUp
		}
	}
	p.round++
	p.waiting, p.finishing = nil, nil
	return p.round
}

// giveUp is begin for a press in the station, which also clears what the
// station said about the last one. s.mu is held.
func giveUp(p *person) int {
	p.notice, p.dropped, p.unrevoked = "", nil, false
	return begin(p)
}

// Cancel gives up the request that waits for approval.
func (s *Service) Cancel(userID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	giveUp(s.person(userID))
}

// Finish takes the one answer to the waiting request. An answer to anything
// else is ErrNoRequest and changes nothing. A nil error with a Notice is a
// request that ended without a connection.
func (s *Service) Finish(ctx context.Context, userID, state, code, refusal string) (Notice, error) {
	s.mu.Lock()
	p := s.person(userID)
	s.expire(p)
	asked := p.waiting
	if asked == nil || subtle.ConstantTimeCompare([]byte(state), []byte(asked.state)) != 1 {
		s.mu.Unlock()
		return "", ErrNoRequest
	}
	p.waiting, p.finishing = nil, asked
	round := p.round
	s.mu.Unlock()

	// The code is spent below, so this goes on when the tab is closed. Each
	// request to Beeper has a limit of its own. The whole has none: opening the
	// vault may wait for the person, and a token must still be revoked after.
	ctx = context.WithoutCancel(ctx)
	var notice Notice
	kept := false
	switch {
	case refusal == "access_denied":
		notice = NoticeRefused
	case refusal != "" || code == "":
		notice = NoticeFailed
	default:
		notice, kept = s.keep(ctx, userID, p, round, asked, code)
	}

	if !kept {
		s.mu.Lock()
		if p.round != round {
			s.mu.Unlock()
			return "", ErrNoRequest
		}
		p.finishing, asked.ended = nil, endOf(notice)
		if asked.station() {
			p.notice = notice
		}
		s.mu.Unlock()
	}
	if asked.station() {
		return notice, nil
	}
	asked.then(ctx, endOf(notice))
	return NoticeSend, nil
}

// revokeLost ends a token that Ori does not hold any more, and remembers it for
// the station when Beeper did not confirm.
func (s *Service) revokeLost(ctx context.Context, p *person, clientID string, credential Credential) {
	if s.client.revoke(ctx, clientID, credential) == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p.unrevoked = true
}

// keep trades the code for a token and stores it. Every way out that does not
// store the token revokes it. kept is true when the connection was made.
func (s *Service) keep(ctx context.Context, userID string, p *person, round int, asked *approvalRequest, code string) (notice Notice, kept bool) {
	credential, err := s.client.exchange(ctx, asked.clientID, asked.redirectURI, code, asked.verifier)
	if err != nil {
		return NoticeFailed, false
	}
	discard := func(notice Notice) (Notice, bool) {
		s.revokeLost(ctx, p, asked.clientID, credential)
		return notice, false
	}
	// What Beeper says the token may do, not what Ori asked for.
	facts, err := s.client.tokenFacts(ctx, credential)
	if err != nil {
		return discard(NoticeFailed)
	}
	if !facts.exactly(asked.scope) {
		return discard(NoticeTooMuch)
	}

	if s.keyring == nil || s.store == nil {
		return discard(NoticeNotKept)
	}
	// Before the lock: macOS may ask the person about the Keychain here.
	vaultID, err := s.keyring.EnsureVault(ctx, vaultName)
	if err != nil {
		return discard(NoticeNotKept)
	}

	s.writing.Lock()
	defer s.writing.Unlock()
	previous, had, err := s.store.ReadBeeperLogin(ctx, userID)
	if err != nil {
		return discard(NoticeNotKept)
	}
	login := vault.BeeperLogin{
		Address: credential.Address, Token: credential.Token, ClientID: asked.clientID,
		Scope: facts.Scope, EndsAt: facts.EndsAt,
		Accounts: previous.Accounts, Recheck: len(previous.Accounts) > 0,
	}
	if err := s.store.SaveBeeperLogin(ctx, vaultID, userID, login); err != nil {
		return discard(NoticeNotKept)
	}
	// The connection is made here, in one step with the last look at whether
	// the person gave the request up. If they did, what was there comes back.
	s.mu.Lock()
	givenUp := p.round != round
	if !givenUp {
		p.finishing, p.notice = nil, ""
	}
	s.mu.Unlock()
	if givenUp {
		if had {
			err = s.store.SaveBeeperLogin(ctx, vaultID, userID, previous)
		} else {
			err = s.store.DeleteBeeperLogin(ctx, userID)
		}
		if err != nil {
			logger.Warn("Could not undo a Beeper connection that was given up", logger.Fields{"error": err.Error()})
		}
		return discard("")
	}
	if had && s.usable(previous) {
		s.revokeLost(ctx, p, previous.ClientID, credentialOf(previous))
	}
	return "", true
}

// Choose keeps which accounts Ori may read. keys come from Status.
func (s *Service) Choose(ctx context.Context, userID string, keys []string) error {
	login, found, err := s.read(ctx, userID)
	if err != nil {
		return err
	}
	if !found || !s.usable(login) {
		return ErrTokenRefused
	}
	listed, err := s.client.accounts(ctx, credentialOf(login))
	if errors.Is(err, ErrTokenRefused) {
		s.markRefused(ctx, userID, login.Token)
	}
	if err != nil {
		return err
	}
	var chosen []vault.BeeperAccount
	for _, account := range listed {
		if slices.Contains(keys, accountKey(account.id)) {
			chosen = append(chosen, vault.BeeperAccount{ID: account.id, Name: account.name})
		}
	}
	// A ticked account that Beeper does not list just now stays ticked.
	for _, account := range login.Accounts {
		listedNow := slices.ContainsFunc(listed, func(found foundAccount) bool { return found.id == account.ID })
		if !listedNow && slices.Contains(keys, accountKey(account.ID)) {
			chosen = append(chosen, account)
		}
	}
	if len(chosen) == 0 {
		return ErrNoChoice
	}
	s.writing.Lock()
	defer s.writing.Unlock()
	replaced := false
	err = s.store.UpdateBeeperLogin(ctx, userID, func(current *vault.BeeperLogin) bool {
		replaced = current.Token != login.Token
		current.Accounts, current.Recheck = chosen, false
		return !replaced
	})
	if err == nil && replaced {
		return ErrReplaced
	}
	if err == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.person(userID).dropped = nil
		s.person(userID).notCounted = time.Time{} // other people to count
	}
	return err
}

// Unlock opens the vault Ori opens by itself, on the person's press: macOS may
// ask them about the Keychain.
func (s *Service) Unlock(ctx context.Context, userID string) error {
	if s.keyring != nil {
		if err := s.keyring.UnlockRemembered(ctx); err != nil {
			return err
		}
	}
	_, _, err := s.read(ctx, userID)
	return err
}

// Disconnect ends the token at Beeper and forgets it and the choice. It always
// forgets; when Beeper did not confirm, the station says so.
func (s *Service) Disconnect(ctx context.Context, userID string) error {
	s.mu.Lock()
	p := s.person(userID)
	round := giveUp(p)
	s.mu.Unlock()
	if s.store == nil {
		return nil
	}
	ctx = context.WithoutCancel(ctx)

	s.writing.Lock()
	defer s.writing.Unlock()
	login, found, err := s.store.ReadBeeperLogin(ctx, userID)
	confirmed := err == nil && !found
	if err == nil && found {
		confirmed = s.client.revoke(ctx, login.ClientID, credentialOf(login)) == nil || s.over(login)
	}
	s.mu.Lock()
	p.connections++
	p.notCounted = time.Time{}
	s.mu.Unlock()
	if err := s.store.DeleteBeeperLogin(ctx, userID); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !confirmed && p.round == round {
		p.unrevoked = true
	}
	return nil
}

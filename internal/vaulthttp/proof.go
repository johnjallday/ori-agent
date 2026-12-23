package vaulthttp

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// Ori has no login, so with a vault unlocked every program that reaches the
// port could ask for its contents. A correct vault password therefore gives the
// browser that sent it a proof, and a vault's contents are answered only to a
// request that carries the proof for that vault.
//
// The proof travels as a cookie, because attached pictures and files load
// through <img src> and plain links, which cannot send a header. It is random,
// means nothing by itself, and is good only while this process remembers it:
// Lock forgets it, and so does a restart. It is also over once it has not been
// used for the idle time. That ends the proof and nothing else: the vault stays
// open for Ori's own work.

// proofCookiePath keeps the cookie on the vault routes. A plugin surface's
// sandboxed POST is refused when it carries any cookie, and nothing else in Ori
// has a use for the proof.
const proofCookiePath = "/api/vault"

// What a browser may do with a vault's contents, as status and the vault list
// tell it.
const (
	contentsGranted  = "granted"  // this browser typed the password
	contentsPassword = "password" // it has to type the password first
	contentsNever    = "never"    // Ori opens this vault itself and shows it to nobody
)

// endedIdle is why a browser that had a proof has to type the password again.
const endedIdle = "idle"

// Codes of the two refusals. Pages tell them apart by code, never by message.
const (
	codeProofRequired    = "vault_password_needed"
	codeContentsWithheld = "vault_contents_withheld"
)

// maxIdledProofs is how many proofs that ran out are remembered for a vault,
// only to say why its password is asked for again.
const maxIdledProofs = 32

type proofKey [sha256.Size]byte

// proofStore remembers which proofs are good, by hash and by vault.
type proofStore struct {
	mu sync.Mutex
	// proofs says when each good proof was last used.
	proofs map[string]map[proofKey]time.Time
	// idled holds the proofs that ran out, oldest first.
	idled map[string][]proofKey
	// idle is how long a proof lasts without use. Zero is for ever.
	idle time.Duration
	now  func() time.Time
	// clock counts locks. A password checked before a lock must not yield a
	// proof after it, so issue compares the count its caller read first.
	clock    uint64
	endedAt  map[string]uint64
	allEnded uint64
}

func newProofStore() *proofStore {
	return &proofStore{
		proofs:  map[string]map[proofKey]time.Time{},
		idled:   map[string][]proofKey{},
		idle:    config.DefaultVaultIdleTime,
		now:     time.Now,
		endedAt: map[string]uint64{},
	}
}

// setIdle changes the idle time of every proof, the ones already given too. A
// proof that ran out under the old time stays over under a longer one.
func (p *proofStore) setIdle(idle time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sweep()
	p.idle = max(idle, 0)
	p.sweep()
}

// sweep ends every proof whose idle time has passed. The caller holds mu.
func (p *proofStore) sweep() {
	if p.idle == 0 {
		return
	}
	now := p.now()
	for vaultID, proofs := range p.proofs {
		for key, used := range proofs {
			if unusedFor(now, used) < p.idle {
				continue
			}
			delete(proofs, key)
			idled := append(p.idled[vaultID], key)
			p.idled[vaultID] = idled[max(0, len(idled)-maxIdledProofs):]
		}
	}
}

// unusedFor takes the longer answer of two clocks: the one that never jumps
// stands still while a Mac sleeps, and the one on the wall can be set back.
func unusedFor(now, used time.Time) time.Duration {
	return max(now.Sub(used), now.Round(0).Sub(used.Round(0)))
}

// mark is read before a password is checked and handed to issue afterwards.
func (p *proofStore) mark() uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.clock
}

// issue returns a new proof for the vault, or "" when the vault was locked
// after mark.
func (p *proofStore) issue(vaultID string, mark uint64) string {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return ""
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	p.mu.Lock()
	defer p.mu.Unlock()
	if vaultID == "" || p.allEnded > mark || p.endedAt[vaultID] > mark {
		return ""
	}
	p.sweep()
	if p.proofs[vaultID] == nil {
		p.proofs[vaultID] = map[proofKey]time.Time{}
	}
	p.proofs[vaultID][sha256.Sum256([]byte(token))] = p.now()
	return token
}

// look says whether a proof is good and, if not, whether it is one that ran
// out. Looking is not use: a page asks what it may show with nobody there.
func (p *proofStore) look(vaultID, token string) (good, idled bool) {
	key := sha256.Sum256([]byte(token))
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sweep()
	_, good = p.proofs[vaultID][key]
	return good, slices.Contains(p.idled[vaultID], key)
}

// use starts the idle time again for a proof that is still good.
func (p *proofStore) use(vaultID, token string) {
	key := sha256.Sum256([]byte(token))
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sweep()
	if _, good := p.proofs[vaultID][key]; good {
		p.proofs[vaultID][key] = p.now()
	}
}

// drop forgets one proof.
func (p *proofStore) drop(vaultID, token string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.proofs[vaultID], sha256.Sum256([]byte(token)))
}

// end forgets every proof for a vault, or for all vaults when vaultID is "". It
// has the shape of a vault lock observer.
func (p *proofStore) end(vaultID string) {
	vaultID = strings.TrimSpace(vaultID)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.clock++
	if vaultID == "" {
		p.proofs = map[string]map[proofKey]time.Time{}
		p.idled = map[string][]proofKey{}
		p.allEnded = p.clock
		return
	}
	delete(p.proofs, vaultID)
	delete(p.idled, vaultID)
	p.endedAt[vaultID] = p.clock
}

// proofCookieName names one server and one vault. Cookies ignore the port, and
// a person keeps several Oris open on localhost, so the port is in the name:
// otherwise one server's proof would replace another's.
func proofCookieName(r *http.Request, vaultID string) string {
	_, port, err := net.SplitHostPort(r.Host)
	if err != nil || strings.Trim(port, "0123456789") != "" {
		port = ""
	}
	sum := sha256.Sum256([]byte(vaultID))
	return "ori_vault_" + port + "_" + hex.EncodeToString(sum[:8])
}

// fromOwnPage reports whether a request may use the proof its cookie holds.
// The browser says where a request came from: another port on this computer is
// the same site to SameSite, so that alone does not keep it out, and an origin
// an operator lists for CORS passes the request guard.
func fromOwnPage(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
		return true
	default:
		return false
	}
}

// heldProofs returns the good proofs a request carries, and whether it carries
// one that ran out.
func (h *Handler) heldProofs(r *http.Request, vaultID string) (held []string, idled bool) {
	if !fromOwnPage(r) {
		return nil, false
	}
	for _, cookie := range r.CookiesNamed(proofCookieName(r, vaultID)) {
		good, ranOut := h.proofs.look(vaultID, cookie.Value)
		if good {
			held = append(held, cookie.Value)
		}
		idled = idled || ranOut
	}
	return held, idled
}

// contentsState is what a request may do with a vault's contents and, when it
// has to type a password it had typed before, why.
type contentsState struct {
	Access string `json:"contents_access,omitempty"`
	Ended  string `json:"contents_ended,omitempty"`
}

// contentsAccess says what this request may do with the vault's contents.
func (h *Handler) contentsAccess(r *http.Request, vaultID string) contentsState {
	vaultID = strings.TrimSpace(vaultID)
	if h.store.OpensByItself(vaultID) {
		return contentsState{Access: contentsNever}
	}
	held, idled := h.heldProofs(r, vaultID)
	switch {
	case len(held) > 0:
		return contentsState{Access: contentsGranted}
	case idled:
		return contentsState{Access: contentsPassword, Ended: endedIdle}
	default:
		return contentsState{Access: contentsPassword}
	}
}

// used starts the idle time again. It is called once a request has read a
// vault's contents or changed the vault, and at no other time: a page asks for
// the vault list, a status and the names in a vault by itself, and would keep
// the proof alive in an open tab for ever. A request that carries no good proof
// moves no clock.
func (h *Handler) used(r *http.Request, vaultID string) {
	vaultID = strings.TrimSpace(vaultID)
	held, _ := h.heldProofs(r, vaultID)
	for _, token := range held {
		h.proofs.use(vaultID, token)
	}
}

// SetIdleTime says how long a proof lasts without use. Zero is for ever.
func (h *Handler) SetIdleTime(idle time.Duration) {
	if h != nil {
		h.proofs.setIdle(idle)
	}
}

// proveAfter gives the proof once unlock has accepted the password. A lock that
// lands while the password is checked, or right after, leaves no proof behind.
func (h *Handler) proveAfter(w http.ResponseWriter, r *http.Request, vaultID string, unlock func() error) (string, error) {
	mark := h.proofs.mark()
	if err := unlock(); err != nil {
		return "", err
	}
	return h.giveProof(w, r, vaultID, mark), nil
}

// giveProof answers a correct password. mark was read before the password was
// checked. A browser that already held a proof has it replaced.
func (h *Handler) giveProof(w http.ResponseWriter, r *http.Request, vaultID string, mark uint64) string {
	vaultID = strings.TrimSpace(vaultID)
	if h.store.OpensByItself(vaultID) {
		return contentsNever
	}
	previous, _ := h.heldProofs(r, vaultID)
	token := h.proofs.issue(vaultID, mark)
	if token == "" {
		return contentsPassword
	}
	for _, old := range previous {
		h.proofs.drop(vaultID, old)
	}
	http.SetCookie(w, proofCookie(r, vaultID, token))
	return contentsGranted
}

// proofCookie is a session cookie. Secure is set only over TLS: Safari does not
// keep a Secure or a __Host- cookie from http://localhost or http://127.0.0.1,
// which is where Ori normally runs.
func proofCookie(r *http.Request, vaultID, token string) *http.Cookie {
	return &http.Cookie{ // #nosec G124 -- see above; HttpOnly and SameSite are always set
		Name:     proofCookieName(r, vaultID),
		Value:    token,
		Path:     proofCookiePath,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   r.TLS != nil,
	}
}

// recordNameAnswer is all a caller without the proof is told about a record.
type recordNameAnswer struct {
	ID         string   `json:"id"`
	VaultID    string   `json:"vault_id"`
	Type       string   `json:"type"`
	Label      string   `json:"label"`
	FolderPath string   `json:"folder_path,omitempty"`
	Tags       []string `json:"tags,omitempty"`
}

// allowContents decides whether this request may read the contents of a record,
// and answers it when it may not. The vault checked is the one the record is
// in, not one the request names; it is returned so the caller can confirm that
// what it then read came from there.
func (h *Handler) allowContents(w http.ResponseWriter, r *http.Request, recordID, action string) (string, bool) {
	record, err := h.store.RecordName(r.Context(), recordID)
	if err != nil && !errors.Is(err, vault.ErrVaultLocked) {
		respondVaultError(w, err)
		return "", false
	}
	state := h.contentsAccess(r, record.VaultID)
	if err == nil && state.Access == contentsGranted {
		return record.VaultID, true
	}
	h.store.AuditRefusal(r.Context(), record.VaultID, action, record, refusalReason(state))
	if err != nil {
		respondVaultError(w, err)
		return "", false
	}
	respondContentsRefused(w, state, map[string]any{"record": recordNameAnswer{
		ID: record.ID, VaultID: record.VaultID, Type: record.Type,
		Label: record.Label, FolderPath: record.FolderPath, Tags: record.Tags,
	}})
	return "", false
}

func refusalReason(state contentsState) string {
	switch {
	case state.Access == contentsNever:
		return "opened_by_ori"
	case state.Ended == endedIdle:
		return "password_proof_idle"
	default:
		return "no_password_proof"
	}
}

// respondContentsRefused keeps one code for a password that was never typed and
// one that was typed too long ago: a page does the same about both, and says
// why from contents_ended.
func respondContentsRefused(w http.ResponseWriter, state contentsState, details map[string]any) {
	code, message := codeProofRequired, "Enter this vault's password in the Vaults page to see what is in it."
	switch {
	case state.Access == contentsNever:
		code, message = codeContentsWithheld, "Ori uses what is in this vault itself and does not show it."
	case state.Ended == endedIdle:
		message = "This vault has not been used here for a while, so Ori asks for its password again. Enter it in the Vaults page to see what is in it."
		if details == nil {
			details = map[string]any{}
		}
		details["contents_ended"] = state.Ended
	}
	_ = orihttp.RespondAPIError(w, http.StatusForbidden, orihttp.NewAPIError(code, message).WithDetails(details))
}

// vaultAnswer and statusAnswer add what this browser may do to what the vault
// is. A page reads contents_access to know whether Reveal has to ask.
type vaultAnswer struct {
	vault.Vault
	contentsState
}

type statusAnswer struct {
	vault.VaultStatus
	contentsState
}

func (h *Handler) statusAnswer(r *http.Request, status vault.VaultStatus) statusAnswer {
	answer := statusAnswer{VaultStatus: status}
	if status.VaultID != "" {
		answer.contentsState = h.contentsAccess(r, status.VaultID)
	}
	return answer
}

package vaulthttp

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"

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
// Lock forgets it, and so does a restart.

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

// Codes of the two refusals. Pages tell them apart by code, never by message.
const (
	codeProofRequired    = "vault_password_needed"
	codeContentsWithheld = "vault_contents_withheld"
)

type proofKey [sha256.Size]byte

// proofStore remembers which proofs are good, by hash and by vault.
type proofStore struct {
	mu     sync.Mutex
	proofs map[string]map[proofKey]struct{}
	// clock counts locks. A password checked before a lock must not yield a
	// proof after it, so issue compares the count its caller read first.
	clock    uint64
	endedAt  map[string]uint64
	allEnded uint64
}

func newProofStore() *proofStore {
	return &proofStore{proofs: map[string]map[proofKey]struct{}{}, endedAt: map[string]uint64{}}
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
	if p.proofs[vaultID] == nil {
		p.proofs[vaultID] = map[proofKey]struct{}{}
	}
	p.proofs[vaultID][sha256.Sum256([]byte(token))] = struct{}{}
	return token
}

func (p *proofStore) valid(vaultID, token string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	_, ok := p.proofs[vaultID][sha256.Sum256([]byte(token))]
	return ok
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
		p.proofs = map[string]map[proofKey]struct{}{}
		p.allEnded = p.clock
		return
	}
	delete(p.proofs, vaultID)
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

func (h *Handler) heldProofs(r *http.Request, vaultID string) []string {
	if !fromOwnPage(r) {
		return nil
	}
	var held []string
	for _, cookie := range r.CookiesNamed(proofCookieName(r, vaultID)) {
		if h.proofs.valid(vaultID, cookie.Value) {
			held = append(held, cookie.Value)
		}
	}
	return held
}

// contentsAccess says what this request may do with the vault's contents.
func (h *Handler) contentsAccess(r *http.Request, vaultID string) string {
	vaultID = strings.TrimSpace(vaultID)
	switch {
	case h.store.OpensByItself(vaultID):
		return contentsNever
	case len(h.heldProofs(r, vaultID)) > 0:
		return contentsGranted
	default:
		return contentsPassword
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
	previous := h.heldProofs(r, vaultID)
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
	access := h.contentsAccess(r, record.VaultID)
	if err == nil && access == contentsGranted {
		return record.VaultID, true
	}
	h.store.AuditRefusal(r.Context(), record.VaultID, action, record, refusalReason(access))
	if err != nil {
		respondVaultError(w, err)
		return "", false
	}
	respondContentsRefused(w, access, map[string]any{"record": recordNameAnswer{
		ID: record.ID, VaultID: record.VaultID, Type: record.Type,
		Label: record.Label, FolderPath: record.FolderPath, Tags: record.Tags,
	}})
	return "", false
}

func refusalReason(access string) string {
	if access == contentsNever {
		return "opened_by_ori"
	}
	return "no_password_proof"
}

func respondContentsRefused(w http.ResponseWriter, access string, details map[string]any) {
	code, message := codeProofRequired, "Enter this vault's password in the Vaults page to see what is in it."
	if access == contentsNever {
		code, message = codeContentsWithheld, "Ori uses what is in this vault itself and does not show it."
	}
	_ = orihttp.RespondAPIError(w, http.StatusForbidden, orihttp.NewAPIError(code, message).WithDetails(details))
}

// vaultAnswer and statusAnswer add what this browser may do to what the vault
// is. A page reads contents_access to know whether Reveal has to ask.
type vaultAnswer struct {
	vault.Vault
	ContentsAccess string `json:"contents_access"`
}

type statusAnswer struct {
	vault.VaultStatus
	ContentsAccess string `json:"contents_access,omitempty"`
}

func (h *Handler) statusAnswer(r *http.Request, status vault.VaultStatus) statusAnswer {
	answer := statusAnswer{VaultStatus: status}
	if status.VaultID != "" {
		answer.ContentsAccess = h.contentsAccess(r, status.VaultID)
	}
	return answer
}

package workspaceapp

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
)

// Overview embeds a trusted Ori document sandboxed by the server, not by a
// removable attribute in the parent. Its opaque origin cannot read the page,
// and ordinary page scripts cannot inspect its DOM. Only a same-origin iframe
// navigation receives this short-lived proof. It never travels in a URL or a
// parent message and grants no access to another workspace, Vault or provider.
func (h *Handler) frameMAC(parts ...string) string {
	mac := hmac.New(sha256.New, h.secret[:])
	_ = json.NewEncoder(mac).Encode(parts)
	return hex.EncodeToString(mac.Sum(nil))
}
func (h *Handler) viewID(owner, workspaceID, vaultID string, epoch uint64) string {
	return h.frameMAC("overview/v2", owner, workspaceID, vaultID, strconv.FormatUint(epoch, 10))
}
func loopback(r *http.Request) bool {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(peer).IsLoopback()
}
func (h *Handler) FrameProof(r *http.Request) string {
	if r.Method != "GET" || !loopback(r) || r.URL.RawQuery != "" || r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("Sec-Fetch-Mode") != "navigate" || r.Header.Get("Sec-Fetch-Dest") != "iframe" || r.Header.Get("Origin") != "" {
		return ""
	}
	owner, err := learningmissionshttp.LocalOwner(r, h.Users, false)
	if err != nil {
		return ""
	}
	id := r.PathValue("workspace")
	view := r.PathValue("view")
	if len(view) != 64 {
		return ""
	}
	ws, err := h.resolve(r.Context(), owner, id, false)
	if err != nil {
		return ""
	}
	until := strconv.FormatInt(time.Now().Add(2*time.Hour).UnixNano(), 10)
	created := strconv.FormatInt(ws.CreatedAt.UnixNano(), 10)
	return until + "." + created + "." + h.frameMAC("frame/v1", r.Host, owner, id, created, view, until)
}

// Sandboxed documents send Origin: null. That is never authority. This
// credential-free route checks the iframe proof before exposing a response;
// /api/workspace-app still requires same-origin JSON, even with a proof.
func (h *Handler) Surface(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	deny := func() { bad(w, http.StatusForbidden, "Reopen Overview to verify access.") }
	if !loopback(r) || r.Method != "POST" || r.URL.RawQuery != "" || r.Header.Get("Origin") != "null" || r.Header.Get("Sec-Fetch-Mode") != "cors" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || !strings.HasPrefix(r.Header.Get("Content-Type"), "text/plain") {
		deny()
		return
	}
	var request struct {
		Proof   string  `json:"proof"`
		Command command `json:"command"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&request) != nil || dec.Decode(new(any)) != io.EOF {
		deny()
		return
	}
	c := request.Command
	if c.Destination != "" || c.Vault == "" || !slices.Contains([]string{"start", "open", "access", "check-record", "confirm-record", "setup", "expense", "save", "delete", "complete", "tool", "calculate", "schedule", "pause", "resume", "run", "cancel", "observe", "explore", "discard", "steps", "test", "keep", "source", "portal", "replay", "reject", "import", "revoke", "reviewed", "due", "merchant", "link-charge", "package", "unpack", "rollback", "apply", "propose"}, c.Action) {
		deny()
		return
	}
	stamp, rest, _ := strings.Cut(request.Proof, ".")
	created, proof, _ := strings.Cut(rest, ".")
	until, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || time.Now().UnixNano() >= until {
		deny()
		return
	}
	owner, err := h.Users.CurrentUserID(r.Context())
	if err != nil || owner == "" {
		deny()
		return
	}
	// Authenticate before any workspace lookup or permission check.
	ctx, epoch := h.Vault.WorkspaceView(r.Context(), c.Vault)
	view := h.viewID(owner, c.Workspace, c.Vault, epoch)
	expected := h.frameMAC("frame/v1", r.Host, owner, c.Workspace, created, view, stamp)
	if !hmac.Equal([]byte(proof), []byte(expected)) {
		deny()
		return
	}
	ws, err := h.resolve(r.Context(), owner, c.Workspace, false)
	if err != nil || created != strconv.FormatInt(ws.CreatedAt.UnixNano(), 10) {
		deny()
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", "null")
	c.epoch = epoch
	c.surface = request.Proof
	h.execute(w, r.WithContext(ctx), owner, c)
}

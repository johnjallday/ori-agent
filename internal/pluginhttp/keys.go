package pluginhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/pluginkeys"
)

// Keys for plugin dashboards (plugin dashboards PRD 31, 34, 35). The user
// enters a key here, on Ori's own screens, never inside a plugin's frame. No
// answer from these endpoints carries a key, and no error repeats one.

// The stable codes the key endpoints answer with.
const (
	CodeKeyNotDeclared   = "key_not_declared"
	CodeKeyInvalid       = "key_invalid"
	CodeVaultRequired    = "vault_required"
	CodeVaultLocked      = "vault_locked"
	CodeVaultUnavailable = "vault_unavailable"
	CodeKeysUnavailable  = "keys_unavailable"
)

// maxKeyBody bounds a key request: a 4 KB key plus a vault id and JSON.
const maxKeyBody = 16 << 10

// keyCleanupTimeout bounds deleting a plugin's keys after an update or
// uninstall.
const keyCleanupTimeout = 30 * time.Second

// SetKeys installs the store of keys users give Ori for plugin dashboards.
// Without it the key endpoints answer keys_unavailable and nothing is
// deleted on uninstall.
func (h *Handler) SetKeys(keys *pluginkeys.Store) {
	h.keysMu.Lock()
	h.keys = keys
	h.keysMu.Unlock()
}

func (h *Handler) keyStore() *pluginkeys.Store {
	h.keysMu.RLock()
	defer h.keysMu.RUnlock()
	return h.keys
}

// DeclaredKeys returns a plugin's declared keys with their labels, in
// manifest order.
func DeclaredKeys(installed plugin.InstalledPlugin) []pluginkeys.Declared {
	if installed.WorkspaceSurfaces == nil || installed.WorkspaceSurfaces.Dashboard == nil {
		return nil
	}
	dashboard := installed.WorkspaceSurfaces.Dashboard
	keys := make([]pluginkeys.Declared, 0, len(dashboard.Keys))
	for index, key := range dashboard.OutsideKeys() {
		keys = append(keys, pluginkeys.Declared{Key: key, Label: dashboard.Keys[index].Label})
	}
	return keys
}

func (h *Handler) installedPlugin(name string) (plugin.InstalledPlugin, bool, error) {
	installed, err := h.mgr.Installed()
	if err != nil {
		return plugin.InstalledPlugin{}, false, err
	}
	for _, candidate := range installed {
		if candidate.Name == name {
			return candidate, true, nil
		}
	}
	return plugin.InstalledPlugin{}, false, nil
}

func respondKeyError(w http.ResponseWriter, status int, code, message string, details map[string]any) {
	apiError := orihttp.NewAPIError(code, message)
	if len(details) > 0 {
		apiError = apiError.WithDetails(details)
	}
	if err := orihttp.RespondAPIError(w, status, apiError); err != nil {
		logger.Error("Failed to write response", logger.Fields{"error": err})
	}
}

// keyRequestTarget resolves {name} and {key} to an installed plugin and one
// of its declared keys, or answers the request.
func (h *Handler) keyRequestTarget(w http.ResponseWriter, r *http.Request) (*pluginkeys.Store, string, pluginkeys.Declared, bool) {
	keys := h.keyStore()
	if keys == nil {
		respondKeyError(w, http.StatusServiceUnavailable, CodeKeysUnavailable, "Ori cannot keep keys right now.", nil)
		return nil, "", pluginkeys.Declared{}, false
	}
	installed, found, err := h.installedPlugin(r.PathValue("name"))
	if err != nil {
		orihttp.InternalError(w, "The installed plugins could not be read.")
		return nil, "", pluginkeys.Declared{}, false
	}
	if !found {
		orihttp.NotFound(w, "That plugin is not installed.")
		return nil, "", pluginkeys.Declared{}, false
	}
	keyID := r.PathValue("key")
	for _, key := range DeclaredKeys(installed) {
		if key.ID == keyID {
			return keys, plugin.DashboardOwnerID(installed.Name), key, true
		}
	}
	respondKeyError(w, http.StatusNotFound, CodeKeyNotDeclared, "This plugin did not declare that key.", nil)
	return nil, "", pluginkeys.Declared{}, false
}

// KeysHandler answers GET /api/plugins/{name}/keys: each declared key with the
// host it is sent to and whether it is set, and the vaults a new key may go
// in. It never returns a key.
func (h *Handler) KeysHandler(w http.ResponseWriter, r *http.Request) {
	keys := h.keyStore()
	if keys == nil {
		respondKeyError(w, http.StatusServiceUnavailable, CodeKeysUnavailable, "Ori cannot keep keys right now.", nil)
		return
	}
	installed, found, err := h.installedPlugin(r.PathValue("name"))
	if err != nil {
		orihttp.InternalError(w, "The installed plugins could not be read.")
		return
	}
	if !found {
		orihttp.NotFound(w, "That plugin is not installed.")
		return
	}
	statuses, err := keys.Status(r.Context(), plugin.DashboardOwnerID(installed.Name), DeclaredKeys(installed))
	if err != nil {
		orihttp.InternalError(w, "Ori could not read the state of this plugin's keys.")
		return
	}
	vaults, err := keys.Vaults(r.Context())
	if err != nil {
		orihttp.InternalError(w, "Ori could not list your vaults.")
		return
	}
	orihttp.WriteJSON(w, map[string]any{"plugin": installed.Name, "keys": statuses, "vaults": vaults})
}

// PutKeyHandler answers PUT /api/plugins/{name}/keys/{key} with body
// {"value": "...", "vault_id": "..."}. It stores or replaces the key and
// answers the key's state, or the vault step the user must take first.
func (h *Handler) PutKeyHandler(w http.ResponseWriter, r *http.Request) {
	keys, pluginID, key, ok := h.keyRequestTarget(w, r)
	if !ok {
		return
	}
	var input struct {
		Value   string `json:"value"`
		VaultID string `json:"vault_id"`
	}
	// The body is decoded here rather than by ParseJSONBody, whose errors
	// can quote part of the body: no answer may repeat any of a key.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxKeyBody))
	if err != nil || json.Unmarshal(body, &input) != nil {
		respondKeyError(w, http.StatusBadRequest, CodeKeyInvalid, "Send the key as JSON: {\"value\": \"...\"}.", nil)
		return
	}
	status, err := keys.Put(r.Context(), pluginID, key, input.Value, input.VaultID)
	if err != nil {
		respondPutKeyError(w, r.Context(), keys, err)
		return
	}
	orihttp.WriteJSON(w, map[string]any{"key": status})
}

func respondPutKeyError(w http.ResponseWriter, ctx context.Context, keys *pluginkeys.Store, err error) {
	var locked *pluginkeys.LockedError
	switch {
	case errors.Is(err, pluginkeys.ErrKeyInvalid):
		respondKeyError(w, http.StatusBadRequest, CodeKeyInvalid, "Paste the key on one line: 1 to 4096 letters, digits and symbols, with no line break.", nil)
	case errors.As(err, &locked):
		respondKeyError(w, http.StatusConflict, CodeVaultLocked, "Unlock the vault "+locked.VaultName+" to save this key.",
			map[string]any{"vault_id": locked.VaultID, "vault_name": locked.VaultName})
	case errors.Is(err, pluginkeys.ErrNoVault):
		respondKeyError(w, http.StatusConflict, CodeVaultRequired, "Create a vault to keep this key in.", map[string]any{"action": "create"})
	case errors.Is(err, pluginkeys.ErrChooseVault):
		vaults, _ := keys.Vaults(ctx)
		respondKeyError(w, http.StatusConflict, CodeVaultRequired, "Choose which vault keeps this key.", map[string]any{"action": "choose", "vaults": vaults})
	case errors.Is(err, pluginkeys.ErrVaultUnavailable):
		respondKeyError(w, http.StatusConflict, CodeVaultUnavailable, "That vault is not available. Choose another one.", nil)
	default:
		// The vault's own error never reaches the browser.
		logger.Warn("A plugin key could not be stored", logger.Fields{"error_type": errorKind(err)})
		orihttp.InternalError(w, "Ori could not store the key.")
	}
}

// errorKind names an error's type for a log line without its text.
func errorKind(err error) string {
	if err == nil {
		return ""
	}
	return fmt.Sprintf("%T", err)
}

// DeleteKeyHandler answers DELETE /api/plugins/{name}/keys/{key}. The key is
// removed from every vault, locked or not.
func (h *Handler) DeleteKeyHandler(w http.ResponseWriter, r *http.Request) {
	keys, pluginID, key, ok := h.keyRequestTarget(w, r)
	if !ok {
		return
	}
	cleanup, err := keys.Remove(r.Context(), pluginID, key)
	if err != nil {
		orihttp.InternalError(w, "Ori could not remove the key.")
		return
	}
	orihttp.WriteJSON(w, map[string]any{"removed": cleanup.Deleted, "unreachable_vaults": cleanup.Unreachable})
}

// forgetKeys deletes a plugin's stored keys except those keep names. It is
// used on uninstall (keep nil) and after an install or update (keep = what the
// new release declares, so a key it dropped or moved to another host goes).
func (h *Handler) forgetKeys(name string, keep []pluginkeys.Declared) (pluginkeys.Cleanup, bool) {
	keys := h.keyStore()
	if keys == nil {
		return pluginkeys.Cleanup{}, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), keyCleanupTimeout)
	defer cancel()
	cleanup, err := keys.Forget(ctx, plugin.DashboardOwnerID(name), keep)
	if err != nil {
		logger.Warn("A plugin's keys could not all be deleted", logger.Fields{"plugin": name, "error_type": errorKind(err)})
		return cleanup, false
	}
	return cleanup, true
}

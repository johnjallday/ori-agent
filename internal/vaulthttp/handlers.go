package vaulthttp

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/vault"
)

type Handler struct {
	Recovery   func(*http.Request) *vault.RecoveryCatalog
	store      *vault.Store
	oauthFlows *emailOAuthFlowStore
	// proofs says which browsers typed a vault's password (proof.go).
	proofs *proofStore
	// onVaultDeleted runs after a vault is deleted, e.g. to drop a password
	// Ori kept for it. Nil does nothing.
	onVaultDeleted func(vaultID string)
}

// SetVaultDeletedHook registers fn to run after a vault is deleted.
func (h *Handler) SetVaultDeletedHook(fn func(vaultID string)) {
	if h != nil {
		h.onVaultDeleted = fn
	}
}

func NewHandler(store *vault.Store) *Handler {
	proofs := newProofStore()
	store.AddLockObserver(proofs.end)
	return &Handler{
		store:      store,
		oauthFlows: newEmailOAuthFlowStore(nil, 10*time.Minute),
		proofs:     proofs,
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.store == nil {
		_ = orihttp.RespondError(w, http.StatusServiceUnavailable, "vault is unavailable")
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	path := strings.TrimPrefix(r.URL.Path, "/api/vault")
	path = strings.TrimSpace(path)
	if path == "" {
		path = "/"
	}

	switch {
	case path == "/privacy":
		if !orihttp.RequireMethod(w, r, http.MethodGet) {
			return
		}
		summary, err := h.store.Privacy(r.Context(), vaultIDFromRequest(r))
		if err != nil {
			respondVaultError(w, err)
			return
		}
		orihttp.Success(w, summary)
	case path == "/status":
		h.handleStatus(w, r)
	case path == "/email-oauth/providers":
		h.handleEmailOAuthProviders(w, r)
	case path == "/email-oauth/start":
		h.handleEmailOAuthStart(w, r)
	case path == "/email-oauth/callback":
		h.handleEmailOAuthCallback(w, r)
	case path == "/vaults" || path == "/vaults/":
		h.handleVaults(w, r)
	case path == "/vaults/attach":
		h.handleAttachVault(w, r)
	case strings.HasPrefix(path, "/vaults/"):
		h.handleVault(w, r, strings.TrimPrefix(path, "/vaults/"))
	case path == "/email-accounts" || path == "/email-accounts/":
		h.handleEmailAccounts(w, r)
	case strings.HasPrefix(path, "/email-accounts/"):
		h.handleEmailAccount(w, r, strings.TrimPrefix(path, "/email-accounts/"))
	case path == "/unlock":
		h.handleUnlock(w, r)
	case path == "/lock":
		h.handleLock(w, r)
	case path == "/private-index":
		h.privateIndex(w, r)
	case path == "/export":
		h.handleExport(w, r)
	case path == "/import":
		h.handleImport(w, r)
	case path == "/folders" || path == "/folders/":
		h.handleFolders(w, r)
	case path == "/records" || path == "/records/":
		h.handleRecords(w, r)
	case strings.HasPrefix(path, "/records/") && strings.Contains(strings.TrimPrefix(path, "/records/"), "/attachments"):
		h.handleRecordAttachments(w, r, strings.TrimPrefix(path, "/records/"))
	case strings.HasPrefix(path, "/records/"):
		h.handleRecord(w, r, strings.TrimPrefix(path, "/records/"))
	case path == "/grants" || path == "/grants/":
		h.handleGrants(w, r)
	case strings.HasPrefix(path, "/grants/"):
		h.handleGrant(w, r, strings.TrimPrefix(path, "/grants/"))
	default:
		_ = orihttp.RespondNotFound(w, "vault endpoint not found")
	}
}

func (h *Handler) handleEmailAccounts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		accounts, err := h.store.ListEmailAccounts(r.Context(), vaultIDFromRequest(r), r.URL.Query().Get("workspace_id"))
		if err != nil {
			respondVaultError(w, err)
			return
		}
		orihttp.Success(w, map[string]any{
			"accounts": accounts,
			"count":    len(accounts),
		})
	case http.MethodPost:
		var req vault.EmailAccountInput
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		req.VaultID = vaultIDFromRequest(r, req.VaultID)
		req.WorkspaceID = firstNonEmpty(req.WorkspaceID, r.URL.Query().Get("workspace_id"))

		account, err := h.store.CreateEmailAccount(r.Context(), req)
		if err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, account.VaultID)
		orihttp.Created(w, map[string]any{
			"success": true,
			"account": account,
		})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleEmailAccount(w http.ResponseWriter, r *http.Request, id string) {
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") {
		_ = orihttp.RespondBadRequest(w, "email account id is required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		account, err := h.store.GetEmailAccount(r.Context(), id)
		if err != nil {
			respondVaultError(w, err)
			return
		}
		orihttp.Success(w, map[string]any{
			"account": account,
		})
	case http.MethodPatch, http.MethodPut:
		var req vault.EmailAccountUpdate
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		account, err := h.store.UpdateEmailAccount(r.Context(), id, req)
		if err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, account.VaultID)
		orihttp.Success(w, map[string]any{
			"success": true,
			"account": account,
		})
	case http.MethodDelete:
		vaultID := h.vaultOf(r, id)
		if err := h.store.DeleteEmailAccount(r.Context(), id); err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, vaultID)
		orihttp.Success(w, map[string]any{"success": true})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}

	status, err := h.store.Status(r.Context(), vaultIDFromRequest(r))
	if err != nil {
		respondVaultError(w, err)
		return
	}
	orihttp.Success(w, h.statusAnswer(r, status))
}

func (h *Handler) handleVaults(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		vaults, err := h.store.ListVaults(r.Context())
		if err != nil {
			respondVaultError(w, err)
			return
		}
		answers := make([]vaultAnswer, 0, len(vaults))
		for _, item := range vaults {
			answers = append(answers, vaultAnswer{Vault: item, contentsState: h.contentsAccess(r, item.ID)})
		}
		orihttp.Success(w, map[string]any{
			"vaults": answers,
			"count":  len(answers),
		})
	case http.MethodPost:
		var req struct {
			Name          string             `json:"name"`
			Description   string             `json:"description,omitempty"`
			VaultPassword string             `json:"vault_password"`
			Storage       vault.VaultStorage `json:"storage,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		item := vault.Vault{
			Name:        req.Name,
			Description: req.Description,
		}
		mark := h.proofs.mark()
		if err := h.store.CreateVaultWithOptions(r.Context(), &item, req.VaultPassword, vault.CreateVaultOptions{
			Storage: req.Storage,
		}); err != nil {
			respondVaultError(w, err)
			return
		}
		// The vault is open from this moment, and the person has just typed its
		// password.
		access := h.giveProof(w, r, item.ID, mark)
		orihttp.Created(w, map[string]any{
			"success": true,
			"vault":   vaultAnswer{Vault: item, contentsState: contentsState{Access: access}},
		})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleAttachVault(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	var req struct {
		PackageDirectory string `json:"package_directory"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	item, err := h.store.AttachVaultPackage(r.Context(), req.PackageDirectory)
	if err != nil {
		respondVaultError(w, err)
		return
	}
	orihttp.Created(w, map[string]any{"success": true, "vault": item})
}

func (h *Handler) handleVault(w http.ResponseWriter, r *http.Request, vaultID string) {
	vaultID = strings.Trim(vaultID, "/")
	parts := strings.Split(vaultID, "/")
	if len(parts) == 0 || strings.TrimSpace(parts[0]) == "" {
		_ = orihttp.RespondBadRequest(w, "vault id is required")
		return
	}
	vaultID = strings.TrimSpace(parts[0])
	if len(parts) > 1 {
		if len(parts) != 2 || strings.TrimSpace(parts[1]) != "relink" {
			_ = orihttp.RespondNotFound(w, "vault endpoint not found")
			return
		}
		h.handleVaultRelink(w, r, vaultID)
		return
	}

	switch r.Method {
	case http.MethodPatch, http.MethodPut:
		var req struct {
			Name        string `json:"name"`
			Description string `json:"description,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		updatedVault, err := h.store.UpdateVault(r.Context(), vaultID, req.Name, req.Description)
		if err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, updatedVault.ID)
		orihttp.Success(w, map[string]any{
			"success": true,
			"vault":   updatedVault,
		})
	case http.MethodDelete:
		deleteFile, _ := strconv.ParseBool(r.URL.Query().Get("delete_file"))
		if err := h.store.DeleteVaultWithOptions(r.Context(), vaultID, vault.DeleteVaultOptions{
			DeleteFile: deleteFile,
		}); err != nil {
			respondVaultError(w, err)
			return
		}
		if h.onVaultDeleted != nil {
			h.onVaultDeleted(vaultID)
		}
		orihttp.Success(w, map[string]any{
			"success":     true,
			"delete_file": deleteFile,
		})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleVaultRelink(w http.ResponseWriter, r *http.Request, vaultID string) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	var req struct {
		Storage vault.VaultStorage `json:"storage,omitempty"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	updatedVault, err := h.store.RelinkVault(r.Context(), vaultID, req.Storage)
	if err != nil {
		respondVaultError(w, err)
		return
	}

	orihttp.Success(w, map[string]any{
		"success": true,
		"vault":   updatedVault,
	})
}

func (h *Handler) handleUnlock(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	var req struct {
		VaultID       string `json:"vault_id,omitempty"`
		VaultPassword string `json:"vault_password"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	vaultID, err := h.store.ResolveVault(r.Context(), vaultIDFromRequest(r, req.VaultID))
	if err != nil {
		respondVaultError(w, err)
		return
	}
	access, err := h.proveAfter(w, r, vaultID, func() error {
		return h.store.Unlock(r.Context(), vaultID, req.VaultPassword)
	})
	if err != nil {
		respondVaultError(w, err)
		return
	}

	status, err := h.store.Status(r.Context(), vaultID)
	if err != nil {
		respondVaultError(w, err)
		return
	}
	orihttp.Success(w, statusAnswer{VaultStatus: status, contentsState: contentsState{Access: access}})
}

func (h *Handler) handleLock(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	if err := h.store.Lock(r.Context(), vaultIDFromRequest(r)); err != nil {
		respondVaultError(w, err)
		return
	}

	status, err := h.store.Status(r.Context(), vaultIDFromRequest(r))
	if err != nil {
		respondVaultError(w, err)
		return
	}
	orihttp.Success(w, h.statusAnswer(r, status))
}

func (h *Handler) handleRecords(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		filter := vault.RecordFilter{
			VaultID:     vaultIDFromRequest(r),
			WorkspaceID: r.URL.Query().Get("workspace_id"),
			Type:        r.URL.Query().Get("type"),
		}
		records, err := h.store.ListRecords(r.Context(), filter, requestAccess(r))
		if err != nil {
			respondVaultError(w, err)
			return
		}
		orihttp.Success(w, map[string]any{
			"records": records,
			"count":   len(records),
		})
	case http.MethodPost:
		var req struct {
			Type            string          `json:"type"`
			VaultID         string          `json:"vault_id,omitempty"`
			WorkspaceID     string          `json:"workspace_id,omitempty"`
			FolderPath      string          `json:"folder_path,omitempty"`
			Label           string          `json:"label"`
			Tags            []string        `json:"tags,omitempty"`
			Source          string          `json:"source,omitempty"`
			RetentionPolicy string          `json:"retention_policy,omitempty"`
			Payload         json.RawMessage `json:"payload"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		record := &vault.Record{
			VaultID:         vaultIDFromRequest(r, req.VaultID),
			Type:            req.Type,
			WorkspaceID:     firstNonEmpty(req.WorkspaceID, r.URL.Query().Get("workspace_id")),
			FolderPath:      req.FolderPath,
			Label:           req.Label,
			Tags:            req.Tags,
			Source:          req.Source,
			RetentionPolicy: req.RetentionPolicy,
			Payload:         req.Payload,
		}

		access := vault.AccessContext{WorkspaceID: record.WorkspaceID}
		if err := h.store.CreateRecord(r.Context(), record, access); err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, record.VaultID)
		orihttp.Created(w, map[string]any{
			"success": true,
			"record":  record.ListItem(),
		})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleRecord(w http.ResponseWriter, r *http.Request, id string) {
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") {
		_ = orihttp.RespondBadRequest(w, "record id is required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		vaultID, ok := h.allowContents(w, r, id, "read")
		if !ok {
			return
		}
		record, err := h.store.GetRecord(r.Context(), id, requestAccess(r))
		if err == nil && record.VaultID != vaultID {
			err = vault.ErrRecordNotFound
		}
		if err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, vaultID)
		decorateRecordAttachmentURLs(record, r)
		orihttp.Success(w, record)
	case http.MethodPatch, http.MethodPut:
		var req struct {
			Type            *string          `json:"type,omitempty"`
			WorkspaceID     *string          `json:"workspace_id,omitempty"`
			FolderPath      *string          `json:"folder_path,omitempty"`
			Label           *string          `json:"label,omitempty"`
			Tags            *[]string        `json:"tags,omitempty"`
			Source          *string          `json:"source,omitempty"`
			RetentionPolicy *string          `json:"retention_policy,omitempty"`
			Payload         *json.RawMessage `json:"payload,omitempty"`
			VaultID         string           `json:"vault_id,omitempty"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}

		update := vault.RecordUpdate{
			Type:            req.Type,
			WorkspaceID:     req.WorkspaceID,
			FolderPath:      req.FolderPath,
			Label:           req.Label,
			Tags:            req.Tags,
			Source:          req.Source,
			RetentionPolicy: req.RetentionPolicy,
		}
		if req.Payload != nil {
			payload := json.RawMessage(*req.Payload)
			update.Payload = &payload
		}

		if !h.allowTypeChange(w, r, id, req.Type) {
			return
		}

		record, err := h.store.UpdateRecord(r.Context(), id, update, vault.AccessContext{
			WorkspaceID: firstNonEmpty(stringValue(req.WorkspaceID), r.URL.Query().Get("workspace_id")),
		})
		if err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, record.VaultID)
		orihttp.Success(w, map[string]any{
			"success": true,
			"record":  record.ListItem(),
		})
	case http.MethodDelete:
		vaultID := h.vaultOf(r, id)
		if err := h.store.DeleteRecord(r.Context(), id, requestAccess(r)); err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, vaultID)
		orihttp.Success(w, map[string]any{"success": true})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleGrants(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		vaultID := vaultIDFromRequest(r)
		workspaceID := r.URL.Query().Get("workspace_id")
		grants, err := h.store.ListGrants(r.Context(), vaultID, workspaceID)
		if err != nil {
			respondVaultError(w, err)
			return
		}
		orihttp.Success(w, map[string]any{
			"grants": grants,
			"count":  len(grants),
		})
	case http.MethodPost:
		var grant vault.Grant
		if !orihttp.ParseJSONBody(w, r, &grant) {
			return
		}
		grant.VaultID = vaultIDFromRequest(r, grant.VaultID)
		grant.WorkspaceID = firstNonEmpty(grant.WorkspaceID, r.URL.Query().Get("workspace_id"))
		if err := h.store.CreateGrant(r.Context(), &grant); err != nil {
			respondVaultError(w, err)
			return
		}
		h.used(r, grant.VaultID)
		orihttp.Created(w, map[string]any{
			"success": true,
			"grant":   grant,
		})
	default:
		_ = orihttp.RespondMethodNotAllowed(w)
	}
}

func (h *Handler) handleGrant(w http.ResponseWriter, r *http.Request, id string) {
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") {
		_ = orihttp.RespondBadRequest(w, "grant id is required")
		return
	}
	if !orihttp.RequireMethod(w, r, http.MethodDelete) {
		return
	}
	vaultID, err := h.store.DeleteGrant(r.Context(), id)
	if err != nil {
		respondVaultError(w, err)
		return
	}
	h.used(r, vaultID)
	orihttp.Success(w, map[string]any{"success": true})
}

// privateIndex lists destinations, never private values or design details.
func (h *Handler) privateIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	var req struct {
		ID string `json:"vault_id"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	var c *vault.RecoveryCatalog
	if h.Recovery != nil {
		c = h.Recovery(r)
	}
	if req.ID == "" || c == nil {
		respondVaultError(w, vault.ErrPermissionDenied)
		return
	}
	items, err := h.store.PrivateIndex(r.Context(), req.ID, c)
	if err != nil {
		respondVaultError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"items": items})
}

func (h *Handler) handleExport(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	var req struct {
		VaultID              string `json:"vault_id,omitempty"`
		WorkspaceID          string `json:"workspace_id,omitempty"`
		CurrentVaultPassword string `json:"current_vault_password"`
		BundlePassword       string `json:"bundle_password"`
		Confirm              bool   `json:"confirm"`
		// The bundle's password used to be called this. A request that still
		// says it means something else than it reads, so it is refused.
		OldPassword json.RawMessage `json:"vault_password"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	vaultID, err := h.store.ResolveVault(r.Context(), vaultIDFromRequest(r, req.VaultID))
	if err != nil {
		respondVaultError(w, err)
		return
	}
	refuse := func(reason string) {
		h.store.AuditRefusal(r.Context(), vaultID, "export", vault.RecordListItem{}, reason)
	}
	if state := h.contentsAccess(r, vaultID); state.Access != contentsGranted {
		refuse(refusalReason(state))
		// A lock ends every proof, so say locked when that is the reason.
		if status, err := h.store.Status(r.Context(), vaultID); err == nil && status.Locked && state.Access != contentsNever {
			respondVaultError(w, vault.ErrVaultLocked)
			return
		}
		respondContentsRefused(w, state, nil)
		return
	}
	if len(req.OldPassword) > 0 {
		refuse("old_request")
		_ = orihttp.RespondBadRequest(w, "an export takes current_vault_password (this vault's password) and bundle_password (the password for the exported file)")
		return
	}
	if !req.Confirm {
		refuse("not_confirmed")
		_ = orihttp.RespondBadRequest(w, "confirm must be true before exporting vault data")
		return
	}

	var catalog *vault.RecoveryCatalog
	if h.Recovery != nil {
		catalog = h.Recovery(r)
	}
	bundle, err := h.store.Export(r.Context(), vault.ExportRequest{
		Recovery:      catalog,
		VaultID:       vaultID,
		WorkspaceID:   req.WorkspaceID,
		Password:      req.BundlePassword,
		VaultPassword: req.CurrentVaultPassword,
	})
	if err != nil {
		switch {
		case errors.Is(err, vault.ErrVaultPasswordInvalid):
			refuse("wrong_vault_password")
		case errors.Is(err, vault.ErrVaultPasswordWait):
			refuse("too_many_wrong_passwords")
		case errors.Is(err, vault.ErrVaultPasswordRequired), errors.Is(err, vault.ErrExportPasswordEmpty):
			refuse("password_missing")
		case errors.Is(err, vault.ErrExportPasswordTooShort):
			refuse("password_too_short")
		}
		respondVaultError(w, err)
		return
	}
	h.used(r, vaultID)
	orihttp.Success(w, bundle)
}

func (h *Handler) handleImport(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}

	importReq, ok := parseImportRequest(w, r)
	if !ok {
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	if h.Recovery != nil {
		importReq.Recovery = h.Recovery(r)
	}
	importReq.Preview = r.URL.Query().Get("preview") == "true"
	importReq.ConfirmPrivate = r.URL.Query().Get("confirm_private") == "true"
	mark := h.proofs.mark()
	result, err := h.store.Import(r.Context(), importReq)
	if err != nil {
		respondVaultError(w, err)
		return
	}
	if result.CreatedVault {
		// As when a vault is made in the page: it is open, and the person has
		// just typed its password.
		h.giveProof(w, r, result.Vault.ID, mark)
	} else if !importReq.Preview {
		h.used(r, result.Vault.ID)
	}
	orihttp.Success(w, map[string]any{
		"success": true,
		"result":  result,
	})
}

// vaultOf names the vault a record is in. A deletion asks before it deletes, so
// that it can count as use of that vault afterwards.
func (h *Handler) vaultOf(r *http.Request, recordID string) string {
	record, _ := h.store.RecordName(r.Context(), recordID)
	return record.VaultID
}

// requestAccess is who a request acts as: the person, whatever it says about
// itself. Ori has no login, so an actor_type or actor_id in a request is only a
// claim. What a request may read is decided by the proof it carries.
func requestAccess(r *http.Request) vault.AccessContext {
	return vault.AccessContext{WorkspaceID: strings.TrimSpace(r.URL.Query().Get("workspace_id"))}
}

// allowTypeChange keeps a change of type from becoming a read. Ori acts on the
// contents of a few types by itself: the mail account routes answer an address,
// a user name and servers without a proof, and a sign-in's token is sent to the
// server it names. These types share field names, so turning a record into or
// out of one of them could show its contents or send them elsewhere.
func (h *Handler) allowTypeChange(w http.ResponseWriter, r *http.Request, id string, to *string) bool {
	if to == nil {
		return true
	}
	record, _ := h.store.RecordName(r.Context(), id)
	next := strings.ToLower(strings.TrimSpace(*to))
	if next == record.Type || !usedByOri(next) && !usedByOri(record.Type) {
		return true
	}
	_, ok := h.allowContents(w, r, id, "update")
	return ok
}

func usedByOri(recordType string) bool {
	switch recordType {
	case vault.RecordTypeEmailAccount, vault.RecordTypeMCPOAuth, vault.RecordTypePluginKey, vault.RecordTypeBeeperLogin, vault.RecordTypeBeeperPeople, vault.RecordTypeContactChanges:
		return true
	default:
		return false
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			return value
		}
	}
	return ""
}

func stringValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func vaultIDFromRequest(r *http.Request, values ...string) string {
	values = append(values, r.URL.Query().Get("vault_id"))
	return firstNonEmpty(values...)
}

// vaultErrorStatus maps a vault sentinel error to its HTTP status code. It is
// the single source of truth for vault error → status mapping: both the JSON
// error responses (respondVaultError) and the email OAuth popup flow use it.
// When adding a vault sentinel error, add its mapping here.
func vaultErrorStatus(err error) int {
	switch {
	case err == nil:
		return http.StatusOK
	case errors.Is(err, vault.ErrVaultNotFound), errors.Is(err, vault.ErrRecordNotFound), errors.Is(err, vault.ErrGrantNotFound), errors.Is(err, vault.ErrRecordAttachmentNotFound):
		return http.StatusNotFound
	case errors.Is(err, vault.ErrRecoveryConflict), errors.Is(err, vault.ErrVaultAlreadyExists), errors.Is(err, vault.ErrFolderNotEmpty), errors.Is(err, vault.ErrVaultStoragePathConflict):
		return http.StatusConflict
	case errors.Is(err, vault.ErrPermissionDenied):
		return http.StatusForbidden
	case errors.Is(err, vault.ErrVaultPasswordInvalid), errors.Is(err, vault.ErrImportPasswordInvalid):
		return http.StatusUnauthorized
	case errors.Is(err, vault.ErrVaultPasswordWait):
		return http.StatusTooManyRequests
	case errors.Is(err, vault.ErrVaultLocked):
		return http.StatusLocked
	case errors.Is(err, vault.ErrRecordAttachmentTooLarge):
		return http.StatusRequestEntityTooLarge
	case errors.Is(err, vault.ErrVaultRequired), errors.Is(err, vault.ErrVaultNameRequired), errors.Is(err, vault.ErrVaultPasswordRequired), errors.Is(err, vault.ErrVaultPasswordTooShort), errors.Is(err, vault.ErrExportPasswordEmpty), errors.Is(err, vault.ErrExportPasswordTooShort), errors.Is(err, vault.ErrImportPasswordRequired), errors.Is(err, vault.ErrImportBundleRequired), errors.Is(err, vault.ErrImportBundleInvalid), errors.Is(err, vault.ErrImportTargetRequired), errors.Is(err, vault.ErrInvalidEmailAccount), errors.Is(err, vault.ErrFolderPathInvalid), errors.Is(err, vault.ErrRecordAttachmentRequired), errors.Is(err, vault.ErrVaultStorageModeInvalid), errors.Is(err, vault.ErrVaultStoragePathRequired), errors.Is(err, vault.ErrVaultStoragePathInvalid):
		return http.StatusBadRequest
	case errors.Is(err, vault.ErrSecretStoreUnavailable), errors.Is(err, vault.ErrSecretStoreLocked):
		return http.StatusServiceUnavailable
	default:
		return http.StatusInternalServerError
	}
}

func respondVaultError(w http.ResponseWriter, err error) {
	if err == nil {
		return
	}
	if wait, ok := errors.AsType[*vault.PasswordWaitError](err); ok {
		respondPasswordWait(w, wait)
		return
	}
	_ = orihttp.RespondError(w, vaultErrorStatus(err), err.Error())
}

// codePasswordWait marks an answer whose words say how long a password waited
// or has to wait. A page shows those words instead of its own.
const codePasswordWait = "vault_password_wait"

// respondPasswordWait has the words under "error", where every page that
// unlocks a vault looks for them.
func respondPasswordWait(w http.ResponseWriter, err *vault.PasswordWaitError) {
	seconds := vault.WholeSeconds(err.Wait)
	if !err.Checked {
		w.Header().Set("Retry-After", strconv.Itoa(max(seconds, 1)))
	}
	_ = orihttp.RespondJSON(w, vaultErrorStatus(err), map[string]any{
		"error": err.Error(),
		"code":  codePasswordWait,
		"details": map[string]any{
			"checked":        err.Checked,
			"waited_seconds": vault.WholeSeconds(err.Waited),
			"wait_seconds":   seconds,
		},
	})
}

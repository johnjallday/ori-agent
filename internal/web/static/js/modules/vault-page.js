import { directory, grantSummary } from './vault-access.js';
import { icon } from './personal-vault.js';

(function () {
  const DEFAULT_VAULT_ID = '';
  const view = window.OriVaultRecovery.session();
  const ROOT_FOLDER_PATH = 'vault';
  const DEFAULT_EXPANDED_FOLDERS = new Set([ROOT_FOLDER_PATH]);
  const MAX_ENTRY_ATTACHMENTS = 6;
  const MAX_ENTRY_ATTACHMENT_BYTES = 10 * 1024 * 1024;
  const TYPE_META = {
    personal_note: {
      label: 'Personal Note',
      folderName: 'Notes'
    },
    email_snippet: {
      label: 'Email Snippet',
      folderName: 'Email'
    },
    secret: {
      label: 'Secret',
      folderName: 'Secrets'
    }
  };
  const EMAIL_PROVIDER_META = {
    gmail: 'Gmail / Google Workspace',
    microsoft: 'Microsoft 365 / Outlook',
    imap_smtp: 'Custom IMAP / SMTP'
  };
  const EMAIL_AUTH_TYPE_META = {
    oauth2: 'OAuth 2',
    password: 'Password',
    app_password: 'App Password'
  };
  const section = document.getElementById('private-vault');
  if (!section) {
    return;
  }

  const unlockOverlay = document.getElementById('vaultUnlockOverlay');
  const unlockFeedback = document.getElementById('vaultUnlockFeedback');
  const places = document.getElementById('vaultPagePrivate');
  const unlockDialogVaultName = document.getElementById('vaultUnlockDialogVaultName');
  const unlockDialogDescription = document.getElementById('vaultUnlockDialogDescription');
  const unlockPasswordInput = document.getElementById('vaultUnlockPassword');
  const unlockBtn = document.getElementById('vaultUnlockBtn');
  const toggleUnlockPasswordBtn = document.getElementById('toggleVaultUnlockPassword');
  const unlockPasswordHelp = document.getElementById('vaultUnlockPasswordHelp');
  const alertsEl = document.getElementById('vaultAlerts');
  const editVaultNameInput = document.getElementById('vaultEditVaultName');
  const editVaultDescriptionInput = document.getElementById('vaultEditVaultDescription');
  const storageStatusSummaryEl = document.getElementById('vaultStorageStatusSummary');
  const storageLocationSummaryEl = document.getElementById('vaultStorageLocationSummary');
  const renameVaultBtn = document.getElementById('vaultRenameVaultBtn');
  const relinkVaultBtn = document.getElementById('vaultRelinkVaultBtn');
  const deleteVaultBtn = document.getElementById('vaultDeleteVaultBtn');
  const openCreateDialogBtn = document.getElementById('vaultOpenCreateDialogBtn');
  const attachExistingBtn = document.getElementById('vaultAttachExistingBtn');
  const createOverlay = document.getElementById('vaultCreateOverlay');
  const createDialogDescription = document.getElementById('vaultCreateDialogDescription');
  const newVaultNameInput = document.getElementById('vaultNewVaultName');
  const newVaultDescriptionInput = document.getElementById('vaultNewVaultDescription');
  const createStorageModeInput = document.getElementById('vaultCreateStorageMode');
  const createCustomStorageFields = document.getElementById('vaultCreateCustomStorageFields');
  const createStorageDirectoryInput = document.getElementById('vaultCreateStorageDirectory');
  const createStorageBrowseBtn = document.getElementById('vaultCreateStorageBrowseBtn');
  const createStoragePreviewEl = document.getElementById('vaultCreateStoragePreview');
  const newVaultPasswordInput = document.getElementById('vaultNewVaultPassword');
  const confirmVaultPasswordInput = document.getElementById('vaultConfirmVaultPassword');
  const createVaultSpaceBtn = document.getElementById('vaultCreateVaultSpaceBtn');
  const createCancelBtn = document.getElementById('vaultCreateCancelBtn');

  const entryTypeInput = document.getElementById('vaultEntryType');
  const entryWorkspaceInput = document.getElementById('vaultEntryWorkspaceId');
  const entryLabelInput = document.getElementById('vaultEntryLabel');
  const entryFolderPathInput = document.getElementById('vaultEntryFolderPath');
  const entryUseSelectedFolderBtn = document.getElementById('vaultEntryUseSelectedFolderBtn');
  const entryTagsInput = document.getElementById('vaultEntryTags');
  const entryRetentionInput = document.getElementById('vaultEntryRetention');
  const entryPayloadInput = document.getElementById('vaultEntryPayload');
  const saveEntryBtn = document.getElementById('vaultSaveEntryBtn');
  const resetEntryBtn = document.getElementById('vaultResetEntryBtn');
  const revealPayloadBtn = document.getElementById('vaultRevealPayloadBtn');
  const deleteEntryBtn = document.getElementById('vaultDeleteEntryBtn');
  let catalogReady = false;
  let recordsReady = false;
  let recordsFailed = false;
  let selectionRevision = 0;
  let refreshRevision = 0;

  const editorOverlay = document.getElementById('vaultEntryOverlay');
  const editorPanel = document.getElementById('vaultEditorPanel');
  const editorTitleEl = document.getElementById('vaultEditorTitle');
  const editorDescriptionEl = document.getElementById('vaultEditorDescription');
  const _editorForm = document.getElementById('vaultEditorForm');
  const editorCloseBtn = document.getElementById('vaultEditorCloseBtn');
  const explorerAddBtn = document.getElementById('vaultExplorerAddBtn');
  const entryAdvancedDetails = document.getElementById('vaultEntryAdvanced');
  const entryComposerLabel = document.getElementById('vaultEntryComposerLabel');
  const entryContentField = document.getElementById('vaultEntryContentField');
  const entryContentInput = document.getElementById('vaultEntryContent');
  const entryContentHelp = document.getElementById('vaultEntryContentHelp');
  const entryAttachBtn = document.getElementById('vaultEntryAttachBtn');
  const entryAttachmentsInput = document.getElementById('vaultEntryAttachmentsInput');
  const entryAttachmentsList = document.getElementById('vaultEntryAttachmentsList');
  const entryJsonModeInput = document.getElementById('vaultEntryJsonMode');
  const entryPayloadField = document.getElementById('vaultEntryPayloadField');

  const searchInput = document.getElementById('vaultPageSearchInput');
  const recordsSummaryEl = document.getElementById('vaultPageRecordsSummary');
  const folderVaultTabsEl = document.getElementById('vaultPageFolderVaultTabs');
  const folderBreadcrumbEl = document.getElementById('vaultPageFolderBreadcrumb');
  const folderTreeEl = document.getElementById('vaultPageFolderTree');
  const explorerPreviewEl = document.getElementById('vaultPageExplorerPreview');
  const explorerNewFolderBtn = document.getElementById('vaultExplorerNewFolderBtn');

  const grantWorkspaceInput = document.getElementById('vaultGrantWorkspaceId');
  const grantActorTypeInput = document.getElementById('vaultGrantActorType');
  const grantActorIDInput = document.getElementById('vaultGrantActorId');
  const grantCapabilityInput = document.getElementById('vaultGrantCapability');
  const grantRecordTypeInput = document.getElementById('vaultGrantRecordType');
  const createGrantBtn = document.getElementById('vaultCreateGrantBtn');
  const grantsListEl = document.getElementById('vaultGrantsList');
  const grantPluginInput = document.getElementById('vaultGrantPlugin');
  const reviewDialog = document.getElementById('vaultReview');
  const folderFilter = document.getElementById('vaultFolderFilter');
  const grantToggle = document.getElementById('vaultGiveAccess');
  const folderToggle = document.getElementById('vaultManageFolders');
  function expand(toggle, show) {
    document.getElementById(toggle.getAttribute('aria-controls')).hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
  }
  const permissions = new Map(Array.from(grantCapabilityInput.options, o => [o.value, o.text]));
  let workspaces = new Map();
  let importRevision = 0;
  document.body.append(reviewDialog);

  const emailAccountsSummaryEl = document.getElementById('vaultEmailAccountsSummary');
  const emailAccountsListEl = document.getElementById('vaultEmailAccountsList');
  const emailAccountModeBadgeEl = document.getElementById('vaultEmailAccountModeBadge');
  const emailAccountLabelInput = document.getElementById('vaultEmailAccountLabel');
  const emailAccountAddressInput = document.getElementById('vaultEmailAccountAddress');
  const emailAccountProviderInput = document.getElementById('vaultEmailAccountProvider');
  const emailAccountAuthTypeInput = document.getElementById('vaultEmailAccountAuthType');
  const emailAccountDisplayNameInput = document.getElementById('vaultEmailAccountDisplayName');
  const emailAccountUsernameInput = document.getElementById('vaultEmailAccountUsername');
  const emailAccountWorkspaceInput = document.getElementById('vaultEmailAccountWorkspaceId');
  const emailAccountTagsInput = document.getElementById('vaultEmailAccountTags');
  const emailAccountSourceInput = document.getElementById('vaultEmailAccountSource');
  const emailAccountRetentionInput = document.getElementById('vaultEmailAccountRetention');
  const emailAccountImapFields = document.getElementById('vaultEmailAccountImapFields');
  const emailAccountImapHostInput = document.getElementById('vaultEmailAccountImapHost');
  const emailAccountImapPortInput = document.getElementById('vaultEmailAccountImapPort');
  const emailAccountSmtpHostInput = document.getElementById('vaultEmailAccountSmtpHost');
  const emailAccountSmtpPortInput = document.getElementById('vaultEmailAccountSmtpPort');
  const emailAccountConnectPanelEl = document.getElementById('vaultEmailAccountConnectPanel');
  const emailAccountConnectBtn = document.getElementById('vaultConnectEmailAccountBtn');
  const emailAccountOauthHelpEl = document.getElementById('vaultEmailOauthHelp');
  const emailAccountOauthProviderStatusEl = document.getElementById(
    'vaultEmailOauthProviderStatus'
  );
  const emailAccountCredentialHelpEl = document.getElementById('vaultEmailAccountCredentialHelp');
  const emailAccountOauthAdvancedEl = document.getElementById('vaultEmailAccountOauthAdvanced');
  const _emailAccountOauthFields = document.getElementById('vaultEmailAccountOauthFields');
  const emailAccountPasswordFields = document.getElementById('vaultEmailAccountPasswordFields');
  const emailAccountRefreshTokenInput = document.getElementById('vaultEmailAccountRefreshToken');
  const emailAccountAccessTokenInput = document.getElementById('vaultEmailAccountAccessToken');
  const emailAccountClientIdInput = document.getElementById('vaultEmailAccountClientId');
  const emailAccountClientSecretInput = document.getElementById('vaultEmailAccountClientSecret');
  const emailAccountTokenEndpointInput = document.getElementById('vaultEmailAccountTokenEndpoint');
  const emailAccountPasswordInput = document.getElementById('vaultEmailAccountPassword');
  const emailAccountCredentialStatusEl = document.getElementById(
    'vaultEmailAccountCredentialStatus'
  );
  const saveEmailAccountBtn = document.getElementById('vaultSaveEmailAccountBtn');
  const resetEmailAccountBtn = document.getElementById('vaultResetEmailAccountBtn');
  const deleteEmailAccountBtn = document.getElementById('vaultDeleteEmailAccountBtn');

  const openExportDialogBtn = document.getElementById('vaultOpenExportDialogBtn');
  const exportOverlay = document.getElementById('vaultExportOverlay');
  const exportDialogVaultName = document.getElementById('vaultExportDialogVaultName');
  const exportDialogDescription = document.getElementById('vaultExportDialogDescription');
  const exportWorkspaceInput = document.getElementById('vaultExportWorkspaceId');
  const exportConfirmInput = document.getElementById('vaultExportConfirm');
  const exportVaultPasswordInput = document.getElementById('vaultExportVaultPassword');
  const exportPasswordInput = document.getElementById('vaultExportPassword');
  const exportBtn = document.getElementById('vaultExportBtn');
  const exportCancelBtn = document.getElementById('vaultExportCancelBtn');
  const openImportDialogBtn = document.getElementById('vaultOpenImportDialogBtn');
  const importOverlay = document.getElementById('vaultImportOverlay');
  const importDialogDescription = document.getElementById('vaultImportDialogDescription');
  const importChooseFileBtn = document.getElementById('vaultImportChooseFileBtn');
  const importFileInput = document.getElementById('vaultImportFile');
  const importFileName = document.getElementById('vaultImportFileName');
  const importPasswordInput = document.getElementById('vaultImportPassword');
  const importModeInput = document.getElementById('vaultImportMode');
  const importModeCurrentOption = document.getElementById('vaultImportModeCurrentOption');
  const importCurrentHint = document.getElementById('vaultImportCurrentHint');
  const importCreateFields = document.getElementById('vaultImportCreateFields');
  const importVaultNameInput = document.getElementById('vaultImportVaultName');
  const importVaultDescriptionInput = document.getElementById('vaultImportVaultDescription');
  const importVaultPasswordInput = document.getElementById('vaultImportVaultPassword');
  const importConfirmVaultPasswordInput = document.getElementById(
    'vaultImportConfirmVaultPassword'
  );
  const importBtn = document.getElementById('vaultImportBtn');
  const importCancelBtn = document.getElementById('vaultImportCancelBtn');

  const pageDialogOverlays = [createOverlay, exportOverlay, importOverlay, editorOverlay];
  const inertRoots = new Map();

  function activePageDialog() {
    return (
      pageDialogOverlays
        .find(overlay => overlay && !overlay.hidden)
        ?.querySelector('[role="dialog"]') || null
    );
  }

  function dialogControls(dialog) {
    return Array.from(
      dialog.querySelectorAll(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(control => control.getClientRects().length && !control.closest('[hidden]'));
  }

  function mountPageDialogOverlays() {
    pageDialogOverlays.forEach(overlay => {
      if (overlay && overlay.parentElement !== document.body) {
        document.body.appendChild(overlay);
      }
    });
  }

  mountPageDialogOverlays();

  let vaultStatus = null;
  let vaults = [];
  const arrival = new URLSearchParams(location.hash.slice(1));
  let selectedVaultID = arrival.get('vault') || DEFAULT_VAULT_ID;
  let records = [];
  let folders = [];
  let grants = [];
  let emailAccounts = [];
  let emailOAuthProviders = {};
  let emailOAuthProviderLoadError = '';
  let selectedRecord = null;
  let selectedEmailAccount = null;
  let emailOAuthPopup = null;
  let emailOAuthPopupPollID = 0;
  let emailOAuthPending = false;
  // The contents the editor was opened from, while it is open.
  let editorRecord = null;
  // selectedRecord is what the list says; contents are held here until Hide.
  const contents = window.OriVaultRecovery.contents({
    request: apiRequest,
    url: vaultURL,
    vault: currentVaultID,
    changed() {
      renderExplorerPreview();
      focusReveal();
    }
  });
  let recordIndex = new Map();
  let folderIndex = new Map();
  let expandedFolderPaths = new Set(DEFAULT_EXPANDED_FOLDERS);
  let selectedFolderPath = ROOT_FOLDER_PATH;
  let folderComposerOpen = false;
  let createDialogOpen = false;
  let exportDialogOpen = false;
  let importDialogOpen = false;
  let editorDialogOpen = false;
  let entryAttachments = [];
  let entryAttachmentSnapshot = [];
  let draggedRecordID = '';
  let draggedRecordElement = null;
  let activeDropFolderButton = null;

  function notify(message, type = 'info', options = {}) {
    // Vault has an in-flow status host. Rapid create/lock/unlock/save journeys
    // must not pile fixed success toasts over the explorer's next action.
    if (alertsEl || activePageDialog()) {
      showInlineAlert(message, type);
      return;
    }
    if (typeof window.notifyToast === 'function') {
      window.notifyToast(message, type, options);
      return;
    }
    if (window.Toast) {
      const normalized = type === 'danger' ? 'error' : type === 'warn' ? 'warning' : type;
      const fn = window.Toast[normalized];
      if (typeof fn === 'function') {
        fn(message, options);
        return;
      }
    }
    console.log(`[vault:${type}]`, message);
  }

  function setButtonLoading(button, loading, loadingLabel) {
    if (!button) return;
    if (loading) {
      button.dataset.originalLabel = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${loadingLabel}`;
      return;
    }

    button.disabled = false;
    if (button.dataset.originalLabel) {
      button.innerHTML = button.dataset.originalLabel;
      delete button.dataset.originalLabel;
    }
  }

  function escapeHTML(value) {
    return String(value || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  // This selection belongs only to this page, never to new personal work.
  function changeViewedVault(vaultID) {
    selectedVaultID = vaultID;
    if (arrival.get('vault') !== vaultID) {
      clearView();
      arrival.set('vault', vaultID);
      history.replaceState(null, '', '#' + arrival);
    }
  }

  function clearView() {
    view.reset();
    refreshRevision++;
    recordsReady = false;
    recordsFailed = false;
    editorPanel.inert = false;
    selectionRevision++;
    folderComposerOpen = false;
    selectedFolderPath = ROOT_FOLDER_PATH;
    expandedFolderPaths = new Set(DEFAULT_EXPANDED_FOLDERS);
    searchInput.value = '';
    alertsEl.replaceChildren();
    clearRecordDrag();
    clearEmailOAuthPopupState({ close: true });
    closeUnlockDialog({ restoreFocus: false });
    closeCreateDialog({ restoreFocus: false });
    closeExportDialog({ restoreFocus: false });
    closeImportDialog({ restoreFocus: false });
    closeVaultEditor({ restoreFocus: false });
    resetExportForm();
    resetCreateForm();
    document.getElementById('vaultMailboxSettings').open = false;
    reviewDialog.close('cancel');
    document.getElementById('vaultReviewDetail').textContent = '';
    grants = [];
    workspaces.clear();
    grantsListEl.replaceChildren();
    expand(grantToggle, false);
    expand(folderToggle, false);
    grantWorkspaceInput.replaceChildren();
    grantActorIDInput.replaceChildren();
    grantPluginInput.value = '';
    grantActorTypeInput.value = 'agent';
    grantCapabilityInput.value = 'vault.personal.read';
    grantRecordTypeInput.value = 'personal_note';
    exportWorkspaceInput.replaceChildren(new Option('All workspaces and unscoped items', ''));
    window.OriVaultRecovery.locations(places);
    filterPlaces();
    for (const detail of section.querySelectorAll('details[open]')) detail.open = false;
    renderStatus({ available: false, locked: true });
  }

  function currentVaultID() {
    return String(selectedVaultID || '').trim();
  }

  function currentVault() {
    return vaults.find(item => item.id === currentVaultID()) || null;
  }

  function syncDialogBodyState() {
    const dialog = activePageDialog();
    document.body.classList.toggle('vault-page-dialog-open', Boolean(dialog));
    if (dialog) {
      dialog.setAttribute('tabindex', '-1');
      document.querySelectorAll('.navbar, .main-content-wrapper').forEach(root => {
        if (!inertRoots.has(root)) inertRoots.set(root, root.inert);
        root.inert = true;
      });
    } else {
      inertRoots.forEach((inert, root) => {
        root.inert = inert;
      });
      inertRoots.clear();
    }
    pageDialogOverlays.forEach(overlay => {
      if (overlay?.hidden) overlay.querySelector('.vault-page-dialog-feedback')?.remove();
    });
  }

  function vaultRecordCount(vaultItem) {
    const count = Number(vaultItem?.record_count || 0);
    return Number.isFinite(count) ? count : 0;
  }

  function vaultDisplayLabel(vaultItem) {
    if (!vaultItem) {
      return 'Vault';
    }
    return `${String(vaultItem.name || 'Vault')}`;
  }

  function vaultStorageMode(vaultItem) {
    return String(vaultItem?.storage_mode || 'managed').trim() || 'managed';
  }

  function vaultStorageModeLabel(vaultItem) {
    return vaultStorageMode(vaultItem) === 'custom_dir' ? 'Custom location' : 'Managed by Ori';
  }

  function vaultLocationSummary(vaultItem) {
    return String(vaultItem?.location_summary || '').trim();
  }

  function vaultIsMissing(vaultItem) {
    return Boolean(vaultItem?.file_missing);
  }

  function createStorageMode() {
    return String(createStorageModeInput?.value || 'managed').trim() || 'managed';
  }

  async function browseForFolderPath(title, button) {
    setButtonLoading(button, true, 'Selecting...');
    try {
      const response = await fetch('/api/folder-picker/select-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title })
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to open folder picker');
      }

      if (result.selected && result.path) {
        return String(result.path || '').trim();
      }
      return '';
    } finally {
      setButtonLoading(button, false);
    }
  }

  function syncCreateStorageInputs() {
    const mode = createStorageMode();
    const customDirectory = String(createStorageDirectoryInput?.value || '').trim();

    if (createCustomStorageFields) {
      createCustomStorageFields.hidden = mode !== 'custom_dir';
    }

    if (createStoragePreviewEl) {
      if (mode !== 'custom_dir') {
        createStoragePreviewEl.textContent =
          'Ori will store this vault as a managed vault folder inside the configured Vault Directory.';
      } else if (!customDirectory) {
        createStoragePreviewEl.textContent =
          'Choose a folder. Ori will create a vault package such as <new-vault-id>.orivault/vault.db inside it.';
      } else {
        createStoragePreviewEl.textContent = `Ori will create ${customDirectory}/<new-vault-id>.orivault/vault.db and keep that package structure stable for relink and recovery flows.`;
      }
    }
  }

  function canImportIntoCurrentVault() {
    return window.OriVaultRecovery.canRestoreInto(currentVault(), vaultStatus);
  }

  function vaultURL(path, vaultID = currentVaultID()) {
    const normalizedVaultID = String(vaultID || '').trim();
    if (!normalizedVaultID) {
      return path;
    }

    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}vault_id=${encodeURIComponent(normalizedVaultID)}`;
  }

  async function apiRequest(url, options = {}) {
    const check = view.guard();
    const isFormData = options.body instanceof window.FormData;
    const config = {
      cache: 'no-store',
      signal: options.signal,
      method: options.method || 'GET',
      headers: {
        ...(options.headers || {})
      }
    };

    if (options.body !== undefined && config.method !== 'GET') {
      if (isFormData) {
        config.body = options.body;
      } else {
        config.headers['Content-Type'] = 'application/json';
        config.body = JSON.stringify(options.body);
      }
    }

    const response = await fetch(url, config);
    const contentType = response.headers.get('content-type') || '';
    let data = null;

    if (contentType.includes('application/json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      data = text ? { error: text } : {};
    }

    check();
    if (!response.ok) {
      throw window.OriVaultRecovery.refusal(response, data);
    }

    return data;
  }

  function _readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        resolve(String(reader.result || ''));
      };

      reader.onerror = () => {
        reject(new Error(`Failed to read file "${String(file?.name || 'import bundle')}".`));
      };

      reader.readAsText(file);
    });
  }

  function parseTags(rawValue) {
    return String(rawValue || '')
      .split(',')
      .map(tag => tag.trim())
      .filter(Boolean);
  }

  function prettyPayload(payload) {
    if (payload === undefined || payload === null) {
      return '{}';
    }
    try {
      return JSON.stringify(payload, null, 2);
    } catch (error) {
      console.error('Failed to pretty-print vault payload:', error);
      return '{}';
    }
  }

  function formatBytes(value) {
    const bytes = Number(value || 0);
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return '0 B';
    }

    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }

    const digits = size >= 10 || unitIndex === 0 ? 0 : 1;
    return `${size.toFixed(digits)} ${units[unitIndex]}`;
  }

  function attachmentKindForMimeType(mimeType) {
    return String(mimeType || '')
      .toLowerCase()
      .startsWith('image/')
      ? 'image'
      : 'file';
  }

  function attachmentIcon(kind) {
    if (kind === 'image') {
      return '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21,19V5A2,2 0 0,0 19,3H5A2,2 0 0,0 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19M8.5,11A1.5,1.5 0 0,1 10,12.5A1.5,1.5 0 0,1 8.5,14A1.5,1.5 0 0,1 7,12.5A1.5,1.5 0 0,1 8.5,11M5,19L8,15L10.5,18L14,13.5L19,19H5Z"/></svg>';
    }

    return '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M13,9V3.5L18.5,9H13Z"/></svg>';
  }

  function generateAttachmentID() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }

    return `attachment-${Date.now()}-${String(Math.random()).slice(2, 8)}`;
  }

  function normalizeEntryAttachment(item) {
    if (!item || typeof item !== 'object') {
      return null;
    }

    const file = item.file instanceof File ? item.file : null;
    const name = String(item.name || file?.name || '').trim();
    const contentBase64 = String(item.content_base64 || item.base64_data || '').trim();
    const downloadURL = String(item.download_url || item.downloadURL || '').trim();
    if (!name || (!file && !contentBase64 && !downloadURL)) {
      return null;
    }

    const mimeType =
      String(item.mime_type || item.mimeType || file?.type || 'application/octet-stream').trim() ||
      'application/octet-stream';
    const sizeBytes = Number(
      item.size_bytes ?? item.size ?? file?.size ?? base64ByteLength(contentBase64)
    );

    return {
      id: String(item.id || generateAttachmentID()),
      name,
      mime_type: mimeType,
      size_bytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
      kind: String(item.kind || '').trim() || attachmentKindForMimeType(mimeType),
      content_base64: contentBase64 || undefined,
      download_url: downloadURL || undefined,
      file: file || undefined
    };
  }

  function cloneEntryAttachment(item) {
    const normalized = normalizeEntryAttachment(item);
    return normalized ? { ...normalized } : null;
  }

  function cloneEntryAttachments(items) {
    return (Array.isArray(items) ? items : []).map(cloneEntryAttachment).filter(Boolean);
  }

  function entryAttachmentsFromPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return [];
    }

    return Array.isArray(payload.attachments)
      ? payload.attachments.map(normalizeEntryAttachment).filter(Boolean)
      : [];
  }

  function payloadWithoutAttachments(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return payload;
    }

    const next = {};
    Object.keys(payload).forEach(key => {
      if (key !== 'attachments') {
        next[key] = payload[key];
      }
    });
    return next;
  }

  function payloadForPreview(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return payload;
    }

    const next = payloadWithoutAttachments(payload);
    const attachments = entryAttachmentsFromPayload(payload);
    if (attachments.length) {
      next.attachments = attachments.map(item => ({
        id: item.id,
        name: item.name,
        mime_type: item.mime_type,
        size_bytes: item.size_bytes,
        kind: item.kind
      }));
    }
    return next;
  }

  function attachmentDataURL(attachment) {
    const downloadURL = String(attachment?.download_url || '').trim();
    if (downloadURL) {
      return downloadURL;
    }

    const mimeType =
      String(attachment?.mime_type || 'application/octet-stream').trim() ||
      'application/octet-stream';
    const contentBase64 = String(attachment?.content_base64 || '').trim();
    return contentBase64 ? `data:${mimeType};base64,${contentBase64}` : '';
  }

  function base64ByteLength(value) {
    const normalized = String(value || '')
      .trim()
      .replace(/\s+/g, '');
    if (!normalized) {
      return 0;
    }

    const paddingMatch = normalized.match(/=+$/);
    const padding = paddingMatch ? paddingMatch[0].length : 0;
    return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding);
  }

  function attachmentBlob(attachment) {
    const normalized = normalizeEntryAttachment(attachment);
    if (!normalized) {
      throw new Error('That attachment could not be prepared.');
    }

    if (normalized.file instanceof File) {
      return normalized.file;
    }

    const contentBase64 = String(normalized.content_base64 || '').trim();
    if (!contentBase64) {
      throw new Error('That attachment is missing file content.');
    }

    const binary = window.atob(contentBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return new Blob([bytes], {
      type: normalized.mime_type || 'application/octet-stream'
    });
  }

  function hasStoredAttachment(attachment) {
    return Boolean(String(attachment?.download_url || '').trim());
  }

  function _readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };

      reader.onerror = () => {
        reject(new Error(`Failed to read file "${String(file?.name || 'attachment')}".`));
      };

      reader.readAsDataURL(file);
    });
  }

  function totalAttachmentBytes(attachments) {
    return (Array.isArray(attachments) ? attachments : []).reduce((total, attachment) => {
      return total + Number(attachment?.size_bytes || 0);
    }, 0);
  }

  function renderEntryAttachments() {
    if (!entryAttachmentsList) {
      return;
    }

    if (!entryAttachments.length) {
      entryAttachmentsList.innerHTML =
        '<div class="vault-modal-attachments-empty">No files or images attached yet.</div>';
      return;
    }

    entryAttachmentsList.innerHTML = entryAttachments
      .map(attachment => {
        return `
        <div class="vault-modal-attachment-item">
          <div class="vault-modal-attachment-item-main">
            <span class="vault-modal-attachment-icon">${attachmentIcon(attachment.kind)}</span>
            <div class="vault-modal-attachment-copy">
              <div class="vault-modal-attachment-name">${escapeHTML(attachment.name)}</div>
              <div class="vault-modal-attachment-meta">${escapeHTML([attachment.kind === 'image' ? 'Image' : 'File', formatBytes(attachment.size_bytes)].join(' • '))}</div>
            </div>
          </div>
          <button type="button" class="modern-btn modern-btn-secondary vault-modal-attachment-remove" data-action="remove-entry-attachment" data-attachment-id="${escapeHTML(attachment.id)}">Remove</button>
        </div>
      `;
      })
      .join('');
  }

  async function addEntryAttachments(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) {
      return;
    }

    const nextAttachments = entryAttachments.slice();
    const rejected = [];

    if (nextAttachments.length >= MAX_ENTRY_ATTACHMENTS) {
      showInlineAlert(
        `You can attach up to ${String(MAX_ENTRY_ATTACHMENTS)} files per vault entry.`,
        'warning'
      );
      return;
    }

    for (const file of files) {
      if (nextAttachments.length >= MAX_ENTRY_ATTACHMENTS) {
        rejected.push(file.name);
        continue;
      }

      const projectedBytes = totalAttachmentBytes(nextAttachments) + Number(file.size || 0);
      if (projectedBytes > MAX_ENTRY_ATTACHMENT_BYTES) {
        rejected.push(file.name);
        continue;
      }

      nextAttachments.push({
        id: generateAttachmentID(),
        name: String(file.name || 'attachment'),
        mime_type: String(file.type || 'application/octet-stream'),
        size_bytes: Number(file.size || 0),
        kind: attachmentKindForMimeType(file.type),
        file
      });
    }

    entryAttachments = nextAttachments;
    renderEntryAttachments();

    if (entryAttachmentsInput) {
      entryAttachmentsInput.value = '';
    }

    if (rejected.length) {
      showInlineAlert(
        `Some attachments were skipped. Entries support up to ${String(MAX_ENTRY_ATTACHMENTS)} files and ${formatBytes(MAX_ENTRY_ATTACHMENT_BYTES)} total.`,
        'warning'
      );
      return;
    }

    showInlineAlert('');
  }

  function removeEntryAttachment(attachmentID) {
    entryAttachments = entryAttachments.filter(item => item.id !== attachmentID);
    renderEntryAttachments();
  }

  function entrySimplePayload(type, content) {
    const normalized = normalizeRecordType(type);
    const value = String(content || '').trim();

    if (!value) {
      return {};
    }

    if (normalized === 'email_snippet') {
      return { body: value };
    }

    if (normalized === 'secret') {
      return { value: value };
    }

    return { note: value };
  }

  function entryContentFromPayload(type, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return '';
    }

    const normalized = normalizeRecordType(type);

    if (normalized === 'email_snippet') {
      return String(payload.body || '').trim();
    }

    if (normalized === 'secret') {
      return String(payload.value || '').trim();
    }

    return String(payload.note || '').trim();
  }

  function defaultPayloadValue(type) {
    const normalized = normalizeRecordType(type);

    if (normalized === 'email_snippet') {
      return '{\n  "subject": "",\n  "body": ""\n}';
    }

    if (normalized === 'secret') {
      return '{\n  "value": ""\n}';
    }

    return '{\n  "note": ""\n}';
  }

  function isDefaultPayloadTemplate(raw) {
    const normalized = String(raw || '').trim();
    return (
      !normalized ||
      ['personal_note', 'email_snippet', 'secret'].some(type => {
        return normalized === defaultPayloadValue(type);
      })
    );
  }

  function entryLabelPlaceholder(type) {
    const normalized = normalizeRecordType(type);

    if (normalized === 'email_snippet') {
      return 'Tax reply, landlord update, important follow-up';
    }

    if (normalized === 'secret') {
      return 'Bank login, Wi-Fi password, recovery code';
    }

    return 'Passport note, tax reminder, emergency contact';
  }

  function entryContentPlaceholder(type) {
    const normalized = normalizeRecordType(type);

    if (normalized === 'email_snippet') {
      return 'Paste the email text or the key excerpt you want to keep.';
    }

    if (normalized === 'secret') {
      return 'Paste the password, code, or secret text you want to store.';
    }

    return 'Write the private details you want to keep encrypted.';
  }

  function simplePayloadKey(type) {
    const normalized = normalizeRecordType(type);

    if (normalized === 'email_snippet') {
      return 'body';
    }

    if (normalized === 'secret') {
      return 'value';
    }

    return 'note';
  }

  function canUseSimpleEntryComposer(type, payload) {
    if (payload === undefined || payload === null) {
      return true;
    }

    if (typeof payload !== 'object' || Array.isArray(payload)) {
      return false;
    }

    const keys = Object.keys(payload);
    if (!keys.length) {
      return true;
    }

    const key = simplePayloadKey(type);
    const dataKeys = keys.filter(item => item !== 'attachments');

    if (!dataKeys.length) {
      return true;
    }

    return dataKeys.length === 1 && dataKeys[0] === key && typeof payload[key] === 'string';
  }

  function syncEntryComposerPresentation() {
    const normalizedType = normalizeRecordType(entryTypeInput?.value || 'personal_note');
    const useJSON = Boolean(entryJsonModeInput?.checked);

    if (entryComposerLabel) {
      entryComposerLabel.textContent = useJSON ? 'Structured payload' : 'Private content';
      entryComposerLabel.setAttribute('for', useJSON ? 'vaultEntryPayload' : 'vaultEntryContent');
    }

    if (entryLabelInput) {
      entryLabelInput.placeholder = entryLabelPlaceholder(normalizedType);
    }

    if (entryContentInput) {
      entryContentInput.placeholder = entryContentPlaceholder(normalizedType);
    }

    if (entryContentHelp) {
      entryContentHelp.textContent = useJSON
        ? 'Use JSON only if you want named fields or nested data.'
        : 'Write normal text here. Ori will turn it into an encrypted record for you.';
    }

    if (entryContentField) {
      entryContentField.hidden = useJSON;
    }

    if (entryPayloadField) {
      entryPayloadField.hidden = !useJSON;
    }

    if (useJSON && entryPayloadInput) {
      const rawPayload = String(entryPayloadInput.value || '').trim();
      if (isDefaultPayloadTemplate(rawPayload)) {
        const content = String(entryContentInput?.value || '').trim();
        entryPayloadInput.value = content
          ? prettyPayload(entrySimplePayload(normalizedType, content))
          : defaultPayloadValue(normalizedType);
      }
    } else if (!useJSON && entryContentInput) {
      const currentContent = String(entryContentInput.value || '').trim();
      const rawPayload = String(entryPayloadInput?.value || '').trim();
      if (!currentContent && rawPayload) {
        try {
          const payload = JSON.parse(rawPayload);
          const extracted = entryContentFromPayload(normalizedType, payload);
          if (extracted) {
            entryContentInput.value = extracted;
          }
        } catch (error) {
          // Leave the plain-text composer blank when the payload is intentionally custom.
        }
      }
    }
  }

  function downloadAttachment(attachment) {
    const normalized = normalizeEntryAttachment(attachment);
    if (!normalized) {
      showInlineAlert('That attachment could not be opened.', 'warning');
      return;
    }

    const link = document.createElement('a');
    const objectURL =
      normalized.file instanceof File ? window.URL.createObjectURL(normalized.file) : '';
    link.href = objectURL || attachmentDataURL(normalized);
    link.download = normalized.name || 'vault-attachment';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (objectURL) {
      window.setTimeout(() => {
        window.URL.revokeObjectURL(objectURL);
      }, 0);
    }
  }

  function prettyDate(value) {
    if (!value) {
      return 'Not available';
    }

    try {
      return new Date(value).toLocaleString();
    } catch (error) {
      return String(value);
    }
  }

  function normalizeRecordType(type) {
    return (
      String(type || '')
        .trim()
        .toLowerCase() || 'personal_note'
    );
  }

  function recordTypeLabel(type) {
    const normalized = normalizeRecordType(type);
    return TYPE_META[normalized]?.label || normalized.replaceAll('_', ' ');
  }

  function normalizeEmailProvider(provider) {
    return String(provider || '')
      .trim()
      .toLowerCase()
      .replaceAll('-', '_');
  }

  function emailProviderLabel(provider) {
    const normalized = normalizeEmailProvider(provider);
    return EMAIL_PROVIDER_META[normalized] || normalized.replaceAll('_', ' ');
  }

  function normalizeEmailAuthType(authType) {
    return String(authType || '')
      .trim()
      .toLowerCase();
  }

  function emailAuthTypeLabel(authType) {
    const normalized = normalizeEmailAuthType(authType);
    return EMAIL_AUTH_TYPE_META[normalized] || normalized.replaceAll('_', ' ');
  }

  function isNativeOAuthProvider(provider) {
    const normalized = normalizeEmailProvider(provider);
    return normalized === 'gmail' || normalized === 'microsoft';
  }

  function oauthProviderButtonLabel(provider) {
    const normalized = normalizeEmailProvider(provider);
    if (normalized === 'gmail') {
      return 'Google';
    }
    if (normalized === 'microsoft') {
      return 'Microsoft';
    }
    return emailProviderLabel(normalized);
  }

  function currentEmailOAuthProviderStatus(provider = emailAccountProviderInput?.value) {
    const normalized = normalizeEmailProvider(provider);
    const fallbackReason = emailOAuthProviderLoadError
      ? emailOAuthProviderLoadError
      : isNativeOAuthProvider(normalized)
        ? `Checking ${oauthProviderButtonLabel(normalized)} OAuth availability...`
        : 'This provider uses manual credentials or advanced token import.';

    return (
      emailOAuthProviders[normalized] || {
        provider: normalized,
        label: oauthProviderButtonLabel(normalized),
        connect_supported: isNativeOAuthProvider(normalized),
        enabled: false,
        reason: fallbackReason
      }
    );
  }

  function currentEmailOAuthConnectMode() {
    return (
      normalizeEmailAuthType(emailAccountAuthTypeInput?.value) === 'oauth2' &&
      isNativeOAuthProvider(emailAccountProviderInput?.value)
    );
  }

  function emailAccountHasStoredConnection(account) {
    const state = currentEmailAccountSecretState(account);
    const authType = normalizeEmailAuthType(account?.auth_type);
    if (authType === 'oauth2') {
      return Boolean(state.has_refresh_token || state.has_access_token);
    }
    if (authType === 'password' || authType === 'app_password') {
      return Boolean(state.has_password);
    }
    return false;
  }

  function emailAccountConnectionChip(account) {
    const authType = normalizeEmailAuthType(account?.auth_type);
    const isConnected = emailAccountHasStoredConnection(account);

    if (authType === 'oauth2') {
      return isConnected
        ? '<span class="vault-page-email-chip is-success">Connected</span>'
        : '<span class="vault-page-email-chip is-warning">Needs connection</span>';
    }

    if (authType === 'app_password') {
      return isConnected
        ? '<span class="vault-page-email-chip is-success">App password stored</span>'
        : '<span class="vault-page-email-chip is-warning">Needs app password</span>';
    }

    if (authType === 'password') {
      return isConnected
        ? '<span class="vault-page-email-chip is-success">Password stored</span>'
        : '<span class="vault-page-email-chip is-warning">Needs password</span>';
    }

    return '';
  }

  function parseOptionalPort(value) {
    const parsed = Number.parseInt(String(value || '').trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function _recordTypeFolderName(type) {
    const normalized = normalizeRecordType(type);
    return TYPE_META[normalized]?.folderName || recordTypeLabel(normalized);
  }

  function normalizeFolderPathInput(value) {
    const rawSegments = String(value || '')
      .replaceAll('\\', '/')
      .split('/');
    const segments = rawSegments.map(segment => segment.trim()).filter(Boolean);

    if (segments.some(segment => segment === '.' || segment === '..')) {
      throw new Error('Folder paths cannot contain "." or "..".');
    }

    return segments.join('/');
  }

  function folderNodePath(folderPath) {
    const normalized = normalizeFolderPathInput(folderPath);
    return normalized ? `folder:${normalized}` : ROOT_FOLDER_PATH;
  }

  function folderPathFromNodePath(nodePath) {
    const normalized = String(nodePath || '').trim();
    if (!normalized || normalized === ROOT_FOLDER_PATH) {
      return '';
    }
    return normalized.startsWith('folder:') ? normalized.slice('folder:'.length) : normalized;
  }

  function folderPathSegments(folderPath) {
    const normalized = normalizeFolderPathInput(folderPath);
    return normalized ? normalized.split('/') : [];
  }

  function folderPathAncestors(folderPath) {
    const segments = folderPathSegments(folderPath);
    return segments.map((_, index) => segments.slice(0, index + 1).join('/'));
  }

  function folderNameFromPath(folderPath) {
    const segments = folderPathSegments(folderPath);
    return segments[segments.length - 1] || vaultDisplayLabel(currentVault()) || 'Vault Root';
  }

  function selectedFolderRelativePath() {
    return folderPathFromNodePath(selectedFolderPath);
  }

  function joinFolderPath(basePath, nextPath) {
    const normalizedBase = normalizeFolderPathInput(basePath);
    const normalizedNext = normalizeFolderPathInput(nextPath);

    if (!normalizedBase) {
      return normalizedNext;
    }
    if (!normalizedNext) {
      return normalizedBase;
    }
    return `${normalizedBase}/${normalizedNext}`;
  }

  function fileTypeIcon(type) {
    const normalized = normalizeRecordType(type);

    if (normalized === 'secret') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12,1A5,5 0 0,1 17,6V8H18A2,2 0 0,1 20,10V21A2,2 0 0,1 18,23H6A2,2 0 0,1 4,21V10A2,2 0 0,1 6,8H7V6A5,5 0 0,1 12,1M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3M12,12A2,2 0 0,0 10,14A2,2 0 0,0 11,15.73V18H13V15.73A2,2 0 0,0 14,14A2,2 0 0,0 12,12Z"/></svg>';
    }

    if (normalized === 'email_snippet') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4,4H20A2,2 0 0,1 22,6V18A2,2 0 0,1 20,20H4A2,2 0 0,1 2,18V6A2,2 0 0,1 4,4M4,6V8L12,13L20,8V6L12,11L4,6M4,18H20V10.5L12,15.5L4,10.5V18Z"/></svg>';
    }

    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M13,9V3.5L18.5,9H13Z"/></svg>';
  }

  function folderIcon() {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10,4H4A2,2 0 0,0 2,6V18A2,2 0 0,0 4,20H20A2,2 0 0,0 22,18V8A2,2 0 0,0 20,6H12L10,4Z"/></svg>';
  }

  function parsePayloadInput() {
    const useJSON = Boolean(entryJsonModeInput?.checked);
    if (!useJSON) {
      return entrySimplePayload(entryTypeInput?.value, entryContentInput?.value);
    }

    const raw = String(entryPayloadInput?.value || '').trim();
    if (!raw) {
      return {};
    }

    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new Error('Payload must be valid JSON.');
    }
  }

  function showInlineAlert(message, type = 'info', stays = false) {
    window.clearTimeout(showInlineAlert.timeoutId);
    if (!message) {
      if (alertsEl) alertsEl.innerHTML = '';
      pageDialogOverlays.forEach(overlay =>
        overlay?.querySelector('.vault-page-dialog-feedback')?.remove()
      );
      return;
    }

    // Validation and save feedback must remain inside the active custom dialog,
    // not behind its backdrop or above its decisions in a fixed toast stack.
    const dialog = activePageDialog();
    let host = alertsEl;
    if (dialog) {
      host = dialog.querySelector('.vault-page-dialog-feedback');
      if (!host) {
        host = document.createElement('div');
        host.className = 'vault-page-alerts vault-page-dialog-feedback';
        host.setAttribute('aria-live', 'polite');
        dialog.prepend(host);
      }
    }
    if (!host) {
      notify(message, type);
      return;
    }

    const classes = {
      success: 'alert-success',
      error: 'alert-danger',
      warning: 'alert-warning',
      info: 'alert-info'
    };

    host.innerHTML = `
      <div class="alert ${classes[type] || classes.info}" role="${type === 'error' || type === 'warning' ? 'alert' : 'status'}">
        ${escapeHTML(message)}
      </div>
    `;

    if (dialog) {
      host.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (!stays) {
      showInlineAlert.timeoutId = window.setTimeout(() => {
        host.innerHTML = '';
      }, 5000);
    }
  }

  function syncImportControls() {
    const canImportCurrent = canImportIntoCurrentVault();

    if (importModeCurrentOption) {
      importModeCurrentOption.disabled = !canImportCurrent;
      importModeCurrentOption.hidden = !canImportCurrent;
    }

    if (importModeInput) {
      if (!canImportCurrent && importModeInput.value === 'current') {
        importModeInput.value = 'new';
      }
      if (!importModeInput.value) {
        importModeInput.value = 'new';
      }
    }

    const mode = importModeInput?.value === 'current' && canImportCurrent ? 'current' : 'new';
    if (importCurrentHint) {
      importCurrentHint.hidden = mode !== 'current';
      importCurrentHint.textContent =
        mode === 'current'
          ? `The selected vault "${vaultDisplayLabel(currentVault())}" is unlocked and ready for imported records.`
          : 'The selected vault must already be unlocked before Ori can import records into it.';
    }

    if (importCreateFields) {
      importCreateFields.hidden = mode !== 'new';
    }
  }

  function syncUnlockDialog() {
    if (!unlockOverlay) {
      return;
    }

    const selectedVault = currentVault();
    const vaultLabel = vaultDisplayLabel(selectedVault);
    const canShow = Boolean(vaultStatus?.available && vaultStatus?.locked);

    if (unlockDialogVaultName) {
      unlockDialogVaultName.textContent = vaultLabel;
    }

    if (unlockDialogDescription) {
      const target = {
        access: 'review permissions',
        backup: 'manage backups',
        settings: 'manage this vault'
      }[arrival.get('tab')];
      unlockDialogDescription.textContent = `Unlock to ${target || 'view your private workspaces and saved items'}.`;
    }

    if (canShow && unlockOverlay.hidden) window.scrollTo({ top: 0, behavior: 'instant' });
    unlockOverlay.hidden = !canShow;

    if (!canShow && unlockPasswordInput) {
      unlockFeedback.replaceChildren();
      unlockPasswordInput.value = '';
      unlockPasswordInput.type = 'password';
    }

    syncDialogBodyState();
  }

  // A password that waits is taken back when its panel closes.
  let unlocking = null;

  function closeUnlockDialog() {
    unlocking?.abort();
    unlockPasswordInput.value = '';
    unlockPasswordInput.type = 'password';
  }

  function resetCreateForm() {
    if (newVaultNameInput) newVaultNameInput.value = '';
    if (newVaultDescriptionInput) newVaultDescriptionInput.value = '';
    if (createStorageModeInput) createStorageModeInput.value = 'managed';
    if (createStorageDirectoryInput) createStorageDirectoryInput.value = '';
    if (newVaultPasswordInput) newVaultPasswordInput.value = '';
    if (confirmVaultPasswordInput) confirmVaultPasswordInput.value = '';
    syncCreateStorageInputs();
  }

  function syncCreateDialog() {
    if (!createOverlay) {
      return;
    }

    const hasVaults = vaults.length > 0;
    const canShow = Boolean(createDialogOpen);

    if (createDialogDescription) {
      createDialogDescription.textContent = hasVaults
        ? 'Create a separately encrypted vault with its own password. New vault folders are saved in the configured Vault Directory.'
        : 'Start with one encrypted vault. Each vault has its own password and protected record set, and new vault folders are saved in the configured Vault Directory.';
    }

    createOverlay.hidden = !canShow;

    if (!canShow && createVaultSpaceBtn && !createVaultSpaceBtn.dataset.originalLabel) {
      resetCreateForm();
    }

    syncCreateStorageInputs();
    syncDialogBodyState();
  }

  function closeCreateDialog(options = {}) {
    createDialogOpen = false;
    syncCreateDialog();

    if (options.restoreFocus !== false) {
      window.requestAnimationFrame(() => {
        openCreateDialogBtn?.focus();
      });
    }
  }

  function openCreateDialog() {
    closeUnlockDialog({ restoreFocus: false });
    closeExportDialog({ restoreFocus: false });
    closeImportDialog({ restoreFocus: false });
    closeVaultEditor({ restoreFocus: false });
    createDialogOpen = true;
    syncCreateDialog();
    window.requestAnimationFrame(() => {
      newVaultNameInput?.focus();
    });
  }

  function resetExportForm() {
    if (exportWorkspaceInput) exportWorkspaceInput.value = '';
    if (exportPasswordInput) exportPasswordInput.value = '';
    if (exportVaultPasswordInput) exportVaultPasswordInput.value = '';
    if (exportConfirmInput) exportConfirmInput.checked = false;
  }

  function syncExportDialog() {
    if (!exportOverlay) {
      return;
    }

    const selectedVault = currentVault();
    const vaultLabel = vaultDisplayLabel(selectedVault);
    const canShow = Boolean(exportDialogOpen && currentVaultID());

    if (exportDialogVaultName) {
      exportDialogVaultName.textContent = vaultLabel;
    }

    if (exportDialogDescription) {
      exportDialogDescription.textContent = `Create a password-protected export bundle for ${vaultLabel} so it can be moved or archived safely.`;
    }

    exportOverlay.hidden = !canShow;

    if (!canShow && exportBtn && !exportBtn.dataset.originalLabel) {
      resetExportForm();
    }

    syncDialogBodyState();
  }

  function closeExportDialog(options = {}) {
    exportDialogOpen = false;
    syncExportDialog();
    resetExportForm();

    if (options.restoreFocus !== false) {
      window.requestAnimationFrame(() => {
        openExportDialogBtn?.focus();
      });
    }
  }

  function openExportDialog() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before exporting.', 'warning');
      return;
    }

    if (window.OriVaultRecovery.opensItself(currentVault(), vaultStatus)) {
      showInlineAlert(window.OriVaultRecovery.notExported, 'info');
      return;
    }

    if (!vaultStatus?.available || vaultStatus.locked) {
      showInlineAlert('Unlock the selected vault before exporting it.', 'warning');
      return;
    }

    closeUnlockDialog({ restoreFocus: false });
    closeCreateDialog({ restoreFocus: false });
    closeImportDialog({ restoreFocus: false });
    closeVaultEditor({ restoreFocus: false });
    exportDialogOpen = true;
    syncExportDialog();
    window.requestAnimationFrame(() => {
      exportVaultPasswordInput?.focus();
    });
  }

  function resetImportForm() {
    if (importFileInput) importFileInput.value = '';
    if (importFileName) importFileName.textContent = 'No import file selected yet.';
    if (importPasswordInput) importPasswordInput.value = '';
    if (importModeInput) importModeInput.value = 'new';
    if (importVaultNameInput) importVaultNameInput.value = '';
    if (importVaultDescriptionInput) importVaultDescriptionInput.value = '';
    if (importVaultPasswordInput) importVaultPasswordInput.value = '';
    if (importConfirmVaultPasswordInput) importConfirmVaultPasswordInput.value = '';
  }

  function syncImportDialog() {
    if (!importOverlay) {
      return;
    }

    syncImportControls();

    const currentVaultName = vaultDisplayLabel(currentVault());
    const mode =
      importModeInput?.value === 'current' && canImportIntoCurrentVault() ? 'current' : 'new';
    const canShow = Boolean(importDialogOpen);

    if (importDialogDescription) {
      importDialogDescription.textContent =
        mode === 'current'
          ? `Import the encrypted bundle into ${currentVaultName}. The selected vault stays unlocked while Ori writes the restored records.`
          : 'Import the encrypted bundle into a freshly created vault with its own Ori password.';
    }

    importOverlay.hidden = !canShow;

    if (!canShow && importBtn && !importBtn.dataset.originalLabel) {
      resetImportForm();
      syncImportControls();
    }

    syncDialogBodyState();
  }

  function closeImportDialog(options = {}) {
    importRevision++;
    importDialogOpen = false;
    resetImportForm();
    syncImportDialog();

    if (options.restoreFocus !== false) {
      window.requestAnimationFrame(() => {
        openImportDialogBtn?.focus();
      });
    }
  }

  function openImportDialog() {
    closeUnlockDialog({ restoreFocus: false });
    closeCreateDialog({ restoreFocus: false });
    closeExportDialog({ restoreFocus: false });
    closeVaultEditor({ restoreFocus: false });
    importDialogOpen = true;
    syncImportDialog();
    window.requestAnimationFrame(() => {
      importChooseFileBtn?.focus();
    });
  }

  function syncEditorDialog() {
    if (!editorOverlay || !editorPanel) {
      return;
    }

    const vaultLabel = vaultDisplayLabel(currentVault());
    const editing = Boolean(selectedRecord?.id);
    const recordLabel = String(selectedRecord?.label || '').trim();
    const canShow = Boolean(
      editorDialogOpen && vaultStatus?.available && !vaultStatus?.locked && currentVaultID()
    );

    if (editorTitleEl) {
      editorTitleEl.textContent = editing ? 'Edit Vault Item' : 'New Vault Item';
    }

    if (editorDescriptionEl) {
      editorDescriptionEl.textContent = editing
        ? `Update ${recordLabel || 'this vault item'} in ${vaultLabel}.`
        : 'Add a private item, choose the folder it belongs in, and only open advanced details if you need them.';
    }

    if (saveEntryBtn && !saveEntryBtn.dataset.originalLabel) {
      saveEntryBtn.textContent = editing ? 'Update Entry' : 'Save Entry';
    }

    if (resetEntryBtn) {
      resetEntryBtn.textContent = editing ? 'Reset Changes' : 'Clear';
    }

    if (!canShow) {
      editorDialogOpen = false;
    }

    editorOverlay.hidden = !canShow;
    editorPanel.hidden = !canShow;
    if (canShow) {
      syncEntryComposerPresentation();
      renderEntryAttachments();
      if (entryLabelInput) {
        entryLabelInput.setAttribute('aria-label', `Label for ${vaultLabel}`);
      }
    }
    syncDialogBodyState();
  }

  function closeVaultEditor(options = {}) {
    if (editorPanel.inert && options.restoreFocus !== false) return;
    const editing = editorDialogOpen;
    editorDialogOpen = false;
    syncEditorDialog();
    if (editing) {
      const previous = selectedRecord;
      clearRecordForm({ preserveStatus: true, refreshExplorer: false });
      selectedRecord = previous;
      renderExplorerPreview();
    }

    if (options.restoreFocus !== false) {
      window.requestAnimationFrame(() => {
        const focusTarget =
          explorerPreviewEl.querySelector('.pv-row.is-selected') || explorerAddBtn;
        focusTarget?.focus();
      });
    }
  }

  function syncPageDialogs() {
    syncUnlockDialog();
    syncCreateDialog();
    syncExportDialog();
    syncImportDialog();
    syncEditorDialog();
  }

  function renderVaultSpaces() {
    if (!vaults.length) {
      if (editVaultNameInput) editVaultNameInput.value = '';
      if (editVaultDescriptionInput) editVaultDescriptionInput.value = '';
      if (storageStatusSummaryEl)
        storageStatusSummaryEl.textContent = 'Create a vault to review its storage location.';
      if (storageLocationSummaryEl)
        storageLocationSummaryEl.textContent =
          'Ori-managed or custom vault-folder details will appear here.';
      if (renameVaultBtn) renameVaultBtn.disabled = true;
      if (relinkVaultBtn) relinkVaultBtn.disabled = true;
      if (deleteVaultBtn) deleteVaultBtn.disabled = true;
      syncImportControls();
      syncPageDialogs();
      return;
    }

    const selectedVault = currentVault();
    if (!selectedVault) {
      if (editVaultNameInput) editVaultNameInput.value = '';
      if (editVaultDescriptionInput) editVaultDescriptionInput.value = '';
      if (storageStatusSummaryEl)
        storageStatusSummaryEl.textContent = 'Select a vault to inspect its storage location.';
      if (storageLocationSummaryEl) storageLocationSummaryEl.textContent = '';
      if (renameVaultBtn) renameVaultBtn.disabled = true;
      if (relinkVaultBtn) relinkVaultBtn.disabled = true;
      if (deleteVaultBtn) deleteVaultBtn.disabled = true;
      syncImportControls();
      syncPageDialogs();
      return;
    }

    const verified =
      vaultStatus?.vault_id === selectedVault.id && vaultStatus.available && !vaultStatus.locked;
    if (editVaultNameInput) {
      editVaultNameInput.value = selectedVault.name || '';
      editVaultNameInput.disabled = false;
    }
    if (editVaultDescriptionInput) {
      editVaultDescriptionInput.value = verified ? selectedVault.description || '' : '';
      editVaultDescriptionInput.disabled = false;
    }
    if (renameVaultBtn) {
      renameVaultBtn.disabled = false;
    }
    if (storageStatusSummaryEl) {
      storageStatusSummaryEl.textContent = vaultIsMissing(selectedVault)
        ? `${vaultStorageModeLabel(selectedVault)} • storage missing`
        : vaultStorageModeLabel(selectedVault);
    }
    if (storageLocationSummaryEl) {
      storageLocationSummaryEl.textContent = verified
        ? vaultLocationSummary(selectedVault) || 'Ori-managed vault folder'
        : '';
    }
    if (relinkVaultBtn) {
      relinkVaultBtn.disabled = !vaultIsMissing(selectedVault);
      relinkVaultBtn.title = vaultIsMissing(selectedVault)
        ? ''
        : 'Relink is available when the selected vault folder is missing.';
    }
    if (deleteVaultBtn) {
      deleteVaultBtn.disabled = false;
      deleteVaultBtn.title = '';
    }
    syncImportControls();
    syncPageDialogs();
  }

  async function loadVaults() {
    const check = view.guard();
    catalogReady = false;
    const data = await apiRequest('/api/vault/vaults');
    if (!Array.isArray(data.vaults)) throw new Error('Vault list unavailable.');
    const id = await window.OriPrivateHome.viewed(data.vaults, selectedVaultID);
    check();
    vaults = data.vaults;
    catalogReady = true;
    selectedVaultID = id;
    if (selectedVaultID) {
      arrival.set('vault', selectedVaultID);
      history.replaceState(null, '', '#' + arrival);
    }
    renderVaultSpaces();
  }

  function switchVault(nextVaultID) {
    nextVaultID = String(nextVaultID || '').trim();
    if (!nextVaultID || nextVaultID === currentVaultID()) {
      renderVaultSpaces();
      renderFolderVaultTabs();
      return;
    }

    changeViewedVault(nextVaultID);
    refreshVault();
  }

  async function createVaultSpace() {
    const name = String(newVaultNameInput?.value || '').trim();
    const description = String(newVaultDescriptionInput?.value || '').trim();
    const storageMode = createStorageMode();
    const storageDirectory = String(createStorageDirectoryInput?.value || '').trim();
    const password = String(newVaultPasswordInput?.value || '');
    const confirmPassword = String(confirmVaultPasswordInput?.value || '');

    if (!name) {
      showInlineAlert('New vault name is required before creating a vault.', 'warning');
      return;
    }
    if (!password.trim()) {
      showInlineAlert('A vault password is required before creating a vault.', 'warning');
      return;
    }
    if (password !== confirmPassword) {
      showInlineAlert('Vault password confirmation does not match.', 'warning');
      return;
    }
    if (storageMode === 'custom_dir' && !storageDirectory) {
      showInlineAlert('Choose a custom folder before creating this vault.', 'warning');
      return;
    }

    try {
      setButtonLoading(createVaultSpaceBtn, true, 'Creating vault');
      const response = await apiRequest('/api/vault/vaults', {
        method: 'POST',
        body: {
          name,
          description,
          vault_password: password,
          storage: {
            mode: storageMode,
            directory: storageDirectory
          }
        }
      });

      if (newVaultNameInput) newVaultNameInput.value = '';
      if (newVaultDescriptionInput) newVaultDescriptionInput.value = '';
      if (newVaultPasswordInput) newVaultPasswordInput.value = '';
      if (confirmVaultPasswordInput) confirmVaultPasswordInput.value = '';

      if (response?.vault?.id) changeViewedVault(response.vault.id);
      folderComposerOpen = false;
      closeCreateDialog({ restoreFocus: false });
      selectedFolderPath = ROOT_FOLDER_PATH;
      clearRecordForm({ refreshList: false, refreshExplorer: false });
      notify('Vault created.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to create vault:', error);
      showInlineAlert(error.message || 'Failed to create vault.', 'error');
    } finally {
      setButtonLoading(createVaultSpaceBtn, false);
    }
  }

  async function attachExistingVault() {
    try {
      const packageDirectory = await browseForFolderPath(
        'Select Existing .orivault Package',
        attachExistingBtn
      );
      if (!packageDirectory) return;
      const response = await apiRequest('/api/vault/vaults/attach', {
        method: 'POST',
        body: { package_directory: packageDirectory }
      });
      if (response?.vault?.id) changeViewedVault(response.vault.id);
      notify('Existing vault attached. Unlock it with its original password.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to attach vault:', error);
      showInlineAlert(
        error.message ||
          'Failed to attach the vault. Select its complete .orivault package folder.',
        'error'
      );
    }
  }

  async function updateVaultSpace() {
    const selectedVault = currentVault();
    if (!selectedVault) {
      showInlineAlert('Select a vault before updating its details.', 'warning');
      return;
    }

    const name = String(editVaultNameInput?.value || '').trim();
    const description = String(editVaultDescriptionInput?.value || '').trim();

    if (!name) {
      showInlineAlert('Vault name is required before saving changes.', 'warning');
      return;
    }

    try {
      setButtonLoading(renameVaultBtn, true, 'Saving vault');
      await apiRequest(`/api/vault/vaults/${encodeURIComponent(selectedVault.id)}`, {
        method: 'PATCH',
        body: {
          name,
          description
        }
      });
      notify('Vault details updated.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to update vault:', error);
      showInlineAlert(error.message || 'Failed to update vault.', 'error');
    } finally {
      setButtonLoading(renameVaultBtn, false);
    }
  }

  async function deleteVaultSpace() {
    const selectedVault = currentVault();
    if (!selectedVault) {
      showInlineAlert('Select a vault before deleting it.', 'warning');
      return;
    }
    if (
      selectedVault.auto_unlock &&
      !window.confirm(
        'Removing the automatic Email Vault also deletes its generated password from Keychain. Even if you keep the folder, Ori cannot reopen it without that password. This vault cannot be exported first, so you will have to connect its accounts again. Continue removing it?'
      )
    )
      return;
    const recordCount = vaultRecordCount(selectedVault);
    const confirmed = window.confirm(
      `Remove vault "${selectedVault.name}" from Ori?${recordCount > 0 ? ` It currently references ${recordCount} encrypted ${recordCount === 1 ? 'entry' : 'entries'}.` : ''} This default action keeps the backing vault storage on disk.`
    );
    if (!confirmed) {
      return;
    }

    const deleteFile =
      !vaultIsMissing(selectedVault) &&
      window.confirm(
        `Also permanently delete the backing vault folder from disk? Click OK to remove it permanently, or Cancel to keep the vault storage and only remove it from Ori.`
      );

    let removed = false;
    try {
      setButtonLoading(deleteVaultBtn, true, 'Deleting vault');
      const deleteURL = new URL(
        `/api/vault/vaults/${encodeURIComponent(selectedVault.id)}`,
        window.location.origin
      );
      if (deleteFile) {
        deleteURL.searchParams.set('delete_file', 'true');
      }
      await apiRequest(deleteURL.pathname + deleteURL.search, {
        method: 'DELETE'
      });
      changeViewedVault(DEFAULT_VAULT_ID);
      removed = true;
      window.OriVaultRecovery.locked(selectedVault.id);
      closeUnlockDialog({ restoreFocus: false });
      closeCreateDialog({ restoreFocus: false });
      closeExportDialog({ restoreFocus: false });
      closeImportDialog({ restoreFocus: false });
      folderComposerOpen = false;
      selectedFolderPath = ROOT_FOLDER_PATH;
      clearRecordForm({ refreshList: false, refreshExplorer: false });
      notify(
        deleteFile
          ? 'Vault and backing storage deleted.'
          : 'Vault removed from Ori. Backing storage kept on disk.',
        'success'
      );
      await refreshVault();
    } catch (error) {
      console.error('Failed to delete vault:', error);
      showInlineAlert(error.message || 'Failed to delete vault.', 'error');
    } finally {
      if (!removed) window.OriVaultRecovery.locked(selectedVault.id);
      setButtonLoading(deleteVaultBtn, false);
    }
  }

  async function relinkVaultSpace() {
    const selectedVault = currentVault();
    if (!selectedVault) {
      showInlineAlert('Select a vault before relinking it.', 'warning');
      return;
    }
    if (!vaultIsMissing(selectedVault)) {
      showInlineAlert(
        'Relink is only needed when the selected vault storage is missing.',
        'warning'
      );
      return;
    }

    let submitted = false;
    try {
      const nextDirectory = await browseForFolderPath(
        `Select Vault Folder for ${vaultDisplayLabel(selectedVault)}`,
        relinkVaultBtn
      );
      if (!nextDirectory) {
        return;
      }

      submitted = true;
      const response = await apiRequest(
        `/api/vault/vaults/${encodeURIComponent(selectedVault.id)}/relink`,
        {
          method: 'POST',
          body: {
            storage: {
              mode: 'custom_dir',
              directory: nextDirectory
            }
          }
        }
      );

      if (response?.vault?.id) changeViewedVault(response.vault.id);
      window.OriVaultRecovery.locked(selectedVault.id);
      submitted = false;
      notify('Vault relinked. Unlock it again before browsing records.', 'success');
      if (currentVaultID() !== selectedVault.id) await refreshVault();
    } catch (error) {
      console.error('Failed to relink vault:', error);
      showInlineAlert(error.message || 'Failed to relink vault.', 'error');
    } finally {
      if (submitted) window.OriVaultRecovery.locked(selectedVault.id);
    }
  }

  function setInteractiveState(locked) {
    const disableVaultEditing = !vaultStatus || !vaultStatus.available || Boolean(locked);
    const empty = catalogReady && !currentVaultID() && vaults.length === 0;
    section.dataset.vaultState = empty
      ? 'empty'
      : !vaultStatus?.available
        ? 'unavailable'
        : locked
          ? 'locked'
          : 'ready';
    const title = currentVault()?.name || (empty ? 'Personal Vault' : 'Vault unavailable');
    document.getElementById('vaultPageTitle').textContent = title;
    const label = empty
      ? 'Set up encrypted storage'
      : !vaultStatus?.available
        ? 'Unavailable · check storage or choose another vault'
        : locked
          ? 'Locked'
          : 'Unlocked';
    const badge = document.getElementById('vaultPageState');
    badge.replaceChildren(icon(disableVaultEditing ? 'locked' : 'open'), label);
    document.getElementById('vaultPageLock').hidden = disableVaultEditing;
    document.getElementById('vaultNameSummary').textContent = title;
    document.getElementById('vaultProtectionSummary').textContent = currentVault()?.auto_unlock
      ? 'Automatic'
      : currentVault()?.password_protected
        ? 'On'
        : 'Legacy';
    const launcher = document.getElementById('vaultLauncherButton');
    if (launcher) launcher.title = title + ' · ' + label;
    if (disableVaultEditing) {
      editVaultDescriptionInput.value = '';
      storageLocationSummaryEl.textContent = '';
    }
    const emptySetup = document.getElementById('vaultPageEmptySetup');
    if (emptySetup) emptySetup.hidden = !empty;
    document.getElementById('vaultUnavailable').hidden =
      section.dataset.vaultState !== 'unavailable';
    const more = document.getElementById('vaultMoreActions');
    const actions = document.getElementById('vaultManageActions');
    const destination = empty
      ? document.getElementById('vaultFirstActions')
      : disableVaultEditing
        ? more
        : document.getElementById('vaultSettingsActions');
    if (actions.parentElement !== destination) destination.append(actions);
    more.hidden = destination !== more;

    if (saveEntryBtn) {
      saveEntryBtn.disabled = disableVaultEditing;
    }
    if (resetEntryBtn) {
      resetEntryBtn.disabled = false;
    }
    exportBtn.disabled = disableVaultEditing;
    if (unlockBtn) {
      unlockBtn.disabled = !vaultStatus || !vaultStatus.available || !vaultStatus.locked;
    }
    if (revealPayloadBtn) {
      revealPayloadBtn.disabled = disableVaultEditing || !selectedRecord;
    }
    if (deleteEntryBtn) {
      deleteEntryBtn.disabled = disableVaultEditing || !selectedRecord;
    }
    if (searchInput) {
      searchInput.disabled = !vaultStatus?.available || Boolean(locked);
    }
    if (openExportDialogBtn) {
      openExportDialogBtn.disabled = !vaultStatus?.available || Boolean(locked);
    }
    if (explorerAddBtn) {
      explorerAddBtn.disabled = disableVaultEditing;
      explorerAddBtn.hidden = empty;
    }
    if (explorerNewFolderBtn) {
      explorerNewFolderBtn.disabled = disableVaultEditing;
    }
    setEmailAccountFormDisabled(disableVaultEditing);
    renderFolderVaultTabs();

    if (disableVaultEditing) {
      folderComposerOpen = false;
      records = [];
      folders = [];
      recordIndex = new Map();
      emailAccounts = [];
      rebuildFolderTree();
      recordsReady = false;
      renderEmailAccountsList([]);
      clearEmailAccountForm({ refreshList: false });
      renderEmailAccountsSummary();
      clearRecordForm({
        preserveStatus: true,
        refreshList: false,
        refreshExplorer: false,
        hide: true
      });
      renderExplorer();
    }
  }

  function renderStatus(state) {
    vaultStatus = state || null;
    if (!vaultStatus) {
      return;
    }

    if (!vaultStatus.available) {
      if (unlockPasswordHelp) {
        unlockPasswordHelp.textContent = vaultStatus.file_missing
          ? 'The selected vault storage is missing. Relink the vault to its package folder, then unlock it again.'
          : 'Per-vault passwords are required for new vaults. Legacy vaults may still unlock through secure system storage or the older fallback passphrase flow.';
      }
      setInteractiveState(true);
      syncImportControls();
      syncPageDialogs();
      return;
    }

    const locked = Boolean(vaultStatus.locked);
    if (!locked) renderVaultSpaces();
    const passwordProtected = Boolean(vaultStatus.password_protected);

    if (unlockPasswordHelp) {
      unlockPasswordHelp.textContent = passwordProtected
        ? 'Enter the password for the selected vault to unlock it.'
        : 'This legacy vault may still unlock through secure system storage or the older fallback passphrase flow.';
    }

    setInteractiveState(locked);
    syncImportControls();
    syncPageDialogs();
  }

  function showVaultEditor() {
    closeUnlockDialog({ restoreFocus: false });
    closeCreateDialog({ restoreFocus: false });
    closeExportDialog({ restoreFocus: false });
    closeImportDialog({ restoreFocus: false });
    editorDialogOpen = true;
    syncEditorDialog();

    if (editorPanel) {
      editorPanel.classList.remove('animate__fadeOut');
      editorPanel.classList.add('animate__fadeIn');
    }

    if (!selectedRecord && entryLabelInput) {
      entryLabelInput.focus();
    }
  }

  function hideVaultEditor(force = false) {
    if (force) {
      closeVaultEditor({ restoreFocus: false });
    }
  }

  function clearRecordForm(options = {}) {
    selectionRevision++;
    const preserveStatus = Boolean(options.preserveStatus);
    const refreshExplorer = options.refreshExplorer !== false;
    const hide = Boolean(options.hide);

    selectedRecord = null;
    editorRecord = null;
    contents.clear();

    if (hide) {
      hideVaultEditor(true);
    }
    entryTypeInput.value = 'personal_note';
    entryWorkspaceInput.value = '';
    entryLabelInput.value = '';
    if (entryFolderPathInput) {
      entryFolderPathInput.value = selectedFolderRelativePath();
    }
    if (entryContentInput) {
      entryContentInput.value = '';
    }
    entryAttachments = [];
    entryAttachmentSnapshot = [];
    if (entryJsonModeInput) {
      entryJsonModeInput.checked = false;
    }
    entryTagsInput.value = '';
    entryRetentionInput.value = '';
    entryPayloadInput.value = defaultPayloadValue(entryTypeInput.value);
    if (entryAttachmentsInput) {
      entryAttachmentsInput.value = '';
    }
    if (entryAdvancedDetails) {
      entryAdvancedDetails.open = false;
    }
    renderEntryAttachments();
    syncEntryComposerPresentation();
    syncEditorDialog();

    if (!preserveStatus && vaultStatus) {
      setInteractiveState(vaultStatus.locked);
    }

    if (refreshExplorer) {
      renderExplorerPreview();
    }
  }

  function applyRecordToForm(record) {
    if (!Array.from(entryTypeInput.options).some(option => option.value === record.type)) {
      showInlineAlert(
        'This item type cannot be edited here. Its contents have not changed.',
        'warning'
      );
      return;
    }
    selectionRevision++;
    // The form takes over the contents just read; the page behind it lets go.
    editorRecord = record;
    selectedRecord = recordByID(record.id) || selectedRecord;
    contents.clear();
    showVaultEditor();
    const normalizedType = normalizeRecordType(record.type);
    const payload = record.payload ?? {};
    const payloadCore = payloadWithoutAttachments(payload) || {};
    const useJSON = !canUseSimpleEntryComposer(normalizedType, payload);
    const payloadValue = prettyPayload(payloadCore);

    entryTypeInput.value = normalizedType;
    entryWorkspaceInput.value = record.workspace_id || '';
    entryLabelInput.value = record.label || '';
    if (entryFolderPathInput) {
      entryFolderPathInput.value = record.folder_path || '';
    }
    if (entryContentInput) {
      entryContentInput.value = entryContentFromPayload(normalizedType, payload);
    }
    if (entryJsonModeInput) {
      entryJsonModeInput.checked = useJSON;
    }
    entryTagsInput.value = Array.isArray(record.tags) ? record.tags.join(', ') : '';
    entryRetentionInput.value = record.retention_policy || '';
    entryAttachments = entryAttachmentsFromPayload(payload);
    entryAttachmentSnapshot = cloneEntryAttachments(entryAttachments);
    entryPayloadInput.value =
      payloadValue === '{}' ? defaultPayloadValue(normalizedType) : payloadValue;
    if (entryAdvancedDetails) {
      entryAdvancedDetails.open = Boolean(
        record.workspace_id ||
        (Array.isArray(record.tags) && record.tags.length) ||
        record.retention_policy
      );
    }

    renderEntryAttachments();
    syncEntryComposerPresentation();
    setInteractiveState(Boolean(vaultStatus?.locked));
    syncEditorDialog();
    renderExplorerPreview();
    window.requestAnimationFrame(() => {
      entryLabelInput?.focus();
      entryLabelInput?.select();
    });
  }

  function togglePayloadReveal() {
    if (!selectedRecord) {
      return;
    }

    if (!contents.open(selectedRecord.id)) {
      void contents.show(selectedRecord.id);
      return;
    }
    contents.clear();
    renderExplorerPreview();
    focusReveal();
  }

  function focusReveal() {
    const active = document.activeElement;
    // Contents can arrive late; never pull the cursor out of another field.
    if (active && active !== document.body && !explorerPreviewEl.contains(active)) return;
    (
      explorerPreviewEl.querySelector('[data-vault-contents-ask] input') ||
      explorerPreviewEl.querySelector('[data-action="toggle-payload"]')
    )?.focus();
  }

  function vaultLockIcon(locked) {
    if (locked) {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12,1A5,5 0 0,1 17,6V8H18A2,2 0 0,1 20,10V21A2,2 0 0,1 18,23H6A2,2 0 0,1 4,21V10A2,2 0 0,1 6,8H7V6A5,5 0 0,1 12,1M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3M12,12A2,2 0 0,0 10,14A2,2 0 0,0 11,15.73V18H13V15.73A2,2 0 0,0 14,14A2,2 0 0,0 12,12Z"/></svg>';
    }

    return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10" width="15" height="10" rx="2.5"></rect><path d="M9 10V7.6A3.6 3.6 0 0 1 15.3 5.2"></path><path d="M15.2 5.2L18 7.8"></path><path d="M12 14.2V16.2"></path></svg>';
  }

  function createFolderNode(path, name, parentPath, recordIDs, options) {
    return {
      path,
      folderPath: String(options?.folderPath || ''),
      name,
      parentPath: parentPath || '',
      recordIDs: Array.isArray(recordIDs) ? recordIDs.slice() : [],
      children: [],
      description: String(options?.description || ''),
      meta: String(options?.meta || '')
    };
  }

  function addFolderNode(index, node) {
    index.set(node.path, node);
    if (node.parentPath) {
      const parent = index.get(node.parentPath);
      if (parent) {
        parent.children.push(node.path);
      }
    }
    return node;
  }

  function buildFolderTree(items) {
    const index = new Map();
    const rootLabel = 'All folders';
    const folderPaths = new Set();

    addFolderNode(
      index,
      createFolderNode(ROOT_FOLDER_PATH, rootLabel, '', [], {
        folderPath: '',
        description: 'Everything in the active vault, including nested folders.',
        meta: 'Vault root'
      })
    );

    folders.forEach(folder => {
      folderPathAncestors(folder.path).forEach(path => folderPaths.add(path));
    });
    items.forEach(record => {
      folderPathAncestors(record.folder_path || '').forEach(path => folderPaths.add(path));
    });

    Array.from(folderPaths)
      .sort((left, right) => {
        const leftDepth = folderPathSegments(left).length;
        const rightDepth = folderPathSegments(right).length;
        if (leftDepth !== rightDepth) {
          return leftDepth - rightDepth;
        }
        return left.localeCompare(right, undefined, { sensitivity: 'base' });
      })
      .forEach(folderPath => {
        const parentSegments = folderPathSegments(folderPath);
        parentSegments.pop();
        const parentPath = parentSegments.join('/');
        addFolderNode(
          index,
          createFolderNode(
            folderNodePath(folderPath),
            folderNameFromPath(folderPath),
            folderNodePath(parentPath),
            [],
            {
              folderPath,
              description: folderPath,
              meta: 'Encrypted folder'
            }
          )
        );
      });

    items.forEach(record => {
      [
        ROOT_FOLDER_PATH,
        ...folderPathAncestors(record.folder_path || '').map(folderNodePath)
      ].forEach(nodePath => {
        const node = index.get(nodePath);
        if (node) {
          node.recordIDs.push(record.id);
        }
      });
    });

    index.forEach(node => {
      node.children.sort((left, right) => {
        const leftNode = index.get(left);
        const rightNode = index.get(right);
        return String(leftNode?.name || '').localeCompare(
          String(rightNode?.name || ''),
          undefined,
          { sensitivity: 'base' }
        );
      });
    });

    return index;
  }

  function rebuildFolderTree() {
    folderIndex = buildFolderTree(records);
    expandedFolderPaths.add(ROOT_FOLDER_PATH);

    if (!folderIndex.has(selectedFolderPath)) {
      selectedFolderPath = ROOT_FOLDER_PATH;
    }
  }

  function selectedFolder() {
    return folderIndex.get(selectedFolderPath) || folderIndex.get(ROOT_FOLDER_PATH) || null;
  }

  function recordByID(recordID) {
    return recordIndex.get(recordID) || null;
  }

  function recordsForFolder(folder) {
    if (!folder || !Array.isArray(folder.recordIDs)) {
      return [];
    }

    return folder.recordIDs.map(recordByID).filter(Boolean);
  }

  function filteredRecords(items) {
    const query = String(searchInput?.value || '')
      .trim()
      .toLowerCase();
    if (!query) {
      return items.slice();
    }

    return items.filter(record => {
      const haystack = [
        record.label,
        record.folder_path,
        record.type,
        record.workspace_id,
        Array.isArray(record.tags) ? record.tags.join(' ') : ''
      ]
        .join(' ')
        .toLowerCase();

      return haystack.includes(query);
    });
  }

  function folderAncestorChain(folderPath) {
    const chain = [];
    let current = folderIndex.get(folderPath);

    while (current) {
      chain.unshift(current);
      current = current.parentPath ? folderIndex.get(current.parentPath) : null;
    }

    return chain;
  }

  function isRootFolderPath(nodePath) {
    return String(nodePath || '') === ROOT_FOLDER_PATH;
  }

  function openFolderComposer() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before creating a folder.', 'warning');
      return;
    }
    if (!vaultStatus?.available || vaultStatus?.locked) {
      showInlineAlert('Unlock the selected vault before creating a folder.', 'warning');
      return;
    }

    folderComposerOpen = true;
    renderFolderTree();
    window.requestAnimationFrame(() => {
      folderTreeEl?.querySelector('[data-folder-create-input]')?.focus();
    });
  }

  function closeFolderComposer() {
    folderComposerOpen = false;
    renderFolderTree();
  }

  async function createFolderFromComposer() {
    const input = folderTreeEl?.querySelector('[data-folder-create-input]');
    const relativePath = String(input?.value || '').trim();
    const basePath = selectedFolderRelativePath();

    let nextPath = '';
    try {
      nextPath = joinFolderPath(basePath, relativePath);
    } catch (error) {
      showInlineAlert(error.message || 'Folder path is invalid.', 'warning');
      return;
    }

    if (!nextPath) {
      showInlineAlert('Folder name is required.', 'warning');
      return;
    }

    try {
      await apiRequest(vaultURL('/api/vault/folders'), {
        method: 'POST',
        body: {
          vault_id: currentVaultID(),
          path: nextPath
        }
      });
      folderComposerOpen = false;
      selectedFolderPath = folderNodePath(nextPath);
      notify('Folder created.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to create folder:', error);
      showInlineAlert(error.message || 'Failed to create folder.', 'error');
    }
  }

  async function deleteFolder(folderPath, triggerButton) {
    if (!recordsReady) return;
    const normalizedFolderPath = normalizeFolderPathInput(
      folderPathFromNodePath(folderPath) || folderPath
    );
    if (!normalizedFolderPath) {
      showInlineAlert('Select a folder before deleting it.', 'warning');
      return;
    }

    const folder = folderIndex.get(folderNodePath(normalizedFolderPath));
    const folderLabel = folder?.name || normalizedFolderPath;
    const itemCount = Array.isArray(folder?.recordIDs) ? folder.recordIDs.length : 0;
    const nestedFolderCount = (() => {
      if (!folder || !Array.isArray(folder.children) || folder.children.length < 1) {
        return 0;
      }

      let count = 0;
      const queue = folder.children.slice();
      while (queue.length) {
        const childPath = queue.pop();
        const childNode = folderIndex.get(childPath);
        if (!childNode) {
          continue;
        }
        count += 1;
        if (Array.isArray(childNode.children) && childNode.children.length > 0) {
          queue.push(...childNode.children);
        }
      }
      return count;
    })();
    const recursive = itemCount > 0 || nestedFolderCount > 0;
    const affectedParts = [];
    if (itemCount > 0) {
      affectedParts.push(`${itemCount} ${itemCount === 1 ? 'item' : 'items'}`);
    }
    if (nestedFolderCount > 0) {
      affectedParts.push(
        `${nestedFolderCount} nested ${nestedFolderCount === 1 ? 'folder' : 'folders'}`
      );
    }
    const confirmed = window.confirm(
      recursive
        ? `Delete folder "${folderLabel}" and everything inside it? This will remove ${affectedParts.join(' and ')}. This cannot be undone.`
        : `Delete empty folder "${folderLabel}"?`
    );
    if (!confirmed) {
      return;
    }

    try {
      setButtonLoading(triggerButton, true, 'Deleting');
      await apiRequest(vaultURL('/api/vault/folders'), {
        method: 'DELETE',
        body: {
          vault_id: currentVaultID(),
          path: normalizedFolderPath,
          recursive
        }
      });

      if (selectedFolderPath === folderNodePath(normalizedFolderPath)) {
        const parentPath = folderPathSegments(normalizedFolderPath);
        parentPath.pop();
        selectedFolderPath = folderNodePath(parentPath.join('/'));
      }

      notify('Folder deleted.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to delete folder:', error);
      showInlineAlert(error.message || 'Failed to delete folder.', 'error');
    } finally {
      setButtonLoading(triggerButton, false);
    }
  }

  function renderRecordAttachmentCard(attachment) {
    const normalized = normalizeEntryAttachment(attachment);
    if (!normalized) {
      return '';
    }

    const thumbnail =
      normalized.kind === 'image'
        ? `<img class="vault-modal-attachment-thumb" src="${escapeHTML(attachmentDataURL(normalized))}" alt="${escapeHTML(normalized.name)}">`
        : `<div class="vault-modal-attachment-thumb is-generic">${attachmentIcon(normalized.kind)}</div>`;

    return `
      <div class="vault-modal-attachment-card">
        ${thumbnail}
        <div class="vault-modal-attachment-card-body">
          <div class="vault-modal-attachment-name">${escapeHTML(normalized.name)}</div>
          <div class="vault-modal-attachment-meta">${escapeHTML([normalized.kind === 'image' ? 'Image' : 'File', formatBytes(normalized.size_bytes)].join(' • '))}</div>
          <button type="button" class="modern-btn modern-btn-secondary vault-modal-attachment-download" data-action="download-attachment" data-attachment-id="${escapeHTML(normalized.id)}">Download</button>
        </div>
      </div>
    `;
  }

  function folderRowMeta(node) {
    const count = Array.isArray(node.recordIDs) ? node.recordIDs.length : 0;
    const childCount = Array.isArray(node.children) ? node.children.length : 0;
    const itemLabel = `${count} ${count === 1 ? 'item' : 'items'}`;
    if (childCount < 1) {
      return itemLabel;
    }
    return `${itemLabel} • ${childCount} ${childCount === 1 ? 'folder' : 'folders'}`;
  }

  function clearFolderDropTarget() {
    if (!activeDropFolderButton) {
      return;
    }

    activeDropFolderButton.classList.remove('is-drop-target');
    activeDropFolderButton = null;
  }

  function setFolderDropTarget(button) {
    if (activeDropFolderButton === button) {
      return;
    }

    clearFolderDropTarget();
    if (!button) {
      return;
    }

    button.classList.add('is-drop-target');
    activeDropFolderButton = button;
  }

  function dragRecordButtonFromTarget(target) {
    if (!(target instanceof Element)) {
      return null;
    }

    return target.closest('[data-drag-record="true"][data-record-id]');
  }

  function folderDropButtonFromTarget(target) {
    if (!(target instanceof Element)) {
      return null;
    }

    return (
      target.closest('.vault-modal-folder-main[data-action="select-folder"]') ||
      target
        .closest('.vault-modal-folder-node')
        ?.querySelector('.vault-modal-folder-main[data-action="select-folder"]') ||
      null
    );
  }

  function beginRecordDrag(button, event) {
    if (!(button instanceof HTMLElement)) {
      return;
    }

    const recordID = String(button.getAttribute('data-record-id') || '').trim();
    if (!recordID) {
      return;
    }

    if (draggedRecordElement && draggedRecordElement !== button) {
      draggedRecordElement.classList.remove('is-dragging');
    }

    draggedRecordID = recordID;
    draggedRecordElement = button;
    draggedRecordElement.classList.add('is-dragging');

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', recordID);
    }
  }

  function clearRecordDrag() {
    if (draggedRecordElement) {
      draggedRecordElement.classList.remove('is-dragging');
    }

    draggedRecordID = '';
    draggedRecordElement = null;
    clearFolderDropTarget();
  }

  async function moveRecordToFolder(recordID, folderPath) {
    const record = recordByID(recordID);
    if (!record) {
      return;
    }

    const currentFolderPath = normalizeFolderPathInput(record.folder_path || '');
    const nextFolderPath = normalizeFolderPathInput(folderPath);
    if (currentFolderPath === nextFolderPath) {
      return;
    }

    try {
      await apiRequest(vaultURL(`/api/vault/records/${encodeURIComponent(recordID)}`), {
        method: 'PATCH',
        body: {
          folder_path: nextFolderPath
        }
      });

      [ROOT_FOLDER_PATH, ...folderPathAncestors(nextFolderPath).map(folderNodePath)].forEach(
        path => {
          expandedFolderPaths.add(path);
        }
      );
      selectedFolderPath = folderNodePath(nextFolderPath);
      selectedRecord = record;
      contents.clear();
      notify('Item moved.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to move vault item:', error);
      showInlineAlert(error.message || 'Failed to move item.', 'error');
    }
  }

  function renderFolderTreeNode(nodePath, depth, forceExpanded) {
    const node = folderIndex.get(nodePath);
    if (!node) {
      return '';
    }

    const hasChildren = node.children.length > 0;
    const canToggle = hasChildren && !forceExpanded;
    const isExpanded = hasChildren && (forceExpanded || expandedFolderPaths.has(node.path));
    const isSelected = selectedFolderPath === node.path;

    const toggle = canToggle
      ? `<button type="button" class="vault-modal-folder-toggle${isExpanded ? ' is-expanded' : ''}" data-action="toggle-folder" data-folder-path="${escapeHTML(node.path)}" aria-label="${isExpanded ? 'Collapse folder' : 'Expand folder'}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.59,16.59L13.17,12L8.59,7.41L10,6L16,12L10,18L8.59,16.59Z"/></svg>
        </button>`
      : '<span class="vault-modal-folder-spacer"></span>';

    const childFoldersHTML =
      hasChildren && isExpanded
        ? node.children.map(childPath => renderFolderTreeNode(childPath, depth + 1, false)).join('')
        : '';
    const childrenHTML = childFoldersHTML
      ? `<div class="vault-modal-folder-children">${childFoldersHTML}</div>`
      : '';

    return `
      <div class="vault-modal-folder-node${isSelected ? ' is-selected' : ''}">
        <div class="vault-modal-folder-row" style="--vault-tree-depth:${String(depth)};">
          ${toggle}
          <button type="button" class="vault-modal-folder-main" data-action="select-folder" data-folder-path="${escapeHTML(node.path)}">
            <span class="vault-modal-folder-icon">${folderIcon()}</span>
            <span class="vault-modal-folder-label">${escapeHTML(node.name)}</span>
            <span class="vault-modal-folder-meta">${escapeHTML(folderRowMeta(node))}</span>
          </button>
          ${node.path === ROOT_FOLDER_PATH ? '' : `<button type="button" class="vault-modal-tree-row-action" data-action="delete-folder" data-folder-path="${escapeHTML(node.folderPath)}">Delete</button>`}
        </div>
        ${childrenHTML}
      </div>
    `;
  }

  function renderFolderTree() {
    if (!folderTreeEl) {
      return;
    }

    if (!vaultStatus) {
      folderTreeEl.innerHTML = '<div class="vault-modal-empty">Checking vault availability.</div>';
      return;
    }

    if (!vaultStatus.available) {
      folderTreeEl.innerHTML =
        '<div class="vault-modal-empty">No vault exists yet. Create your first encrypted vault to start saving private items.</div>';
      return;
    }

    if (vaultStatus.locked) {
      folderTreeEl.innerHTML =
        '<div class="vault-modal-empty">Use the lock icon on the selected vault tab to unlock the vault and browse saved items.</div>';
      return;
    }

    if (!recordsReady) {
      folderTreeEl.textContent = recordsFailed ? 'Folders unavailable.' : 'Checking folders…';
      return;
    }
    const root = folderIndex.get(ROOT_FOLDER_PATH);
    if (!root) {
      folderTreeEl.innerHTML =
        '<div class="vault-modal-empty">No ordinary entries in this Vault.</div>';
      return;
    }

    const destinationLabel = isRootFolderPath(selectedFolderPath)
      ? 'vault root'
      : selectedFolder()?.name || 'selected folder';

    folderTreeEl.innerHTML = `
      <div class="vault-modal-folder-tree-scroll">
        ${
          folderComposerOpen
            ? `
            <div class="vault-modal-folder-create-card">
              <div class="vault-modal-folder-create-copy">Create a folder inside ${escapeHTML(destinationLabel)}.</div>
              <div class="vault-modal-folder-create-row">
                <input type="text" class="form-control vault-modal-input" data-folder-create-input placeholder="Folder name or nested path">
                <button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-action="save-folder-composer">Save</button>
                <button type="button" class="modern-btn modern-btn-secondary modern-btn-sm" data-action="cancel-folder-composer">Cancel</button>
              </div>
            </div>
          `
            : ''
        }
        ${renderFolderTreeNode(ROOT_FOLDER_PATH, 0, true)}
      </div>
    `;
  }

  function renderFolderVaultTabs() {
    if (!folderVaultTabsEl) {
      return;
    }

    if (!vaultStatus || !vaults.length || (vaults.length === 1 && currentVault())) {
      folderVaultTabsEl.hidden = true;
      folderVaultTabsEl.innerHTML = '';
      return;
    }

    folderVaultTabsEl.hidden = false;
    folderVaultTabsEl.innerHTML = vaults
      .map(vaultItem => {
        const isActive = vaultItem.id === currentVaultID();
        const canToggleAccess = isActive && Boolean(vaultStatus?.available);
        const locked = canToggleAccess ? Boolean(vaultStatus?.locked) : true;
        const actionButton = canToggleAccess
          ? `<button type="button" class="vault-modal-folder-vault-tab-icon${locked ? ' is-locked' : ' is-unlocked'}" data-action="toggle-vault-access" data-vault-id="${escapeHTML(vaultItem.id)}" aria-label="${escapeHTML((locked ? 'Unlock ' : 'Lock ') + vaultDisplayLabel(vaultItem))}" title="${escapeHTML(locked ? 'Unlock vault' : 'Lock vault')}">${vaultLockIcon(locked)}</button>`
          : '';

        return `
        <div class="vault-modal-folder-vault-tab-wrap${isActive ? ' is-active' : ''}">
          <button type="button" class="vault-modal-folder-vault-tab${isActive ? ' is-active' : ''}" aria-pressed="${isActive ? 'true' : 'false'}" data-action="select-folder-vault-tab" data-vault-id="${escapeHTML(vaultItem.id)}">
            <span class="vault-modal-folder-vault-tab-label">${escapeHTML(vaultDisplayLabel(vaultItem))}</span>
          </button>
          ${actionButton}
        </div>
      `;
      })
      .join('');
  }

  function renderFolderBreadcrumb() {
    if (!folderBreadcrumbEl) {
      return;
    }

    if (!vaultStatus || vaultStatus.locked) {
      folderBreadcrumbEl.hidden = true;
      folderBreadcrumbEl.innerHTML = '';
      return;
    }

    const chain = folderAncestorChain(selectedFolderPath).slice(1);
    if (!chain.length) {
      folderBreadcrumbEl.hidden = true;
      folderBreadcrumbEl.innerHTML = '';
      return;
    }

    folderBreadcrumbEl.hidden = false;
    folderBreadcrumbEl.innerHTML = chain
      .map((node, index) => {
        const separator =
          index === 0 ? '' : '<span class="vault-modal-folder-crumb-separator">/</span>';
        const active = index === chain.length - 1;

        if (active) {
          return `${separator}<span class="vault-modal-folder-crumb is-active">${escapeHTML(node.name)}</span>`;
        }

        return `${separator}<button type="button" class="vault-modal-folder-crumb" data-action="select-folder" data-folder-path="${escapeHTML(node.path)}">${escapeHTML(node.name)}</button>`;
      })
      .join('');
  }

  function renderSelectedRecordDetail() {
    if (!selectedRecord) return '';

    const record = selectedRecord;
    const revealed = contents.record(record.id);
    const opensItself = window.OriVaultRecovery.opensItself(currentVault(), vaultStatus);
    const attachments = revealed ? entryAttachmentsFromPayload(revealed.payload) : [];
    const tags =
      Array.isArray(record.tags) && record.tags.length > 0
        ? record.tags
            .map(tag => `<span class="vault-modal-chip">${escapeHTML(tag)}</span>`)
            .join('')
        : '';
    const revealLabel = contents.open(record.id) ? 'Hide' : 'Reveal';
    let payload = 'Hidden until you choose Reveal.';
    if (opensItself) payload = window.OriVaultRecovery.withheld;
    else if (revealed)
      payload = canUseSimpleEntryComposer(revealed.type, revealed.payload)
        ? entryContentFromPayload(revealed.type, revealed.payload)
        : prettyPayload(payloadForPreview(revealed.payload));
    else if (contents.open(record.id)) payload = 'Opening…';
    const details = [
      ['Type', recordTypeLabel(record.type)],
      ['Folder', record.folder_path || 'Vault root'],
      ['Workspace', record.workspace_id],
      ['Retention', record.retention_policy],
      ['Attachments', attachments.length],
      ['Last updated', prettyDate(record.updated_at || record.created_at)]
    ];
    return `
      <section class="pv-panel pv-item-detail">
        <div class="pv-bar">
          <h3>${escapeHTML(record.label || 'Untitled entry')}</h3>
          <button type="button" class="pv-quiet" data-action="close-item">Close item</button>
        </div>
        <div class="pv-mask">
          <div class="pv-bar">
            <strong>Private content</strong>
            ${opensItself ? '' : `<button type="button" class="pv-btn" data-action="toggle-payload">${revealLabel}</button>`}
          </div>
          ${contents.notice(record.id) || `<pre aria-live="polite">${escapeHTML(payload)}</pre>`}
          ${attachments.length ? `<div class="vault-modal-attachment-grid">${attachments.map(renderRecordAttachmentCard).join('')}</div>` : ''}
        </div>
        <dl>${details
          .filter(([, value]) => value)
          .map(
            ([key, value]) =>
              `<div class="pv-bar"><dt>${key}</dt><dd>${escapeHTML(String(value))}</dd></div>`
          )
          .join('')}</dl>
        ${tags ? `<div class="vault-modal-chip-row">${tags}</div>` : ''}
        <div class="pv-bar">
          ${revealed ? '<button type="button" class="pv-btn" data-action="focus-editor">Edit Item</button>' : ''}
          <button type="button" class="pv-quiet" data-action="delete-record" data-record-id="${escapeHTML(record.id)}">Delete Item</button>
        </div>
      </section>
    `;
  }

  function renderExplorerPreview() {
    if (!explorerPreviewEl || !recordsSummaryEl) {
      return;
    }

    if (!vaultStatus) {
      recordsSummaryEl.textContent = 'Waiting for vault status...';
      explorerPreviewEl.innerHTML =
        '<div class="vault-modal-empty">Checking vault availability.</div>';
      return;
    }

    if (!vaultStatus.available) {
      if (vaultStatus.file_missing) {
        recordsSummaryEl.textContent = 'Vault storage missing';
        explorerPreviewEl.innerHTML =
          '<div class="vault-modal-empty">The selected vault storage is missing. Use the Relink Vault action to point Ori at the vault folder that contains this vault.</div>';
      } else {
        recordsSummaryEl.textContent = 'No vault selected';
        explorerPreviewEl.innerHTML =
          '<div class="vault-modal-empty">Create a vault to start saving encrypted items in your private library.</div>';
      }
      return;
    }

    if (vaultStatus.locked) {
      recordsSummaryEl.textContent = 'Vault is locked';
      explorerPreviewEl.innerHTML =
        '<div class="vault-modal-empty">Use the lock icon on the selected vault tab to unlock the vault and browse saved items.</div>';
      return;
    }

    if (!recordsReady) {
      recordsSummaryEl.textContent = recordsFailed
        ? 'Saved items unavailable. Refresh to try again.'
        : 'Checking saved items…';
      explorerPreviewEl.replaceChildren();
      return;
    }
    const folder = selectedFolder();
    if (!folder) {
      recordsSummaryEl.textContent = 'No view selected';
      explorerPreviewEl.innerHTML =
        '<div class="vault-modal-empty">Select a folder to continue.</div>';
      return;
    }

    const folderRecords = recordsForFolder(folder);
    const visibleRecords = filteredRecords(folderRecords);

    if (
      !editorDialogOpen &&
      selectedRecord &&
      !visibleRecords.some(record => record.id === selectedRecord.id)
    ) {
      clearRecordForm({ preserveStatus: true, refreshExplorer: false });
    }

    recordsSummaryEl.textContent =
      visibleRecords.length === records.length
        ? String(records.length)
        : `${visibleRecords.length} of ${records.length}`;

    const filesHTML =
      visibleRecords.length > 0
        ? visibleRecords
            .map(record => {
              const selectedClass = selectedRecord?.id === record.id ? ' is-selected' : '';
              const subtitle = [
                recordTypeLabel(record.type),
                record.folder_path,
                record.workspace_id
              ]
                .filter(Boolean)
                .join(' · ');
              const date = new Date(record.updated_at || record.created_at);
              const updated = Number.isFinite(date.getTime())
                ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                : '';
              const tone =
                record.type === 'secret'
                  ? 'amber'
                  : record.type === 'email_snippet'
                    ? 'plum'
                    : 'sky';

              return `
          <button type="button" class="pv-row${selectedClass}" draggable="true" data-action="select-record" data-drag-record="true" data-record-id="${escapeHTML(record.id)}">
            <span class="pv-badge ${tone}">${fileTypeIcon(record.type)}</span>
            <span class="pv-row-copy"><strong>${escapeHTML(record.label || 'Untitled entry')}</strong><small>${escapeHTML(subtitle)}</small></span>
            <span class="pv-tail">${escapeHTML(updated)}</span>
            <svg class="pv-icon" aria-hidden="true"><use href="/icons/vault-ui.svg#next"/></svg>
          </button>
        `;
            })
            .join('')
        : `<div class="vault-modal-preview-empty-inline">${records.length ? 'No items match this folder and search.' : 'No saved items yet. Private workspaces and drafts are listed separately.'}</div>`;

    explorerPreviewEl.innerHTML = `<div class="pv-panel pv-items">${filesHTML}</div>${renderSelectedRecordDetail()}`;
  }

  function renderExplorer() {
    folderFilter.replaceChildren();
    folderFilter.disabled = folderToggle.disabled = !recordsReady;
    if (recordsReady) {
      for (const folder of folderIndex.values()) {
        folderFilter.add(new Option(folder.folderPath || folder.name, folder.path));
      }
      folderFilter.value = selectedFolderPath;
    }
    renderFolderVaultTabs();
    renderFolderTree();
    renderFolderBreadcrumb();
    renderExplorerPreview();
  }

  function selectFolder(folderPath) {
    if (!folderPath || !folderIndex.has(folderPath)) {
      return;
    }

    selectedFolderPath = folderPath;
    renderExplorer();
  }

  function toggleFolderNode(folderPath) {
    if (!folderPath || !folderIndex.has(folderPath) || folderPath === ROOT_FOLDER_PATH) {
      return;
    }

    if (expandedFolderPaths.has(folderPath)) {
      expandedFolderPaths.delete(folderPath);
    } else {
      expandedFolderPaths.add(folderPath);
    }

    renderFolderTree();
  }

  function folderCanToggle(folderPath) {
    const folder = folderIndex.get(folderPath);
    if (!folder) {
      return false;
    }

    return folder.children.length > 0;
  }

  function review(title, message, confirmLabel) {
    const detail = document.getElementById('vaultReviewDetail');
    document.getElementById('vaultReviewTitle').textContent = title;
    detail.textContent = message;
    document.getElementById('vaultReviewConfirm').textContent = confirmLabel;
    reviewDialog.returnValue = 'cancel';
    return new Promise(resolve => {
      reviewDialog.addEventListener(
        'close',
        () => {
          detail.textContent = '';
          resolve(reviewDialog.returnValue === 'accept');
        },
        { once: true }
      );
      reviewDialog.showModal();
    });
  }

  function updateRecipient() {
    const plugin = grantActorTypeInput.value === 'plugin';
    grantPluginInput.value = '';
    document.getElementById('vaultGrantAgentField').hidden = plugin;
    document.getElementById('vaultGrantPluginField').hidden = !plugin;
    const agents = workspaces.get(grantWorkspaceInput.value)?.agents;
    grantActorIDInput.replaceChildren(
      new Option(agents?.size ? 'Choose an agent' : 'No agents available', '')
    );
    for (const [id, name] of agents || []) {
      grantActorIDInput.add(new Option(`${name} · ${id.slice(0, 8)}`, id));
    }
  }

  async function loadDirectory() {
    document.getElementById('vaultAccessName').textContent = vaultDisplayLabel(currentVault());
    let unavailable = false;
    try {
      workspaces = directory(await apiRequest('/api/workspaces'));
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      workspaces = new Map();
      unavailable = true;
    }
    grantWorkspaceInput.replaceChildren(
      new Option(
        unavailable
          ? 'Workspaces unavailable'
          : workspaces.size
            ? 'Choose a workspace'
            : 'No workspaces',
        ''
      )
    );
    exportWorkspaceInput.replaceChildren(new Option('All workspaces and unscoped items', ''));
    for (const [id, workspace] of workspaces) {
      const label = `${workspace.name} · ${id.slice(0, 8)}`;
      grantWorkspaceInput.add(new Option(label, id));
      exportWorkspaceInput.add(new Option(label, id));
    }
    updateRecipient();
  }

  function renderGrantsList(items) {
    grants = Array.isArray(items) ? items : [];

    if (!grants.length) {
      grantsListEl.innerHTML =
        '<div class="vault-page-empty">No persistent grants configured.</div>';
      return;
    }

    grantsListEl.innerHTML = grants
      .map(grant => {
        const { title, scope, identifiers } = grantSummary(grant, workspaces, permissions);
        return `
      <div class="vault-page-grant">
        <div class="vault-page-grant-row">
          <span class="pv-badge plum"><svg class="pv-icon" aria-hidden="true"><use href="/icons/vault-ui.svg#team"/></svg></span>
          <div class="pv-row-copy">
            <div class="vault-page-grant-title">${escapeHTML(title)}</div>
            <span class="vault-page-grant-meta">${escapeHTML(scope)}</span>
            <details class="vault-grant-identifiers"><summary>Identifiers</summary>${escapeHTML(identifiers)}</details>
          </div>
          <button type="button" class="btn btn-sm btn-outline-danger vault-page-danger-btn" data-grant-id="${escapeHTML(grant.id)}" aria-label="Revoke ${escapeHTML(scope)} for ${escapeHTML(title)}">Revoke</button>
        </div>
      </div>
    `;
      })
      .join('');
  }

  function currentEmailAccountSecretState(account) {
    if (!account || typeof account !== 'object') {
      return {};
    }

    if (account.credentials_status && typeof account.credentials_status === 'object') {
      return account.credentials_status;
    }
    if (account.credentials && typeof account.credentials === 'object') {
      return account.credentials;
    }
    return {};
  }

  function emailAccountSecretsSummary(account) {
    const state = currentEmailAccountSecretState(account);
    const stored = [];
    const provider = normalizeEmailProvider(account?.provider || emailAccountProviderInput?.value);
    const connectMode = currentEmailOAuthConnectMode();

    if (state.has_refresh_token) stored.push('Refresh token');
    if (state.has_access_token) stored.push('Access token');
    if (state.has_password)
      stored.push(
        normalizeEmailAuthType(account?.auth_type) === 'app_password' ? 'App password' : 'Password'
      );
    if (state.has_client_id) stored.push('Client ID');
    if (state.has_client_secret) stored.push('Client secret');

    if (stored.length === 0) {
      if (connectMode) {
        return `This account is not connected yet. Use Connect with ${oauthProviderButtonLabel(provider)} to continue.`;
      }
      return 'No credentials stored yet.';
    }

    if (
      normalizeEmailAuthType(account?.auth_type || emailAccountAuthTypeInput?.value) === 'oauth2'
    ) {
      return `Connected through OAuth. Stored in vault: ${stored.join(', ')}.`;
    }
    return `Stored in vault: ${stored.join(', ')}.`;
  }

  function renderEmailAccountCredentialState(account) {
    if (!emailAccountCredentialStatusEl) {
      return;
    }

    const message = emailAccountSecretsSummary(account);
    emailAccountCredentialStatusEl.textContent = message;
  }

  function renderEmailAccountActionButtons() {
    if (!saveEmailAccountBtn) {
      return;
    }

    const connectMode = currentEmailOAuthConnectMode();
    const editingExisting = Boolean(selectedEmailAccount?.id);

    saveEmailAccountBtn.classList.toggle('modern-btn-primary', !connectMode);
    saveEmailAccountBtn.classList.toggle('modern-btn-secondary', connectMode);

    if (connectMode) {
      saveEmailAccountBtn.textContent = editingExisting ? 'Save Metadata' : 'Save Manual Setup';
      return;
    }

    saveEmailAccountBtn.textContent = editingExisting ? 'Save Changes' : 'Save Email Account';
  }

  function clearEmailOAuthPopupState(options = {}) {
    if (emailOAuthPopupPollID) {
      window.clearInterval(emailOAuthPopupPollID);
      emailOAuthPopupPollID = 0;
    }

    if (options.close && emailOAuthPopup && !emailOAuthPopup.closed) {
      emailOAuthPopup.close();
    }

    emailOAuthPopup = null;
    emailOAuthPending = false;
    setButtonLoading(emailAccountConnectBtn, false);
  }

  function renderEmailOAuthConnectPanel() {
    const provider = normalizeEmailProvider(emailAccountProviderInput?.value);
    const authType = normalizeEmailAuthType(emailAccountAuthTypeInput?.value);
    const connectMode = authType === 'oauth2' && isNativeOAuthProvider(provider);
    const providerStatus = currentEmailOAuthProviderStatus(provider);
    const buttonProviderLabel = oauthProviderButtonLabel(provider);
    const accountMatchesProvider =
      normalizeEmailProvider(selectedEmailAccount?.provider) === provider;
    const hasConnectedAccount =
      accountMatchesProvider && emailAccountHasStoredConnection(selectedEmailAccount);

    if (emailAccountConnectPanelEl) {
      emailAccountConnectPanelEl.hidden = !connectMode;
    }
    if (emailAccountOauthAdvancedEl) {
      emailAccountOauthAdvancedEl.hidden = authType !== 'oauth2';
    }
    if (emailAccountPasswordFields) {
      emailAccountPasswordFields.hidden = authType === 'oauth2';
    }

    if (emailAccountCredentialHelpEl) {
      if (connectMode) {
        emailAccountCredentialHelpEl.textContent = hasConnectedAccount
          ? 'Ori keeps the OAuth tokens write-only. You can reconnect to rotate them, or save metadata changes without reconnecting.'
          : `Ori will save the OAuth tokens only after ${buttonProviderLabel} approves access.`;
      } else if (authType === 'oauth2') {
        emailAccountCredentialHelpEl.textContent =
          'Paste existing OAuth tokens or custom client credentials only if you already manage this provider outside Ori.';
      } else {
        emailAccountCredentialHelpEl.textContent =
          'Leave password fields blank when editing unless you want to replace the stored secret.';
      }
    }

    if (!connectMode) {
      renderEmailAccountActionButtons();
      return;
    }

    const readyToConnect = Boolean(
      providerStatus.enabled && currentVaultID() && vaultStatus?.available && !vaultStatus?.locked
    );

    if (emailAccountOauthHelpEl) {
      emailAccountOauthHelpEl.textContent = hasConnectedAccount
        ? `Reconnect through ${buttonProviderLabel} if you want Ori to replace the stored refresh token.`
        : `Use the ${buttonProviderLabel} sign-in window. Ori will create the account only after the provider returns a token.`;
    }

    if (emailAccountOauthProviderStatusEl) {
      let state = 'warning';
      let message = providerStatus.reason || 'OAuth is unavailable for this provider.';

      if (readyToConnect) {
        state = hasConnectedAccount ? 'connected' : 'ready';
        message = hasConnectedAccount
          ? 'Connected. You can reconnect any time to refresh mailbox access.'
          : 'Ready. No account record is saved until the provider approves access.';
      }

      emailAccountOauthProviderStatusEl.dataset.state = state;
      emailAccountOauthProviderStatusEl.textContent = message;
    }

    if (emailAccountConnectBtn) {
      emailAccountConnectBtn.textContent = `${hasConnectedAccount ? 'Reconnect with' : 'Connect with'} ${buttonProviderLabel}`;
      emailAccountConnectBtn.disabled = !readyToConnect;
    }

    renderEmailAccountActionButtons();
  }

  function renderEmailAccountsSummary() {
    if (!emailAccountsSummaryEl) {
      return;
    }

    if (!currentVaultID()) {
      emailAccountsSummaryEl.textContent = 'Select a vault to manage email accounts.';
      return;
    }

    if (!vaultStatus?.available) {
      emailAccountsSummaryEl.textContent =
        'Create a vault before saving reusable email identities.';
      return;
    }

    if (vaultStatus.locked) {
      emailAccountsSummaryEl.textContent =
        'Unlock the selected vault to review or edit email accounts.';
      return;
    }

    const vaultLabel = vaultDisplayLabel(currentVault());
    if (!emailAccounts.length) {
      emailAccountsSummaryEl.textContent = `No email accounts saved in ${vaultLabel} yet.`;
      return;
    }

    emailAccountsSummaryEl.textContent = `${emailAccounts.length} email account${emailAccounts.length === 1 ? '' : 's'} stored in ${vaultLabel}.`;
  }

  function setEmailAccountFormDisabled(disabled) {
    [
      emailAccountLabelInput,
      emailAccountAddressInput,
      emailAccountProviderInput,
      emailAccountAuthTypeInput,
      emailAccountDisplayNameInput,
      emailAccountUsernameInput,
      emailAccountWorkspaceInput,
      emailAccountTagsInput,
      emailAccountSourceInput,
      emailAccountRetentionInput,
      emailAccountImapHostInput,
      emailAccountImapPortInput,
      emailAccountSmtpHostInput,
      emailAccountSmtpPortInput,
      emailAccountRefreshTokenInput,
      emailAccountAccessTokenInput,
      emailAccountClientIdInput,
      emailAccountClientSecretInput,
      emailAccountTokenEndpointInput,
      emailAccountPasswordInput,
      emailAccountConnectBtn,
      saveEmailAccountBtn,
      deleteEmailAccountBtn
    ].forEach(element => {
      if (element) {
        element.disabled = Boolean(disabled);
      }
    });

    if (resetEmailAccountBtn) {
      resetEmailAccountBtn.disabled = false;
    }
  }

  function resetEmailCredentialInputs() {
    if (emailAccountRefreshTokenInput) emailAccountRefreshTokenInput.value = '';
    if (emailAccountAccessTokenInput) emailAccountAccessTokenInput.value = '';
    if (emailAccountClientIdInput) emailAccountClientIdInput.value = '';
    if (emailAccountClientSecretInput) emailAccountClientSecretInput.value = '';
    if (emailAccountTokenEndpointInput) emailAccountTokenEndpointInput.value = '';
    if (emailAccountPasswordInput) emailAccountPasswordInput.value = '';
  }

  function syncEmailAccountProviderFields() {
    const provider = normalizeEmailProvider(emailAccountProviderInput?.value);
    if (emailAccountImapFields) {
      emailAccountImapFields.hidden = provider !== 'imap_smtp';
    }
    renderEmailOAuthConnectPanel();
  }

  function syncEmailAccountAuthFields() {
    const authType = normalizeEmailAuthType(emailAccountAuthTypeInput?.value);
    if (emailAccountOauthAdvancedEl) {
      emailAccountOauthAdvancedEl.hidden = authType !== 'oauth2';
    }
    if (emailAccountPasswordFields) {
      emailAccountPasswordFields.hidden = authType === 'oauth2';
    }
    renderEmailOAuthConnectPanel();
  }

  function renderEmailAccountsList(items = emailAccounts) {
    emailAccounts = Array.isArray(items) ? items : [];

    if (!emailAccountsListEl) {
      return;
    }

    if (!currentVaultID()) {
      emailAccountsListEl.innerHTML =
        '<div class="vault-page-empty">Select a vault to manage reusable email identities.</div>';
      return;
    }

    if (!vaultStatus?.available) {
      emailAccountsListEl.innerHTML =
        '<div class="vault-page-empty">Create a vault before adding reusable email identities.</div>';
      return;
    }

    if (vaultStatus.locked) {
      emailAccountsListEl.innerHTML =
        '<div class="vault-page-empty">Unlock the selected vault to review stored email accounts.</div>';
      return;
    }

    if (!emailAccounts.length) {
      emailAccountsListEl.innerHTML =
        '<div class="vault-page-empty">No email accounts stored in this vault yet.</div>';
      return;
    }

    emailAccountsListEl.innerHTML = emailAccounts
      .map(account => {
        const isSelected = selectedEmailAccount?.id === account.id ? ' is-selected' : '';
        const subtitle = [account.email_address, emailProviderLabel(account.provider)]
          .filter(Boolean)
          .join(' • ');
        const chips = [
          emailAccountConnectionChip(account),
          `<span class="vault-page-email-chip">${escapeHTML(emailAuthTypeLabel(account.auth_type))}</span>`,
          account.workspace_id
            ? `<span class="vault-page-email-chip">Workspace: ${escapeHTML(account.workspace_id)}</span>`
            : '<span class="vault-page-email-chip">Global</span>'
        ]
          .filter(Boolean)
          .join('');

        return `
        <button type="button" class="vault-page-record vault-page-email-account${isSelected}" data-email-account-id="${escapeHTML(account.id)}">
          <div class="vault-page-record-row">
            <div class="vault-page-email-account-main">
              <div class="vault-page-record-title">${escapeHTML(account.label || account.email_address || 'Untitled account')}</div>
              <span class="vault-page-record-meta">${escapeHTML(subtitle)}</span>
              <div class="vault-page-email-chip-row">${chips}</div>
            </div>
            <span class="vault-page-record-updated">${escapeHTML(prettyDate(account.updated_at || account.created_at))}</span>
          </div>
        </button>
      `;
      })
      .join('');
  }

  function clearEmailAccountForm(options = {}) {
    selectedEmailAccount = null;

    if (emailAccountLabelInput) emailAccountLabelInput.value = '';
    if (emailAccountAddressInput) emailAccountAddressInput.value = '';
    if (emailAccountProviderInput) emailAccountProviderInput.value = 'gmail';
    if (emailAccountAuthTypeInput) emailAccountAuthTypeInput.value = 'oauth2';
    if (emailAccountDisplayNameInput) emailAccountDisplayNameInput.value = '';
    if (emailAccountUsernameInput) emailAccountUsernameInput.value = '';
    if (emailAccountWorkspaceInput) emailAccountWorkspaceInput.value = '';
    if (emailAccountTagsInput) emailAccountTagsInput.value = '';
    if (emailAccountSourceInput) emailAccountSourceInput.value = '';
    if (emailAccountRetentionInput) emailAccountRetentionInput.value = '';
    if (emailAccountImapHostInput) emailAccountImapHostInput.value = '';
    if (emailAccountImapPortInput) emailAccountImapPortInput.value = '';
    if (emailAccountSmtpHostInput) emailAccountSmtpHostInput.value = '';
    if (emailAccountSmtpPortInput) emailAccountSmtpPortInput.value = '';
    if (emailAccountOauthAdvancedEl) emailAccountOauthAdvancedEl.open = false;
    resetEmailCredentialInputs();
    syncEmailAccountProviderFields();
    syncEmailAccountAuthFields();

    if (emailAccountModeBadgeEl) {
      emailAccountModeBadgeEl.textContent = 'New account';
    }
    if (deleteEmailAccountBtn) {
      deleteEmailAccountBtn.classList.add('d-none');
    }

    renderEmailAccountCredentialState(null);
    renderEmailOAuthConnectPanel();
    if (options.refreshList !== false) {
      renderEmailAccountsList(emailAccounts);
    }
    renderEmailAccountsSummary();
  }

  function applyEmailAccountToForm(account) {
    if (!account || typeof account !== 'object') {
      clearEmailAccountForm();
      return;
    }

    selectedEmailAccount = account;
    if (emailAccountLabelInput) emailAccountLabelInput.value = account.label || '';
    if (emailAccountAddressInput) emailAccountAddressInput.value = account.email_address || '';
    if (emailAccountProviderInput)
      emailAccountProviderInput.value =
        normalizeEmailProvider(account.provider || 'gmail') || 'gmail';
    if (emailAccountAuthTypeInput)
      emailAccountAuthTypeInput.value =
        normalizeEmailAuthType(account.auth_type || 'oauth2') || 'oauth2';
    if (emailAccountDisplayNameInput)
      emailAccountDisplayNameInput.value = account.display_name || '';
    if (emailAccountUsernameInput) emailAccountUsernameInput.value = account.username || '';
    if (emailAccountWorkspaceInput) emailAccountWorkspaceInput.value = account.workspace_id || '';
    if (emailAccountTagsInput)
      emailAccountTagsInput.value = Array.isArray(account.tags) ? account.tags.join(', ') : '';
    if (emailAccountSourceInput) emailAccountSourceInput.value = account.source || '';
    if (emailAccountRetentionInput)
      emailAccountRetentionInput.value = account.retention_policy || '';
    if (emailAccountImapHostInput) emailAccountImapHostInput.value = account.imap_host || '';
    if (emailAccountImapPortInput)
      emailAccountImapPortInput.value = account.imap_port ? String(account.imap_port) : '';
    if (emailAccountSmtpHostInput) emailAccountSmtpHostInput.value = account.smtp_host || '';
    if (emailAccountSmtpPortInput)
      emailAccountSmtpPortInput.value = account.smtp_port ? String(account.smtp_port) : '';
    if (emailAccountOauthAdvancedEl) emailAccountOauthAdvancedEl.open = false;
    resetEmailCredentialInputs();
    syncEmailAccountProviderFields();
    syncEmailAccountAuthFields();

    if (emailAccountModeBadgeEl) {
      emailAccountModeBadgeEl.textContent = emailAccountHasStoredConnection(account)
        ? 'Connected account'
        : 'Editing account';
    }
    if (deleteEmailAccountBtn) {
      deleteEmailAccountBtn.classList.remove('d-none');
    }

    renderEmailAccountCredentialState(account);
    renderEmailOAuthConnectPanel();
    renderEmailAccountsList(emailAccounts);
    renderEmailAccountsSummary();
  }

  function selectEmailAccount(accountID) {
    const match = emailAccounts.find(account => account.id === accountID) || null;
    if (!match) {
      clearEmailAccountForm();
      return;
    }
    applyEmailAccountToForm(match);
  }

  async function loadEmailAccounts(preferredAccountID = '') {
    if (!vaultStatus?.available || vaultStatus?.locked || !currentVaultID()) {
      emailAccounts = [];
      renderEmailAccountsList([]);
      clearEmailAccountForm({ refreshList: false });
      renderEmailAccountsSummary();
      return;
    }

    const data = await apiRequest(vaultURL('/api/vault/email-accounts'));
    emailAccounts = Array.isArray(data.accounts) ? data.accounts : [];
    renderEmailAccountsList(emailAccounts);

    const selectedID = String(preferredAccountID || selectedEmailAccount?.id || '').trim();
    if (selectedID) {
      const match = emailAccounts.find(account => account.id === selectedID) || null;
      if (match) {
        applyEmailAccountToForm(match);
      } else {
        clearEmailAccountForm({ refreshList: false });
      }
    } else {
      clearEmailAccountForm({ refreshList: false });
    }

    renderEmailAccountsSummary();
  }

  async function loadEmailOAuthProviders() {
    try {
      const data = await apiRequest('/api/vault/email-oauth/providers');
      const nextProviders = {};
      const items = Array.isArray(data.providers) ? data.providers : [];
      items.forEach(item => {
        const key = normalizeEmailProvider(item.provider);
        if (key) {
          nextProviders[key] = item;
        }
      });
      emailOAuthProviders = nextProviders;
      emailOAuthProviderLoadError = '';
    } catch (error) {
      console.error('Failed to load email OAuth providers:', error);
      emailOAuthProviders = {};
      emailOAuthProviderLoadError = error.message || 'Ori could not load OAuth provider status.';
    }

    renderEmailOAuthConnectPanel();
    renderEmailAccountsList(emailAccounts);
  }

  function buildEmailAccountBasePayload() {
    return {
      label: String(emailAccountLabelInput?.value || '').trim(),
      workspace_id: String(emailAccountWorkspaceInput?.value || '').trim(),
      tags: parseTags(emailAccountTagsInput?.value || ''),
      source: String(emailAccountSourceInput?.value || '').trim(),
      retention_policy: String(emailAccountRetentionInput?.value || '').trim(),
      provider: normalizeEmailProvider(emailAccountProviderInput?.value),
      email_address: String(emailAccountAddressInput?.value || '').trim(),
      display_name: String(emailAccountDisplayNameInput?.value || '').trim(),
      username: String(emailAccountUsernameInput?.value || '').trim(),
      auth_type: normalizeEmailAuthType(emailAccountAuthTypeInput?.value),
      imap_host: String(emailAccountImapHostInput?.value || '').trim(),
      imap_port: parseOptionalPort(emailAccountImapPortInput?.value),
      smtp_host: String(emailAccountSmtpHostInput?.value || '').trim(),
      smtp_port: parseOptionalPort(emailAccountSmtpPortInput?.value)
    };
  }

  function buildEmailOAuthStartURL() {
    const provider = normalizeEmailProvider(emailAccountProviderInput?.value);
    const providerStatus = currentEmailOAuthProviderStatus(provider);
    const basePayload = buildEmailAccountBasePayload();

    if (!currentVaultID()) {
      throw new Error('Create or select a vault before connecting an email account.');
    }
    if (!vaultStatus?.available || vaultStatus?.locked) {
      throw new Error('Unlock the selected vault before connecting an email account.');
    }
    if (!currentEmailOAuthConnectMode()) {
      throw new Error('Choose OAuth 2 for Google or Microsoft before starting the connect flow.');
    }
    if (!providerStatus.enabled) {
      throw new Error(providerStatus.reason || 'OAuth is not configured for this provider.');
    }
    if (!basePayload.email_address) {
      throw new Error('Email address is required before connecting the account.');
    }

    const params = new URLSearchParams();
    params.set('vault_id', currentVaultID());
    params.set('provider', provider);
    params.set('email_address', basePayload.email_address);

    if (basePayload.label) params.set('label', basePayload.label);
    if (basePayload.display_name) params.set('display_name', basePayload.display_name);
    if (basePayload.username) params.set('username', basePayload.username);
    if (basePayload.workspace_id) params.set('workspace_id', basePayload.workspace_id);
    if (Array.isArray(basePayload.tags) && basePayload.tags.length)
      params.set('tags', basePayload.tags.join(','));
    if (basePayload.source) params.set('source', basePayload.source);
    if (basePayload.retention_policy) params.set('retention_policy', basePayload.retention_policy);
    if (
      selectedEmailAccount?.id &&
      normalizeEmailProvider(selectedEmailAccount.provider) === provider
    ) {
      params.set('account_id', selectedEmailAccount.id);
    }

    return {
      url: `/api/vault/email-oauth/start?${params.toString()}`,
      providerLabel: oauthProviderButtonLabel(provider)
    };
  }

  async function startEmailOAuthFlow() {
    try {
      const start = buildEmailOAuthStartURL();
      clearEmailOAuthPopupState();
      setButtonLoading(emailAccountConnectBtn, true, `Opening ${start.providerLabel}`);
      emailOAuthPending = true;

      const popup = window.open(start.url, 'ori-email-oauth', 'popup=yes,width=560,height=760');
      if (!popup) {
        clearEmailOAuthPopupState();
        showInlineAlert(
          'Ori could not open the connection window. Allow popups and try again.',
          'warning'
        );
        return;
      }

      emailOAuthPopup = popup;
      popup.focus();

      emailOAuthPopupPollID = window.setInterval(() => {
        if (!emailOAuthPopup || emailOAuthPopup.closed) {
          const wasPending = emailOAuthPending;
          clearEmailOAuthPopupState();
          renderEmailOAuthConnectPanel();
          if (wasPending) {
            showInlineAlert(
              'Connection window closed before the account was connected.',
              'warning'
            );
          }
        }
      }, 400);
    } catch (error) {
      clearEmailOAuthPopupState();
      showInlineAlert(error.message || 'Failed to start the email connection flow.', 'error');
    }
  }

  async function saveEmailAccount() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before saving an email account.', 'warning');
      return;
    }
    if (!vaultStatus?.available || vaultStatus?.locked) {
      showInlineAlert('Unlock the selected vault before saving an email account.', 'warning');
      return;
    }

    const basePayload = buildEmailAccountBasePayload();
    if (!basePayload.email_address) {
      showInlineAlert('Email address is required before saving the account.', 'warning');
      return;
    }

    const connectMode = currentEmailOAuthConnectMode();
    const manualTokenProvided = Boolean(
      String(emailAccountAccessTokenInput?.value || '').trim() ||
      String(emailAccountRefreshTokenInput?.value || '').trim()
    );
    if (connectMode && !selectedEmailAccount?.id && !manualTokenProvided) {
      showInlineAlert(
        `This account is not connected yet. Use Connect with ${oauthProviderButtonLabel(basePayload.provider)} or open Advanced OAuth import to paste existing tokens.`,
        'warning'
      );
      return;
    }

    try {
      setButtonLoading(
        saveEmailAccountBtn,
        true,
        selectedEmailAccount ? 'Saving account' : 'Saving account'
      );

      let response;
      if (selectedEmailAccount?.id) {
        const updatePayload = { ...basePayload };
        const accessToken = String(emailAccountAccessTokenInput?.value || '').trim();
        const refreshToken = String(emailAccountRefreshTokenInput?.value || '').trim();
        const password = String(emailAccountPasswordInput?.value || '').trim();
        const clientID = String(emailAccountClientIdInput?.value || '').trim();
        const clientSecret = String(emailAccountClientSecretInput?.value || '').trim();
        const tokenEndpoint = String(emailAccountTokenEndpointInput?.value || '').trim();

        if (accessToken) updatePayload.access_token = accessToken;
        if (refreshToken) updatePayload.refresh_token = refreshToken;
        if (password) updatePayload.password = password;
        if (clientID) updatePayload.client_id = clientID;
        if (clientSecret) updatePayload.client_secret = clientSecret;
        if (tokenEndpoint) updatePayload.token_endpoint = tokenEndpoint;

        response = await apiRequest(
          `/api/vault/email-accounts/${encodeURIComponent(selectedEmailAccount.id)}`,
          {
            method: 'PATCH',
            body: updatePayload
          }
        );
      } else {
        response = await apiRequest('/api/vault/email-accounts', {
          method: 'POST',
          body: {
            ...basePayload,
            vault_id: currentVaultID(),
            credentials: {
              access_token: String(emailAccountAccessTokenInput?.value || '').trim(),
              refresh_token: String(emailAccountRefreshTokenInput?.value || '').trim(),
              password: String(emailAccountPasswordInput?.value || '').trim(),
              client_id: String(emailAccountClientIdInput?.value || '').trim(),
              client_secret: String(emailAccountClientSecretInput?.value || '').trim(),
              token_endpoint: String(emailAccountTokenEndpointInput?.value || '').trim()
            }
          }
        });
      }

      notify(selectedEmailAccount ? 'Email account updated.' : 'Email account saved.', 'success');
      const nextAccountID = String(response?.account?.id || '').trim();
      await refreshVault();
      if (nextAccountID) {
        selectEmailAccount(nextAccountID);
      }
    } catch (error) {
      console.error('Failed to save email account:', error);
      showInlineAlert(error.message || 'Failed to save email account.', 'error');
    } finally {
      setButtonLoading(saveEmailAccountBtn, false);
    }
  }

  async function deleteEmailAccount() {
    if (!selectedEmailAccount?.id) {
      showInlineAlert('Select an email account before deleting it.', 'warning');
      return;
    }

    const confirmed = window.confirm(
      `Delete email account "${selectedEmailAccount.label || selectedEmailAccount.email_address}" from ${vaultDisplayLabel(currentVault())}?`
    );
    if (!confirmed) {
      return;
    }

    try {
      setButtonLoading(deleteEmailAccountBtn, true, 'Deleting');
      await apiRequest(`/api/vault/email-accounts/${encodeURIComponent(selectedEmailAccount.id)}`, {
        method: 'DELETE'
      });
      notify('Email account deleted.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to delete email account:', error);
      showInlineAlert(error.message || 'Failed to delete email account.', 'error');
    } finally {
      setButtonLoading(deleteEmailAccountBtn, false);
    }
  }

  async function loadVaultStatus() {
    if (!currentVault() || currentVault().file_missing) {
      const status = {
        file_missing: Boolean(currentVault()?.file_missing),
        available: false,
        locked: true,
        writable: false,
        password_protected: false,
        requires_passphrase: false,
        message: 'Create a vault to begin storing encrypted records.',
        record_count: 0,
        secret_store: {
          backend: 'unavailable',
          available: false,
          writable: false,
          locked: true
        }
      };
      renderStatus(status);
      return status;
    }

    const status = window.OriVaultRecovery.verify(
      await apiRequest(vaultURL('/api/vault/status')),
      currentVaultID()
    );
    void window.OriVaultRecovery.locations(places, status, currentVault(), apiRequest).then(
      filterPlaces
    );
    filterPlaces();
    renderStatus(status);
    return status;
  }

  async function loadInventory(revision) {
    try {
      const data = await window.OriVaultRecovery.inventory(apiRequest, vaultURL, currentVaultID());
      if (revision !== refreshRevision) return;
      ({ records, folders, recordIndex } = data);
      recordsReady = true;
    } catch (error) {
      if (revision !== refreshRevision || error.name === 'AbortError') return;
      recordsFailed = true;
      records = [];
      folders = [];
      recordIndex.clear();
    }
    rebuildFolderTree();
    renderExplorer();
  }

  async function loadVaultGrants() {
    if (!currentVaultID()) {
      renderGrantsList([]);
      return;
    }

    try {
      const data = await apiRequest(vaultURL('/api/vault/grants'));
      if (!Array.isArray(data.grants) || data.grants.some(g => g.vault_id !== currentVaultID()))
        throw new Error('Access unavailable');
      renderGrantsList(data.grants);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      grants = [];
      grantsListEl.textContent = 'Access list unavailable. Refresh to try again.';
    }
  }

  async function refreshVault({ savedID } = {}) {
    const revision = ++refreshRevision;
    const selection = selectionRevision;
    const selectedRecordID = savedID || selectedRecord?.id;
    // Never keep what was read before a save or a refresh.
    contents.clear();
    if (!editorDialogOpen) selectedRecord = null;
    const selectedEmailAccountID = selectedEmailAccount?.id || '';
    recordsReady = recordsFailed = false;
    renderExplorer();
    try {
      await loadVaults();
      if (revision !== refreshRevision) return;
      const status = await loadVaultStatus();
      if (revision !== refreshRevision || !status.available || status.locked) return;
      renderExplorer();
      // Optional panels must never hide Lock or recovery, or reset a newer edit.
      await Promise.all([
        loadInventory(revision),
        loadDirectory().then(loadVaultGrants),
        loadEmailOAuthProviders(),
        loadEmailAccounts(selectedEmailAccountID).catch(error => {
          if (revision !== refreshRevision || error.name === 'AbortError') return;
          emailAccounts = [];
          clearEmailAccountForm({ refreshList: false });
          renderEmailAccountsList([]);
          showInlineAlert('Email accounts unavailable. Refresh to try again.', 'warning');
        })
      ]);
      if (revision !== refreshRevision || selection !== selectionRevision || editorDialogOpen)
        return;
      if (selectedRecordID && recordIndex.has(selectedRecordID)) {
        selectRecord(selectedRecordID);
      }
    } catch (error) {
      if (revision !== refreshRevision || error.name === 'AbortError') return;
      clearView();
      console.error('Failed to refresh vault:', error);
      showInlineAlert(error.message || 'Failed to refresh vault.', 'error');
    }
  }

  // Shows what the list says about a record. Reveal is what reads its contents.
  function selectRecord(recordID) {
    selectionRevision++;
    contents.clear();
    selectedRecord = recordByID(recordID);
    renderExplorer();
  }

  // Saving sends the whole contents back, so edit only what was just read.
  function focusEditor() {
    const record = contents.record(selectedRecord?.id);
    if (record) applyRecordToForm(record);
  }

  async function toggleVaultAccessFromExplorer(vaultID) {
    if (!vaultID) {
      return;
    }

    if (vaultID !== currentVaultID()) {
      switchVault(vaultID);
      return;
    }

    if (vaultStatus?.locked) {
      unlockPasswordInput.focus();
      return;
    }

    await lockVault();
  }

  async function uploadRecordAttachment(recordID, attachment) {
    const normalized = normalizeEntryAttachment(attachment);
    if (!normalized) {
      throw new Error('One of the attachments is invalid.');
    }

    const formData = new window.FormData();
    formData.append('file', attachmentBlob(normalized), normalized.name || 'attachment');
    if (normalized.kind) {
      formData.append('kind', normalized.kind);
    }

    return apiRequest(vaultURL(`/api/vault/records/${encodeURIComponent(recordID)}/attachments`), {
      method: 'POST',
      body: formData
    });
  }

  async function syncRecordAttachments(recordID, previousAttachments, nextAttachments) {
    if (!recordID) {
      return;
    }

    const previous = cloneEntryAttachments(previousAttachments);
    const next = cloneEntryAttachments(nextAttachments);
    const nextStoredIDs = new Set(
      next.filter(hasStoredAttachment).map(attachment => attachment.id)
    );

    for (const attachment of next) {
      if (hasStoredAttachment(attachment)) {
        continue;
      }

      await uploadRecordAttachment(recordID, attachment);
    }

    for (const attachment of previous) {
      if (!hasStoredAttachment(attachment) || nextStoredIDs.has(attachment.id)) {
        continue;
      }

      await apiRequest(
        vaultURL(
          `/api/vault/records/${encodeURIComponent(recordID)}/attachments/${encodeURIComponent(attachment.id)}`
        ),
        {
          method: 'DELETE'
        }
      );
    }
  }

  async function saveRecord() {
    if (!selectedRecord && currentVault()?.auto_unlock)
      return showInlineAlert(
        'Choose a password-only Vault for personal entries. This Vault opens automatically for email.',
        'warning'
      );
    if (!editorDialogOpen || editorPanel.inert || !entryTypeInput.value) return;
    const editing = Boolean(selectedRecord?.id);

    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before saving an entry.', 'warning');
      return;
    }

    if (!vaultStatus?.available || vaultStatus?.locked) {
      showInlineAlert(
        editing
          ? 'Unlock the selected vault before editing an entry.'
          : 'Unlock the selected vault before creating a new entry.',
        'warning'
      );
      return;
    }

    const payloadBody = {
      vault_id: currentVaultID(),
      type: entryTypeInput.value,
      workspace_id: entryWorkspaceInput.value.trim(),
      label: entryLabelInput.value.trim(),
      tags: parseTags(entryTagsInput.value),
      retention_policy: entryRetentionInput.value.trim()
    };

    if (!payloadBody.label) {
      showInlineAlert('Title is required before saving to the vault.', 'warning');
      return;
    }

    try {
      payloadBody.folder_path = normalizeFolderPathInput(entryFolderPathInput?.value);
      payloadBody.payload = payloadWithoutAttachments(parsePayloadInput());
    } catch (error) {
      showInlineAlert(error.message || 'Payload must be valid JSON.', 'warning');
      return;
    }

    const previousFiles = cloneEntryAttachments(entryAttachmentSnapshot);
    const nextFiles = cloneEntryAttachments(entryAttachments);
    editorPanel.inert = true;
    let persistedRecordID = selectedRecord?.id || '';
    let recordPersisted = false;

    try {
      setButtonLoading(saveEntryBtn, true, editing ? 'Updating entry' : 'Saving entry');

      let response;
      if (editing) {
        response = await apiRequest(
          vaultURL(`/api/vault/records/${encodeURIComponent(selectedRecord.id)}`),
          {
            method: 'PATCH',
            body: payloadBody
          }
        );
      } else {
        response = await apiRequest('/api/vault/records', {
          method: 'POST',
          body: payloadBody
        });
      }
      persistedRecordID = persistedRecordID || String(response?.record?.id || '').trim();
      recordPersisted = true;

      await syncRecordAttachments(persistedRecordID, previousFiles, nextFiles);

      closeVaultEditor({ restoreFocus: false });

      selectedFolderPath = folderNodePath(payloadBody.folder_path);
      notify(editing ? 'Vault entry updated.' : 'Vault entry saved.', 'success');
      await refreshVault({ savedID: persistedRecordID });
    } catch (error) {
      console.error('Failed to save vault entry:', error);
      if (recordPersisted) {
        closeVaultEditor({ restoreFocus: false });
        notify(
          editing
            ? 'Vault entry updated, but attachments need attention.'
            : 'Vault entry saved, but attachments need attention.',
          'warning'
        );
        await refreshVault({ savedID: persistedRecordID });
        showInlineAlert(
          error.message || 'The entry was saved, but attachments failed to sync.',
          'error'
        );
        return;
      }
      showInlineAlert(
        error.message ||
          (editing ? 'Failed to update vault entry.' : 'Failed to save vault entry.'),
        'error'
      );
    } finally {
      editorPanel.inert = false;
      setButtonLoading(saveEntryBtn, false);
    }
  }

  async function deleteRecord(recordID = selectedRecord?.id || '', triggerButton = null) {
    const targetRecord = recordID
      ? recordIndex.get(recordID) || (selectedRecord?.id === recordID ? selectedRecord : null)
      : selectedRecord;
    if (!recordID || !targetRecord) {
      return;
    }

    const confirmed = window.confirm(
      `Delete vault item "${targetRecord.label || targetRecord.id}"?`
    );
    if (!confirmed) {
      return;
    }

    const deleteButton = triggerButton || (selectedRecord?.id === recordID ? deleteEntryBtn : null);

    try {
      setButtonLoading(deleteButton, true, 'Deleting');
      await apiRequest(vaultURL(`/api/vault/records/${encodeURIComponent(recordID)}`), {
        method: 'DELETE'
      });
      notify('Vault item deleted.', 'success');
      if (selectedRecord?.id === recordID) {
        clearRecordForm({ hide: true });
      }
      await refreshVault();
    } catch (error) {
      console.error('Failed to delete vault item:', error);
      showInlineAlert(error.message || 'Failed to delete vault item.', 'error');
    } finally {
      setButtonLoading(deleteButton, false);
    }
  }

  function unlockError(message) {
    const alert = document.createElement('div');
    alert.className = 'alert alert-danger';
    alert.textContent = message;
    unlockFeedback.replaceChildren(alert);
    unlockPasswordInput.focus({ preventScroll: true });
    unlockFeedback.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  function unlockWait(message) {
    const note = document.createElement('div');
    note.className = 'alert alert-warning';
    note.setAttribute('role', 'status');
    note.textContent = message;
    unlockFeedback.replaceChildren(...(message ? [note] : []));
  }

  async function unlockVault() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before unlocking storage access.', 'warning');
      return;
    }

    if (unlockBtn.disabled) return;
    if (!String(unlockPasswordInput?.value || '').trim()) {
      unlockError('Enter the selected vault password before unlocking.');
      return;
    }

    try {
      setButtonLoading(unlockBtn, true, 'Unlocking');
      const { signal } = (unlocking = new AbortController());
      const send = () =>
        apiRequest(vaultURL('/api/vault/unlock'), {
          method: 'POST',
          signal,
          body: {
            vault_id: currentVaultID(),
            vault_password: unlockPasswordInput.value
          }
        });
      await window.OriVaultRecovery.whileWaiting(currentVaultID(), unlockWait, send);
      closeUnlockDialog({ restoreFocus: false });
      alertsEl.replaceChildren();
      await refreshVault();
      document.querySelector('#vaultTab .active')?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (error) {
      if (error.name === 'AbortError') return;
      closeUnlockDialog();
      unlockError(error.message || 'Failed to unlock vault.');
    } finally {
      setButtonLoading(unlockBtn, false);
    }
  }

  async function lockVault() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before changing vault access.', 'warning');
      return;
    }

    try {
      await window.OriVaultRecovery.lock(currentVaultID());
      notify('Vault locked.', 'success');
    } catch (error) {
      console.error('Failed to lock vault:', error);
      showInlineAlert(error.message || 'Failed to lock vault.', 'error');
    }
  }

  async function createGrant() {
    if (!vaultStatus?.available || vaultStatus.locked || !currentVaultID()) return;
    const grant = {
      vault_id: currentVaultID(),
      workspace_id: grantWorkspaceInput.value,
      actor_type: grantActorTypeInput.value,
      actor_id:
        grantActorTypeInput.value === 'plugin'
          ? grantPluginInput.value.trim()
          : grantActorIDInput.value,
      capability: grantCapabilityInput.value,
      record_type: grantRecordTypeInput.value.trim().toLowerCase()
    };
    const workspace = workspaces.get(grant.workspace_id);
    if (
      !workspace ||
      !grant.actor_id ||
      !grant.record_type ||
      (grant.actor_type === 'agent' && !workspace.agents.has(grant.actor_id))
    ) {
      showInlineAlert('Choose a workspace and recipient, then specify a record type.', 'warning');
      return;
    }
    const { title, scope, identifiers } = grantSummary(grant, workspaces, permissions);
    const check = view.guard();
    try {
      if (
        !(await review(
          `Give access to ${vaultDisplayLabel(currentVault())}?`,
          `${title}\n${scope}\n\n${identifiers}\n\nThis permission stays in effect until you revoke it.`,
          'Grant access'
        ))
      )
        return;
      check();
      setButtonLoading(createGrantBtn, true, 'Saving grant');
      await apiRequest('/api/vault/grants', { method: 'POST', body: grant });
      notify('Persistent grant saved.', 'success');
      await loadVaultGrants();
    } catch (error) {
      console.error('Failed to save grant:', error);
      showInlineAlert(error.message || 'Failed to save grant.', 'error');
    } finally {
      setButtonLoading(createGrantBtn, false);
    }
  }

  async function revokeGrant(grantID) {
    const grant = grants.find(item => item.id === grantID && item.vault_id === currentVaultID());
    if (!grant || !vaultStatus?.available || vaultStatus.locked) return;
    const { title, scope, identifiers } = grantSummary(grant, workspaces, permissions);
    const check = view.guard();
    try {
      if (
        !(await review(
          `Revoke access to ${vaultDisplayLabel(currentVault())}?`,
          `${title}\n${scope}\n\n${identifiers}\n\nOther permissions will not change.`,
          'Revoke permission'
        ))
      )
        return;
      check();
      await apiRequest(vaultURL(`/api/vault/grants/${encodeURIComponent(grantID)}`), {
        method: 'DELETE'
      });
      notify('Persistent grant revoked.', 'success');
      await loadVaultGrants();
    } catch (error) {
      console.error('Failed to revoke grant:', error);
      showInlineAlert(error.message || 'Failed to revoke grant.', 'error');
    }
  }

  async function exportVault() {
    if (!currentVaultID()) {
      showInlineAlert('Create or select a vault before exporting.', 'warning');
      return;
    }

    if (!exportConfirmInput.checked) {
      showInlineAlert('Confirm the export warning before generating an export.', 'warning');
      return;
    }

    const vaultPassword = String(exportVaultPasswordInput?.value || '');
    if (!vaultPassword.trim()) {
      showInlineAlert('Enter this vault’s password before exporting.', 'warning');
      return;
    }
    const bundlePassword = String(exportPasswordInput?.value || '').trim();
    if (!bundlePassword) {
      showInlineAlert('Choose a password for the exported file.', 'warning');
      return;
    }

    try {
      setButtonLoading(exportBtn, true, 'Exporting');
      const bundle = await window.OriVaultRecovery.exportBundle(apiRequest, {
        id: currentVaultID(),
        workspace: exportWorkspaceInput.value.trim(),
        vaultPassword,
        bundlePassword,
        say: message => showInlineAlert(message, 'warning', true)
      });

      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `ori-vault-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      closeExportDialog();
      const warning = window.OriVaultRecovery.exportNotice(blob);
      if (warning) showInlineAlert(warning, 'warning');
      else notify('Encrypted export generated. Check your downloads.', 'success');
    } catch (error) {
      console.error('Failed to export vault:', error);
      showInlineAlert(error.message || 'Failed to export vault.', 'error');
    } finally {
      setButtonLoading(exportBtn, false);
    }
  }

  async function importVault() {
    const file = importFileInput?.files?.[0] || null;
    if (!file) {
      showInlineAlert('Choose an export bundle before importing.', 'warning');
      return;
    }

    const importPassword = String(importPasswordInput?.value || '').trim();
    if (!importPassword) {
      showInlineAlert('Enter the import password before restoring a vault bundle.', 'warning');
      return;
    }

    const mode =
      importModeInput?.value === 'current' && canImportIntoCurrentVault() ? 'current' : 'new';
    if (mode === 'current' && !canImportIntoCurrentVault()) {
      showInlineAlert('Unlock the selected vault before importing into it.', 'warning');
      return;
    }

    const requestBody = new window.FormData();
    requestBody.append('file', file, String(file.name || 'vault-export.json'));
    requestBody.append('import_password', importPassword);

    if (mode === 'current') {
      requestBody.append('target_vault_id', currentVaultID());
    } else {
      const vaultPassword = String(importVaultPasswordInput?.value || '').trim();
      const confirmPassword = String(importConfirmVaultPasswordInput?.value || '').trim();
      if (vaultPassword !== confirmPassword) {
        showInlineAlert('The imported vault passwords do not match.', 'warning');
        return;
      }
      requestBody.append('create_vault_name', String(importVaultNameInput?.value || '').trim());
      requestBody.append(
        'create_vault_description',
        String(importVaultDescriptionInput?.value || '').trim()
      );
      requestBody.append('create_vault_password', vaultPassword);
    }

    try {
      const revision = ++importRevision;
      const check = view.guard();
      setButtonLoading(importBtn, true, 'Checking backup');
      const target =
        mode === 'current'
          ? vaultDisplayLabel(currentVault())
          : `New vault: ${requestBody.get('create_vault_name') || 'original name'}`;
      const response = await window.OriVaultRecovery.restore(
        apiRequest,
        requestBody,
        async message => {
          if (revision !== importRevision || !importDialogOpen) return false;
          const needsPassword = mode === 'new' && !requestBody.get('create_vault_password');
          const accepted = await review(
            'Restore preview',
            `${message}\n\nDestination: ${target}${needsPassword ? '\nSet a new vault password before restoring.' : ''}`,
            needsPassword ? 'Back to setup' : 'Confirm restore'
          );
          check();
          return accepted && !needsPassword && revision === importRevision;
        }
      );
      if (!response) return;

      const result = response?.result || {};
      if (result?.vault?.id) {
        changeViewedVault(result.vault.id);
      }

      if (importFileInput) importFileInput.value = '';
      if (importFileName) importFileName.textContent = 'No import file selected yet.';
      if (importPasswordInput) importPasswordInput.value = '';
      if (importVaultNameInput) importVaultNameInput.value = '';
      if (importVaultDescriptionInput) importVaultDescriptionInput.value = '';
      if (importVaultPasswordInput) importVaultPasswordInput.value = '';
      if (importConfirmVaultPasswordInput) importConfirmVaultPasswordInput.value = '';
      if (importModeInput) importModeInput.value = 'new';

      closeImportDialog({ restoreFocus: false });
      notify(
        `Restored to ${vaultDisplayLabel(result.vault)}: ${window.OriVaultRecovery.coverage(result)}`,
        'success'
      );
      await refreshVault();
    } catch (error) {
      if (error.partialRestore) {
        closeImportDialog();
        await refreshVault();
      }
      showInlineAlert(error.message || 'Failed to import vault bundle.', 'error');
    } finally {
      setButtonLoading(importBtn, false);
      syncImportControls();
    }
  }

  toggleUnlockPasswordBtn?.addEventListener('click', () => {
    if (!unlockPasswordInput) return;
    unlockPasswordInput.type = unlockPasswordInput.type === 'password' ? 'text' : 'password';
  });

  openCreateDialogBtn?.addEventListener('click', () => {
    openCreateDialog();
  });

  openExportDialogBtn?.addEventListener('click', () => {
    openExportDialog();
  });

  openImportDialogBtn?.addEventListener('click', () => {
    openImportDialog();
  });

  unlockBtn?.addEventListener('click', () => {
    unlockVault();
  });

  document.getElementById('vaultRetry').addEventListener('click', refreshVault);
  document.getElementById('vaultRestoreWithoutUnlock').addEventListener('click', openImportDialog);

  createCancelBtn?.addEventListener('click', () => {
    closeCreateDialog();
  });

  createOverlay?.addEventListener('click', event => {
    const dismissTrigger = event.target.closest('[data-action="dismiss-page-create-dialog"]');
    if (dismissTrigger) {
      closeCreateDialog();
    }
  });

  unlockPasswordInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      unlockVault();
    }
  });

  renameVaultBtn?.addEventListener('click', () => {
    updateVaultSpace();
  });

  deleteVaultBtn?.addEventListener('click', () => {
    deleteVaultSpace();
  });

  relinkVaultBtn?.addEventListener('click', () => {
    relinkVaultSpace();
  });

  attachExistingBtn?.addEventListener('click', () => {
    attachExistingVault();
  });

  createVaultSpaceBtn?.addEventListener('click', () => {
    createVaultSpace();
  });

  createStorageModeInput?.addEventListener('change', () => {
    syncCreateStorageInputs();
  });

  createStorageDirectoryInput?.addEventListener('input', () => {
    syncCreateStorageInputs();
  });

  createStorageBrowseBtn?.addEventListener('click', async () => {
    try {
      const nextPath = await browseForFolderPath(
        'Select Folder for Custom Vault Package',
        createStorageBrowseBtn
      );
      if (!nextPath) {
        return;
      }
      if (createStorageDirectoryInput) {
        createStorageDirectoryInput.value = nextPath;
      }
      syncCreateStorageInputs();
    } catch (error) {
      console.error('Failed to browse vault storage directory:', error);
      showInlineAlert(error.message || 'Failed to open folder picker.', 'error');
    }
  });

  editVaultNameInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      updateVaultSpace();
    }
  });

  newVaultNameInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createVaultSpace();
    }
  });

  createStorageDirectoryInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createVaultSpace();
    }
  });

  confirmVaultPasswordInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createVaultSpace();
    }
  });

  saveEntryBtn?.addEventListener('click', () => {
    saveRecord();
  });

  resetEntryBtn?.addEventListener('click', () => {
    if (editorRecord) {
      applyRecordToForm(editorRecord);
      return;
    }
    clearRecordForm();
    showVaultEditor();
  });

  explorerAddBtn?.addEventListener('click', () => {
    clearRecordForm();
    showVaultEditor();
  });

  explorerNewFolderBtn?.addEventListener('click', () => {
    openFolderComposer();
  });

  editorCloseBtn?.addEventListener('click', () => {
    closeVaultEditor();
  });

  editorOverlay?.addEventListener('click', event => {
    const dismissTrigger = event.target.closest('[data-action="dismiss-page-entry-dialog"]');
    if (dismissTrigger) {
      closeVaultEditor();
    }
  });

  revealPayloadBtn?.addEventListener('click', () => {
    togglePayloadReveal();
  });

  deleteEntryBtn?.addEventListener('click', () => {
    deleteRecord();
  });

  entryTypeInput?.addEventListener('change', () => {
    syncEntryComposerPresentation();
  });

  entryJsonModeInput?.addEventListener('change', () => {
    syncEntryComposerPresentation();
  });

  entryUseSelectedFolderBtn?.addEventListener('click', () => {
    if (entryFolderPathInput) {
      entryFolderPathInput.value = selectedFolderRelativePath();
    }
  });

  entryAttachBtn?.addEventListener('click', () => {
    entryAttachmentsInput?.click();
  });

  entryAttachmentsInput?.addEventListener('change', event => {
    addEntryAttachments(event.target.files).catch(error => {
      console.error('Failed to add vault attachments:', error);
      showInlineAlert(error.message || 'Failed to add attachment.', 'error');
    });
  });

  entryAttachmentsList?.addEventListener('click', event => {
    const target = event.target.closest('[data-action="remove-entry-attachment"]');
    if (!target) {
      return;
    }

    const attachmentID = target.getAttribute('data-attachment-id');
    if (attachmentID) {
      removeEntryAttachment(attachmentID);
    }
  });

  function filterPlaces() {
    const query = searchInput.value.trim().toLowerCase();
    const links = places.querySelectorAll('.pv-place');
    let matches = 0;
    for (const link of links) {
      link.hidden = !link.textContent.toLowerCase().includes(query);
      if (!link.hidden) matches++;
    }
    const count = document.getElementById('vaultPlaceCount');
    // Count verified destinations only, never statements or unresolvable scopes.
    count.hidden = !links.length || !places.dataset.complete;
    count.textContent = count.hidden
      ? ''
      : matches === links.length
        ? String(matches)
        : `${matches} of ${links.length}`;
    document.getElementById('vaultPlaceEmpty').hidden = !links.length || matches !== 0;
  }
  searchInput?.addEventListener('input', () => {
    filterPlaces();
    renderExplorerPreview();
  });
  folderFilter.addEventListener('change', () => selectFolder(folderFilter.value));
  folderToggle.addEventListener('click', () =>
    expand(folderToggle, folderToggle.getAttribute('aria-expanded') !== 'true')
  );
  grantToggle.addEventListener('click', () => {
    const show = grantToggle.getAttribute('aria-expanded') !== 'true';
    expand(grantToggle, show);
    if (show) grantWorkspaceInput.focus();
  });

  folderVaultTabsEl?.addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (!action) {
      return;
    }

    const vaultID = action.getAttribute('data-vault-id');
    if (action.getAttribute('data-action') === 'select-folder-vault-tab') {
      switchVault(vaultID);
      return;
    }

    if (action.getAttribute('data-action') === 'toggle-vault-access') {
      toggleVaultAccessFromExplorer(vaultID);
    }
  });

  folderTreeEl?.addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (!action) {
      return;
    }

    const folderPath = action.getAttribute('data-folder-path');
    if (action.getAttribute('data-action') === 'delete-folder') {
      deleteFolder(folderPath, action);
      return;
    }

    if (action.getAttribute('data-action') === 'toggle-folder') {
      toggleFolderNode(folderPath);
      return;
    }

    if (action.getAttribute('data-action') === 'select-folder') {
      if (folderCanToggle(folderPath)) {
        toggleFolderNode(folderPath);
      }
      selectFolder(folderPath);
      return;
    }

    if (action.getAttribute('data-action') === 'open-folder-composer') {
      openFolderComposer();
      return;
    }

    if (action.getAttribute('data-action') === 'save-folder-composer') {
      createFolderFromComposer();
      return;
    }

    if (action.getAttribute('data-action') === 'cancel-folder-composer') {
      closeFolderComposer();
    }
  });

  folderTreeEl?.addEventListener('keydown', event => {
    if (event.key !== 'Enter') {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches('[data-folder-create-input]')) {
      return;
    }
    event.preventDefault();
    createFolderFromComposer();
  });

  folderTreeEl?.addEventListener('dragstart', event => {
    const button = dragRecordButtonFromTarget(event.target);
    if (!button) {
      return;
    }

    beginRecordDrag(button, event);
  });

  folderTreeEl?.addEventListener('dragend', () => {
    clearRecordDrag();
  });

  folderTreeEl?.addEventListener('dragover', event => {
    if (!draggedRecordID) {
      return;
    }

    const folderButton = folderDropButtonFromTarget(event.target);
    if (!folderButton) {
      clearFolderDropTarget();
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    setFolderDropTarget(folderButton);
  });

  folderTreeEl?.addEventListener('dragleave', event => {
    if (!draggedRecordID) {
      return;
    }

    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && folderTreeEl.contains(nextTarget)) {
      return;
    }

    clearFolderDropTarget();
  });

  folderTreeEl?.addEventListener('drop', async event => {
    if (!draggedRecordID) {
      return;
    }

    const folderButton = folderDropButtonFromTarget(event.target);
    const recordID = draggedRecordID;
    clearRecordDrag();

    if (!folderButton) {
      return;
    }

    event.preventDefault();
    await moveRecordToFolder(
      recordID,
      folderPathFromNodePath(folderButton.getAttribute('data-folder-path'))
    );
  });

  folderBreadcrumbEl?.addEventListener('click', event => {
    const trigger = event.target.closest('[data-action="select-folder"]');
    if (!trigger) {
      return;
    }
    selectFolder(trigger.getAttribute('data-folder-path'));
  });

  explorerPreviewEl?.addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (!action) {
      return;
    }

    const actionName = action.getAttribute('data-action');
    if (actionName === 'select-record') {
      selectRecord(action.getAttribute('data-record-id'));
      explorerPreviewEl
        .querySelector('[data-action="toggle-payload"], [data-action="close-item"]')
        ?.focus();
      return;
    }

    if (actionName === 'toggle-payload') {
      togglePayloadReveal();
      return;
    }

    if (actionName === 'focus-editor') {
      focusEditor();
      return;
    }

    if (actionName === 'delete-record') {
      deleteRecord(action.getAttribute('data-record-id'), action);
      return;
    }

    if (actionName === 'close-item') {
      const id = selectedRecord?.id;
      clearRecordForm();
      Array.from(explorerPreviewEl.querySelectorAll('[data-record-id]'))
        .find(row => row.dataset.recordId === id)
        ?.focus();
      return;
    }

    if (actionName === 'download-attachment') {
      const attachments = entryAttachmentsFromPayload(contents.record(selectedRecord?.id)?.payload);
      const attachment = attachments.find(
        item => item.id === action.getAttribute('data-attachment-id')
      );
      if (attachment) {
        downloadAttachment(attachment);
      }
    }
  });

  explorerPreviewEl?.addEventListener('submit', contents.submit);
  explorerPreviewEl?.addEventListener('dragstart', event => {
    const button = dragRecordButtonFromTarget(event.target);
    if (!button) {
      return;
    }

    beginRecordDrag(button, event);
  });

  explorerPreviewEl?.addEventListener('dragend', () => {
    clearRecordDrag();
  });

  grantWorkspaceInput.addEventListener('change', updateRecipient);
  grantActorTypeInput.addEventListener('change', updateRecipient);
  grantCapabilityInput.addEventListener('change', () => {
    grantRecordTypeInput.value = {
      personal: 'personal_note',
      email: 'email_snippet',
      secrets: 'secret'
    }[grantCapabilityInput.value.split('.')[1]];
  });
  createGrantBtn?.addEventListener('click', () => {
    createGrant();
  });

  grantsListEl?.addEventListener('click', event => {
    const trigger = event.target.closest('[data-grant-id]');
    if (!trigger) {
      return;
    }
    revokeGrant(trigger.getAttribute('data-grant-id'));
  });

  window.addEventListener('message', async event => {
    if (event.origin !== window.location.origin) {
      return;
    }

    const payload = event.data;
    if (!payload || payload.type !== 'ori:vault-email-oauth') {
      return;
    }

    clearEmailOAuthPopupState();
    renderEmailOAuthConnectPanel();

    if (!payload.success) {
      showInlineAlert(payload.error || 'Ori could not connect the email account.', 'error');
      return;
    }

    notify(payload.message || 'Email account connected.', 'success');
    await refreshVault();

    const accountID = String(payload.account?.id || '').trim();
    if (accountID) {
      selectEmailAccount(accountID);
    }
  });

  emailAccountProviderInput?.addEventListener('change', () => {
    syncEmailAccountProviderFields();
  });

  emailAccountAuthTypeInput?.addEventListener('change', () => {
    syncEmailAccountAuthFields();
  });

  emailAccountConnectBtn?.addEventListener('click', () => {
    startEmailOAuthFlow();
  });

  saveEmailAccountBtn?.addEventListener('click', () => {
    saveEmailAccount();
  });

  resetEmailAccountBtn?.addEventListener('click', () => {
    clearEmailAccountForm();
  });

  deleteEmailAccountBtn?.addEventListener('click', () => {
    deleteEmailAccount();
  });

  emailAccountsListEl?.addEventListener('click', event => {
    const trigger = event.target.closest('[data-email-account-id]');
    if (!trigger) {
      return;
    }
    selectEmailAccount(trigger.getAttribute('data-email-account-id'));
  });

  exportBtn?.addEventListener('click', () => {
    exportVault();
  });

  exportCancelBtn?.addEventListener('click', () => {
    closeExportDialog();
  });

  exportOverlay?.addEventListener('click', event => {
    const dismissTrigger = event.target.closest('[data-action="dismiss-page-export-dialog"]');
    if (dismissTrigger) {
      closeExportDialog();
    }
  });

  importChooseFileBtn?.addEventListener('click', () => {
    importFileInput?.click();
  });

  importFileInput?.addEventListener('change', () => {
    const file = importFileInput?.files?.[0] || null;
    if (importFileName) {
      importFileName.textContent = file
        ? String(file.name || 'import-bundle.json')
        : 'No import file selected yet.';
    }
  });

  importModeInput?.addEventListener('change', () => {
    syncImportDialog();
  });

  importConfirmVaultPasswordInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      importVault();
    }
  });

  importPasswordInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      importVault();
    }
  });

  importBtn?.addEventListener('click', () => {
    importVault();
  });

  importCancelBtn?.addEventListener('click', () => {
    closeImportDialog();
  });

  importOverlay?.addEventListener('click', event => {
    const dismissTrigger = event.target.closest('[data-action="dismiss-page-import-dialog"]');
    if (dismissTrigger) {
      closeImportDialog();
    }
  });

  document.addEventListener('focusin', event => {
    const dialog = activePageDialog();
    if (dialog && !dialog.contains(event.target)) {
      (dialogControls(dialog)[0] || dialog).focus({ preventScroll: true });
    }
  });

  document.addEventListener('keydown', event => {
    if (reviewDialog.open) return;
    const dialog = activePageDialog();
    if (
      event.key === '/' &&
      !dialog &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      searchInput.offsetWidth &&
      !event.target.closest('input,textarea,select,[contenteditable]')
    ) {
      event.preventDefault();
      searchInput.focus();
      return;
    }
    if (event.key === 'Tab' && dialog) {
      const controls = dialogControls(dialog);
      const first = controls[0] || dialog;
      const last = controls[controls.length - 1] || dialog;
      if (
        !controls.length ||
        (event.shiftKey ? document.activeElement === first : document.activeElement === last) ||
        !controls.includes(document.activeElement)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
      return;
    }
    if (event.key !== 'Escape') {
      return;
    }

    if (editorDialogOpen) {
      closeVaultEditor();
      return;
    }

    if (createDialogOpen) {
      closeCreateDialog();
      return;
    }

    if (exportDialogOpen) {
      closeExportDialog();
      return;
    }

    if (importDialogOpen) {
      closeImportDialog();
    }
  });

  document.getElementById('vaultPageLock').addEventListener('click', lockVault);
  window.addEventListener('ori:vault-locked', event => {
    if (event.detail !== currentVaultID()) return;
    clearView();
    void refreshVault();
  });
  window.addEventListener('pagehide', clearView);
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });
  window.addEventListener('focus', async () => {
    if (!vaultStatus?.available || vaultStatus.locked) return;
    const id = currentVaultID();
    try {
      const status = window.OriVaultRecovery.verify(
        await apiRequest(vaultURL('/api/vault/status')),
        id
      );
      if (status.available && !status.locked) return contents.heard(status);
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
    if (id === currentVaultID()) {
      clearView();
      void refreshVault();
    }
  });
  const tabs = {
    contents: 'explorer-tab',
    access: 'grants-tab',
    backup: 'backup-tab',
    settings: 'settings-tab'
  };
  for (const [name, id] of Object.entries(tabs)) {
    document.getElementById(id).addEventListener('shown.bs.tab', () => {
      arrival.set('tab', name);
      if (alertsEl.querySelector('.alert-success')) alertsEl.replaceChildren();
      history.replaceState(null, '', '#' + arrival);
      contents.clear();
      renderExplorerPreview();
    });
  }
  const tab = arrival.get('tab') === 'grants' ? 'access' : arrival.get('tab');
  if (Object.hasOwn(tabs, tab))
    window.bootstrap?.Tab.getOrCreateInstance(document.getElementById(tabs[tab])).show();
  window.addEventListener('hashchange', () => {
    clearView();
    location.reload();
  });

  clearRecordForm();
  clearEmailAccountForm({ refreshList: false });
  syncCreateStorageInputs();
  syncEmailAccountProviderFields();
  syncEmailAccountAuthFields();
  syncImportControls();
  syncPageDialogs();
  const action = arrival.get('action');
  if (action) {
    arrival.delete('action');
    history.replaceState(
      null,
      '',
      location.pathname + location.search + (arrival.size ? '#' + arrival : '')
    );
  }
  void refreshVault().then(() => {
    if (action === 'restore') openImportDialog();
    if (action === 'create') openCreateDialog();
    if (action === 'manage') {
      document.getElementById('vaultMoreActions').open = true;
      if (section.dataset.vaultState === 'ready') document.getElementById('settings-tab').click();
      document.getElementById('vaultAttachExistingBtn').focus();
    }
  });
})();

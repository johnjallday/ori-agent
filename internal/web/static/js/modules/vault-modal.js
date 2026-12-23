(function () {
  const ROOT_FOLDER_PATH = 'vault';
  const DEFAULT_VAULT_ID = '';
  const view = window.OriVaultRecovery?.session();
  const DEFAULT_EXPANDED_FOLDERS = new Set([ROOT_FOLDER_PATH]);
  const MAX_ENTRY_ATTACHMENTS = 6;
  const MAX_ENTRY_ATTACHMENT_BYTES = 10 * 1024 * 1024;

  const TYPE_META = {
    personal_note: {
      label: 'Personal Note',
      folderName: 'Personal Notes'
    },
    email_snippet: {
      label: 'Email Snippet',
      folderName: 'Email Snippets'
    },
    secret: {
      label: 'Secret',
      folderName: 'Secrets'
    }
  };

  const state = {
    vaults: [],
    selectedVaultID: DEFAULT_VAULT_ID,
    status: null,
    records: [],
    folders: [],
    recordIndex: new Map(),
    recordsReady: false,
    // From the list: name, type, tags and folder. Its contents are in `contents`.
    selectedRecord: null,
    folderIndex: new Map(),
    expandedFolderPaths: new Set(DEFAULT_EXPANDED_FOLDERS),
    selectedFolderPath: ROOT_FOLDER_PATH,
    folderComposerOpen: false,
    hasHydrated: false,
    isHydrating: false,
    unlockDialogOpen: false,
    createDialogOpen: false,
    importDialogOpen: false,
    exportDialogOpen: false,
    entryDialogOpen: false,
    entryDialogMode: 'create',
    entryDialogRecord: null,
    entryAttachments: [],
    entryAttachmentSnapshot: []
  };

  let alertTimeoutId = 0;
  let elements = null;
  let draggedRecordID = '';
  let draggedRecordElement = null;
  let activeDropFolderButton = null;
  const contents = window.OriVaultRecovery?.contents({
    request: apiRequest,
    url: vaultURL,
    vault: activeVaultID,
    changed() {
      renderExplorerPreview();
      focusReveal();
    }
  });

  function escapeHTML(value) {
    return String(value || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function escapeSelectorValue(value) {
    const normalized = String(value || '');
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(normalized);
    }

    return normalized.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  }

  function slugifyFilename(value) {
    return (
      String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'vault'
    );
  }

  function canImportIntoCurrentVault() {
    return window.OriVaultRecovery.canRestoreInto(activeVault(), state.status);
  }

  function notify(message, type) {
    if (typeof window.notifyToast === 'function') {
      window.notifyToast(message, type || 'info');
      return;
    }

    if (window.Toast && typeof window.Toast.show === 'function') {
      window.Toast.show(message, type || 'info');
      return;
    }

    console[type === 'error' ? 'error' : 'log'](message);
  }

  function getElements() {
    const modal = document.getElementById('vaultModal');
    const launcher = document.getElementById('vaultLauncherButton');

    if (!modal || !launcher) {
      return null;
    }

    return {
      modal,
      launcher,
      launcherCount: document.getElementById('vaultNavCount'),
      title: document.getElementById('vaultModalLabel'),
      subtitle: document.getElementById('vaultModalSubtitle'),
      alert: document.getElementById('vaultModalAlert'),
      workspaceKicker: document.getElementById('vaultModalWorkspaceKicker'),
      workspaceTitle: document.getElementById('vaultModalWorkspaceTitle'),
      workspaceDescription: document.getElementById('vaultModalWorkspaceDescription'),
      loadingState: document.getElementById('vaultModalLoadingState'),
      vaultSelectionStack: document.getElementById('vaultModalVaultSelectionStack'),
      selectedVaultState: document.getElementById('vaultModalSelectedVaultState'),
      vaultHint: document.getElementById('vaultModalVaultHint'),
      vaultManageStack: document.getElementById('vaultModalVaultManageStack'),
      openEntryBtn: document.getElementById('vaultModalOpenEntryBtn'),
      newFolderBtn: document.getElementById('vaultModalNewFolderBtn'),
      openCreateVaultBtn: document.getElementById('vaultModalOpenCreateVaultBtn'),
      openImportBtn: document.getElementById('vaultModalOpenImportBtn'),
      openExportBtn: document.getElementById('vaultModalOpenExportBtn'),
      vaultSelect: document.getElementById('vaultModalVaultSelect'),
      vaultMeta: document.getElementById('vaultModalVaultMeta'),
      vaultRail: document.getElementById('vaultModalVaultRail'),
      editVaultNameInput: document.getElementById('vaultModalEditVaultName'),
      editVaultDescriptionInput: document.getElementById('vaultModalEditVaultDescription'),
      renameVaultBtn: document.getElementById('vaultModalRenameVaultBtn'),
      deleteVaultBtn: document.getElementById('vaultModalDeleteVaultBtn'),
      newVaultNameInput: document.getElementById('vaultModalNewVaultName'),
      newVaultDescriptionInput: document.getElementById('vaultModalNewVaultDescription'),
      newVaultPasswordInput: document.getElementById('vaultModalNewVaultPassword'),
      confirmVaultPasswordInput: document.getElementById('vaultModalConfirmVaultPassword'),
      createVaultBtn: document.getElementById('vaultModalCreateVaultBtn'),
      createOverlay: document.getElementById('vaultModalCreateOverlay'),
      createDialogTitle: document.getElementById('vaultModalCreateDialogTitle'),
      createDialogDescription: document.getElementById('vaultModalCreateDialogDescription'),
      createCancelBtn: document.getElementById('vaultModalCreateCancelBtn'),
      importOverlay: document.getElementById('vaultModalImportOverlay'),
      importDialogTitle: document.getElementById('vaultModalImportDialogTitle'),
      importDialogDescription: document.getElementById('vaultModalImportDialogDescription'),
      importChooseFileBtn: document.getElementById('vaultModalImportChooseFileBtn'),
      importFileInput: document.getElementById('vaultModalImportFileInput'),
      importFileName: document.getElementById('vaultModalImportFileName'),
      importPasswordInput: document.getElementById('vaultModalImportPassword'),
      importModeInput: document.getElementById('vaultModalImportMode'),
      importModeCurrentOption: document.getElementById('vaultModalImportModeCurrentOption'),
      importCurrentHint: document.getElementById('vaultModalImportCurrentHint'),
      importCreateFields: document.getElementById('vaultModalImportCreateFields'),
      importVaultNameInput: document.getElementById('vaultModalImportVaultName'),
      importVaultDescriptionInput: document.getElementById('vaultModalImportVaultDescription'),
      importVaultPasswordInput: document.getElementById('vaultModalImportVaultPassword'),
      importConfirmVaultPasswordInput: document.getElementById(
        'vaultModalImportConfirmVaultPassword'
      ),
      importBtn: document.getElementById('vaultModalImportBtn'),
      importCancelBtn: document.getElementById('vaultModalImportCancelBtn'),
      exportOverlay: document.getElementById('vaultModalExportOverlay'),
      exportDialogTitle: document.getElementById('vaultModalExportDialogTitle'),
      exportDialogDescription: document.getElementById('vaultModalExportDialogDescription'),
      exportVaultName: document.getElementById('vaultModalExportVaultName'),
      exportWorkspaceInput: document.getElementById('vaultModalExportWorkspaceId'),
      exportVaultPasswordInput: document.getElementById('vaultModalExportVaultPassword'),
      exportPasswordInput: document.getElementById('vaultModalExportPassword'),
      exportConfirmInput: document.getElementById('vaultModalExportConfirm'),
      exportBtn: document.getElementById('vaultModalExportBtn'),
      exportCancelBtn: document.getElementById('vaultModalExportCancelBtn'),
      entryOverlay: document.getElementById('vaultModalEntryOverlay'),
      entryDialogTitle: document.getElementById('vaultModalEntryDialogTitle'),
      entryCancelBtn: document.getElementById('vaultModalEntryCancelBtn'),
      unlockOverlay: document.getElementById('vaultModalUnlockOverlay'),
      unlockDialogTitle: document.getElementById('vaultModalUnlockDialogTitle'),
      unlockDialogDescription: document.getElementById('vaultModalUnlockDialogDescription'),
      unlockVaultName: document.getElementById('vaultModalUnlockVaultName'),
      passwordInput: document.getElementById('vaultModalUnlockPassword'),
      passwordHelp: document.getElementById('vaultModalUnlockPasswordHelp'),
      togglePasswordBtn: document.getElementById('vaultModalUnlockTogglePassword'),
      unlockBtn: document.getElementById('vaultModalUnlockBtn'),
      unlockCancelBtn: document.getElementById('vaultModalUnlockCancelBtn'),
      entryTypeInput: document.getElementById('vaultModalEntryType'),
      entryWorkspaceInput: document.getElementById('vaultModalEntryWorkspaceId'),
      entryLabelInput: document.getElementById('vaultModalEntryLabel'),
      entryFolderPathInput: document.getElementById('vaultModalEntryFolderPath'),
      entryUseSelectedFolderBtn: document.getElementById('vaultModalEntryUseSelectedFolderBtn'),
      entryAdvancedDetails: document.getElementById('vaultModalEntryAdvanced'),
      entryComposerLabel: document.getElementById('vaultModalEntryComposerLabel'),
      entryContentField: document.getElementById('vaultModalEntryContentField'),
      entryContentInput: document.getElementById('vaultModalEntryContent'),
      entryContentHelp: document.getElementById('vaultModalEntryContentHelp'),
      entryAttachBtn: document.getElementById('vaultModalEntryAttachBtn'),
      entryAttachmentsInput: document.getElementById('vaultModalEntryAttachmentsInput'),
      entryAttachmentsList: document.getElementById('vaultModalEntryAttachmentsList'),
      entryJsonModeInput: document.getElementById('vaultModalEntryJsonMode'),
      entryTagsInput: document.getElementById('vaultModalEntryTags'),
      entryRetentionInput: document.getElementById('vaultModalEntryRetention'),
      entryPayloadField: document.getElementById('vaultModalEntryPayloadField'),
      entryPayloadInput: document.getElementById('vaultModalEntryPayload'),
      saveBtn: document.getElementById('vaultModalSaveBtn'),
      resetBtn: document.getElementById('vaultModalResetBtn'),
      mainGrid: document.getElementById('vaultModalMainGrid'),
      folderTabPanel: document.getElementById('vaultModalFolderTabPanel'),
      folderVaultTabs: document.getElementById('vaultModalFolderVaultTabs'),
      searchInput: document.getElementById('vaultModalSearchInput'),
      recordsSummary: document.getElementById('vaultModalRecordsSummary'),
      breadcrumb: document.getElementById('vaultModalFolderBreadcrumb'),
      folderTree: document.getElementById('vaultModalFolderTree'),
      preview: document.getElementById('vaultModalExplorerPreview'),
      settingsLink: document.getElementById('vaultModalSettingsLink'),
      footer: modal.querySelector('.vault-modal-footer')
    };
  }

  function mountDialogOverlaysToModalRoot() {
    if (!elements?.modal) {
      return;
    }

    [
      elements.unlockOverlay,
      elements.createOverlay,
      elements.exportOverlay,
      elements.importOverlay,
      elements.entryOverlay
    ].forEach(function (overlay) {
      if (overlay && overlay.parentElement !== elements.modal) {
        elements.modal.appendChild(overlay);
      }
    });
  }

  function clearView() {
    view.reset();
    clearRecordDrag();
    elements.entryOverlay.inert = false;
    state.recordsReady = false;
    state.records = [];
    state.folders = [];
    state.recordIndex.clear();
    state.selectedFolderPath = ROOT_FOLDER_PATH;
    state.expandedFolderPaths = new Set(DEFAULT_EXPANDED_FOLDERS);
    state.folderComposerOpen = false;
    state.status = null;
    clearSelection();
    closeEntryDialog({ restoreFocus: false });
    closeImportDialog({ restoreFocus: false });
    closeExportDialog({ restoreFocus: false });
    closeCreateDialog({ restoreFocus: false });
    closeUnlockDialog({ restoreFocus: false });
    resetImportForm();
    resetExportForm();
    resetCreateForm();
    elements.searchInput.value = '';
    elements.passwordInput.value = '';
    elements.passwordInput.type = 'password';
    showAlert('');
    window.OriVaultRecovery.locations(document.getElementById('vaultModalPrivate'));
    rebuildFolderTree();
    renderExplorer();
    applyModalMode();
  }

  function activeVaultID() {
    return String(state.selectedVaultID || '').trim();
  }

  function activeVault() {
    return (
      state.vaults.find(function (item) {
        return item.id === activeVaultID();
      }) || null
    );
  }

  function vaultURL(path, vaultID) {
    const selectedVaultID = String(vaultID || activeVaultID()).trim();
    if (!selectedVaultID) {
      return path;
    }

    const separator = path.includes('?') ? '&' : '?';
    return path + separator + 'vault_id=' + encodeURIComponent(selectedVaultID);
  }

  async function apiRequest(url, options) {
    const check = view?.guard();
    const isFormData = options?.body instanceof window.FormData;
    const request = {
      cache: 'no-store',
      signal: options?.signal,
      method: options?.method || 'GET',
      headers: {
        ...(options?.headers || {})
      }
    };

    if (
      options &&
      Object.prototype.hasOwnProperty.call(options, 'body') &&
      request.method !== 'GET'
    ) {
      if (isFormData) {
        request.body = options.body;
      } else {
        request.headers['Content-Type'] = 'application/json';
        request.body = JSON.stringify(options.body);
      }
    }

    const response = await fetch(url, request);
    const contentType = response.headers.get('content-type') || '';
    let data = null;

    if (contentType.includes('application/json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      data = text ? { error: text } : {};
    }

    check?.();
    if (!response.ok) {
      throw window.OriVaultRecovery.refusal(response, data);
    }

    return data;
  }

  function setButtonLoading(button, loading, loadingLabel) {
    if (!button) {
      return;
    }

    if (loading) {
      button.dataset.originalLabel = button.innerHTML;
      button.disabled = true;
      button.innerHTML =
        '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>' +
        String(loadingLabel || 'Working');
      return;
    }

    if (button.dataset.originalLabel) {
      button.innerHTML = button.dataset.originalLabel;
      delete button.dataset.originalLabel;
    }
    button.disabled = false;
  }

  function clearDialogAlerts() {
    elements.modal.querySelectorAll('.vault-modal-dialog-alert').forEach(host => host.remove());
  }

  function showAlert(message, type, stays = false) {
    if (!elements || !elements.alert) {
      notify(message, type);
      return;
    }

    window.clearTimeout(alertTimeoutId);
    clearDialogAlerts();
    if (!message) {
      elements.alert.innerHTML = '';
      return;
    }

    // What a dialog has to say belongs in it: the window's own line is behind
    // its backdrop. There it stays until the next message or the next opening.
    const dialog = elements.modal.querySelector(
      '.vault-modal-unlock-overlay:not([hidden]) [role="dialog"]'
    );
    let host = elements.alert;
    if (dialog) {
      host = document.createElement('div');
      host.className = 'vault-modal-alert vault-modal-dialog-alert';
      dialog.prepend(host);
    }

    const classMap = {
      success: 'alert-success',
      error: 'alert-danger',
      warning: 'alert-warning',
      info: 'alert-info'
    };

    host.innerHTML =
      '<div class="alert ' +
      (classMap[type] || classMap.info) +
      ' mb-0" role="alert">' +
      escapeHTML(message) +
      '</div>';

    if (dialog) host.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (dialog || stays) return;
    alertTimeoutId = window.setTimeout(function () {
      if (elements && elements.alert) {
        elements.alert.innerHTML = '';
      }
    }, 4500);
  }

  function parseTags(rawValue) {
    return String(rawValue || '')
      .split(',')
      .map(function (tag) {
        return tag.trim();
      })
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
    return size.toFixed(digits) + ' ' + units[unitIndex];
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

    return 'attachment-' + String(Date.now()) + '-' + String(Math.random()).slice(2, 8);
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
      name: name,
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
    Object.keys(payload).forEach(function (key) {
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
      next.attachments = attachments.map(function (item) {
        return {
          id: item.id,
          name: item.name,
          mime_type: item.mime_type,
          size_bytes: item.size_bytes,
          kind: item.kind
        };
      });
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
    return contentBase64 ? 'data:' + mimeType + ';base64,' + contentBase64 : '';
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
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();

      reader.onload = function () {
        const result = String(reader.result || '');
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };

      reader.onerror = function () {
        reject(new Error('Failed to read file "' + String(file?.name || 'attachment') + '".'));
      };

      reader.readAsDataURL(file);
    });
  }

  function _readFileAsText(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();

      reader.onload = function () {
        resolve(String(reader.result || ''));
      };

      reader.onerror = function () {
        reject(new Error('Failed to read file "' + String(file?.name || 'import bundle') + '".'));
      };

      reader.readAsText(file);
    });
  }

  function totalAttachmentBytes(attachments) {
    return (Array.isArray(attachments) ? attachments : []).reduce(function (total, attachment) {
      return total + Number(attachment?.size_bytes || 0);
    }, 0);
  }

  function renderEntryAttachments() {
    if (!elements?.entryAttachmentsList) {
      return;
    }

    if (!state.entryAttachments.length) {
      elements.entryAttachmentsList.innerHTML =
        '<div class="vault-modal-attachments-empty">No files or images attached yet.</div>';
      return;
    }

    elements.entryAttachmentsList.innerHTML = state.entryAttachments
      .map(function (attachment) {
        return (
          '<div class="vault-modal-attachment-item">' +
          '<div class="vault-modal-attachment-item-main">' +
          '<span class="vault-modal-attachment-icon">' +
          attachmentIcon(attachment.kind) +
          '</span>' +
          '<div class="vault-modal-attachment-copy">' +
          '<div class="vault-modal-attachment-name">' +
          escapeHTML(attachment.name) +
          '</div>' +
          '<div class="vault-modal-attachment-meta">' +
          escapeHTML(
            [
              attachment.kind === 'image' ? 'Image' : 'File',
              formatBytes(attachment.size_bytes)
            ].join(' • ')
          ) +
          '</div>' +
          '</div>' +
          '</div>' +
          '<button type="button" class="modern-btn modern-btn-secondary vault-modal-attachment-remove" data-action="remove-entry-attachment" data-attachment-id="' +
          escapeHTML(attachment.id) +
          '">Remove</button>' +
          '</div>'
        );
      })
      .join('');
  }

  async function addEntryAttachments(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) {
      return;
    }

    const nextAttachments = state.entryAttachments.slice();
    const rejected = [];

    if (nextAttachments.length >= MAX_ENTRY_ATTACHMENTS) {
      showAlert(
        'You can attach up to ' + String(MAX_ENTRY_ATTACHMENTS) + ' files per vault entry.',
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
        file: file
      });
    }

    state.entryAttachments = nextAttachments;
    renderEntryAttachments();

    if (elements?.entryAttachmentsInput) {
      elements.entryAttachmentsInput.value = '';
    }

    if (rejected.length) {
      showAlert(
        'Some attachments were skipped. Entries support up to ' +
          String(MAX_ENTRY_ATTACHMENTS) +
          ' files and ' +
          formatBytes(MAX_ENTRY_ATTACHMENT_BYTES) +
          ' total.',
        'warning'
      );
      return;
    }

    showAlert('');
  }

  function removeEntryAttachment(attachmentID) {
    state.entryAttachments = state.entryAttachments.filter(function (item) {
      return item.id !== attachmentID;
    });
    renderEntryAttachments();
  }

  function downloadAttachment(attachment) {
    const normalized = normalizeEntryAttachment(attachment);
    if (!normalized) {
      showAlert('That attachment could not be opened.', 'warning');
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
      window.setTimeout(function () {
        window.URL.revokeObjectURL(objectURL);
      }, 0);
    }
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

  function parsePayloadInput() {
    const useJSON = Boolean(elements?.entryJsonModeInput?.checked);
    if (!useJSON) {
      return entrySimplePayload(
        elements?.entryTypeInput?.value,
        elements?.entryContentInput?.value
      );
    }

    const raw = String(elements?.entryPayloadInput?.value || '').trim();
    if (!raw) {
      return {};
    }

    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new Error('Payload must be valid JSON.');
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
      ['personal_note', 'email_snippet', 'secret'].some(function (type) {
        return normalized === defaultPayloadValue(type);
      })
    );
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

  function _recordTypeFolderName(type) {
    const normalized = normalizeRecordType(type);
    return TYPE_META[normalized]?.folderName || recordTypeLabel(normalized);
  }

  function normalizeFolderPathInput(value) {
    const rawSegments = String(value || '')
      .replaceAll('\\', '/')
      .split('/');
    const segments = rawSegments
      .map(function (segment) {
        return segment.trim();
      })
      .filter(Boolean);

    if (
      segments.some(function (segment) {
        return segment === '.' || segment === '..';
      })
    ) {
      throw new Error('Folder paths cannot contain "." or "..".');
    }

    return segments.join('/');
  }

  function folderNodePath(folderPath) {
    const normalized = normalizeFolderPathInput(folderPath);
    return normalized ? 'folder:' + normalized : ROOT_FOLDER_PATH;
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
    return folderPathSegments(folderPath).map(function (_, index, segments) {
      return segments.slice(0, index + 1).join('/');
    });
  }

  function folderNameFromPath(folderPath) {
    const segments = folderPathSegments(folderPath);
    return segments[segments.length - 1] || vaultDisplayLabel(activeVault()) || 'Vault Root';
  }

  function selectedFolderRelativePath() {
    return folderPathFromNodePath(state.selectedFolderPath);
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
    return normalizedBase + '/' + normalizedNext;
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
    const dataKeys = keys.filter(function (item) {
      return item !== 'attachments';
    });

    if (!dataKeys.length) {
      return true;
    }

    return dataKeys.length === 1 && dataKeys[0] === key && typeof payload[key] === 'string';
  }

  function isEditingEntryDialog() {
    return state.entryDialogMode === 'edit' && Boolean(state.entryDialogRecord?.id);
  }

  function resetEntryDialogState() {
    state.entryDialogMode = 'create';
    state.entryDialogRecord = null;
    state.entryAttachmentSnapshot = [];
  }

  function populateEntryForm(record) {
    if (!elements || !record) {
      return;
    }

    const normalizedType = normalizeRecordType(record.type);
    const payload = record.payload ?? {};
    const payloadCore = payloadWithoutAttachments(payload) || {};
    const useJSON = !canUseSimpleEntryComposer(normalizedType, payload);
    const payloadValue = prettyPayload(payloadCore);

    elements.entryTypeInput.value = normalizedType;
    elements.entryWorkspaceInput.value = String(record.workspace_id || '');
    elements.entryLabelInput.value = String(record.label || '');
    if (elements.entryFolderPathInput) {
      elements.entryFolderPathInput.value = String(record.folder_path || '');
    }
    elements.entryContentInput.value = entryContentFromPayload(normalizedType, payload);
    elements.entryJsonModeInput.checked = useJSON;
    elements.entryTagsInput.value = Array.isArray(record.tags) ? record.tags.join(', ') : '';
    elements.entryRetentionInput.value = String(record.retention_policy || '');
    state.entryAttachments = entryAttachmentsFromPayload(payload);
    state.entryAttachmentSnapshot = cloneEntryAttachments(state.entryAttachments);
    elements.entryPayloadInput.value =
      payloadValue === '{}' ? defaultPayloadValue(normalizedType) : payloadValue;

    if (elements.entryAdvancedDetails) {
      elements.entryAdvancedDetails.open = Boolean(
        record.workspace_id ||
        (Array.isArray(record.tags) && record.tags.length) ||
        record.retention_policy
      );
    }

    renderEntryAttachments();
    syncEntryComposerPresentation();
  }

  function syncEntryComposerPresentation() {
    if (!elements) {
      return;
    }

    const normalizedType = normalizeRecordType(elements.entryTypeInput?.value || 'personal_note');
    const useJSON = Boolean(elements.entryJsonModeInput?.checked);

    if (elements.entryComposerLabel) {
      elements.entryComposerLabel.textContent = useJSON ? 'Structured payload' : 'Private content';
      elements.entryComposerLabel.setAttribute(
        'for',
        useJSON ? 'vaultModalEntryPayload' : 'vaultModalEntryContent'
      );
    }

    if (elements.entryLabelInput) {
      elements.entryLabelInput.placeholder = entryLabelPlaceholder(normalizedType);
    }

    if (elements.entryContentInput) {
      elements.entryContentInput.placeholder = entryContentPlaceholder(normalizedType);
    }

    if (elements.entryContentHelp) {
      elements.entryContentHelp.textContent = useJSON
        ? 'Use JSON only if you want named fields or nested data.'
        : 'Write normal text here. Ori will turn it into an encrypted record for you.';
    }

    if (elements.entryContentField) {
      elements.entryContentField.hidden = useJSON;
    }

    if (elements.entryPayloadField) {
      elements.entryPayloadField.hidden = !useJSON;
    }

    if (useJSON && elements.entryPayloadInput) {
      const rawPayload = String(elements.entryPayloadInput.value || '').trim();
      if (isDefaultPayloadTemplate(rawPayload)) {
        const content = String(elements.entryContentInput?.value || '').trim();
        elements.entryPayloadInput.value = content
          ? prettyPayload(entrySimplePayload(normalizedType, content))
          : defaultPayloadValue(normalizedType);
      }
    } else if (!useJSON && elements.entryContentInput) {
      const currentContent = String(elements.entryContentInput.value || '').trim();
      const rawPayload = String(elements.entryPayloadInput?.value || '').trim();
      if (!currentContent && rawPayload) {
        try {
          const payload = JSON.parse(rawPayload);
          const extracted = entryContentFromPayload(normalizedType, payload);
          if (extracted) {
            elements.entryContentInput.value = extracted;
          }
        } catch (error) {
          // Keep the user's content area blank if the payload is intentionally custom.
        }
      }
    }
  }

  function setLauncherActive(active) {
    if (!elements || !elements.launcher) {
      return;
    }

    elements.launcher.classList.toggle('active', Boolean(active));
    elements.launcher.setAttribute('aria-expanded', active ? 'true' : 'false');
  }

  function updateLauncherCount(status) {
    if (!elements || !elements.launcherCount) {
      return;
    }

    const launcher = document.getElementById('vaultLauncherButton');
    if (launcher && !launcher.hasAttribute('aria-current')) {
      const label = !status?.available ? 'Unavailable' : status.locked ? 'Locked' : 'Unlocked';
      launcher.title = status
        ? `${status.vault_name || activeVault()?.name || 'Vault'} · ${label}`
        : 'Open vaults';
    }
    if (!status?.available || status.locked !== false || !Number.isInteger(status.record_count)) {
      elements.launcherCount.textContent = '0';
      elements.launcherCount.classList.add('is-hidden');
      return;
    }

    elements.launcherCount.textContent = String(status?.record_count || 0);
    elements.launcherCount.classList.remove('is-hidden');
  }

  function vaultRecordCount(vaultItem) {
    const count = Number(vaultItem?.record_count || 0);
    return Number.isFinite(count) ? count : 0;
  }

  function vaultsHoldRecords(vaults) {
    return (Array.isArray(vaults) ? vaults : []).some(function (item) {
      return vaultRecordCount(item) > 0 || item.private_items > 0;
    });
  }

  // The top-bar launcher is on demand: navbar.tmpl renders it hidden (except
  // on the vault page) and it appears once any vault holds a record. It is
  // only ever revealed, so it never vanishes under an open modal (nav-collapse
  // FR6).
  function revealLauncherIfVaultsHoldRecords(vaults) {
    if (!vaultsHoldRecords(vaults)) {
      return;
    }
    const launcher = document.getElementById('vaultLauncherButton');
    if (launcher) {
      launcher.hidden = false;
    }
    const divider = document.getElementById('vaultLauncherDivider');
    if (divider) {
      divider.hidden = false;
    }
  }

  async function loadLauncherVisibility(refresh = false) {
    const launcher = document.getElementById('vaultLauncherButton');
    if (!launcher || (!launcher.hidden && !refresh) || launcher.hasAttribute?.('aria-current')) {
      return;
    }
    try {
      const data = await apiRequest('/api/vault/vaults');
      revealLauncherIfVaultsHoldRecords(data?.vaults);
      if (!launcher.hidden && elements && !elements.modal.classList.contains('show')) {
        const id = await window.OriPrivateHome.viewed(data.vaults);
        const status = window.OriVaultRecovery.verify(
          await apiRequest(vaultURL('/api/vault/status', id)),
          id
        );
        if (!elements.modal.classList.contains('show')) updateLauncherCount(status);
      }
    } catch (error) {
      if (error.name !== 'AbortError') updateLauncherCount(null);
    }
  }

  function vaultDisplayLabel(vaultItem) {
    if (!vaultItem) {
      return 'Vault';
    }
    return String(vaultItem.name || 'Vault');
  }

  function currentVaultActionButton() {
    return (
      elements?.folderVaultTabs?.querySelector('[data-action="toggle-vault-access"]') ||
      elements?.vaultRail?.querySelector('[data-action="toggle-vault-access"]') ||
      null
    );
  }

  function currentVaultTabButton() {
    const activeID = activeVaultID();
    if (!activeID || !elements?.folderVaultTabs) {
      return null;
    }

    return (
      Array.from(
        elements.folderVaultTabs.querySelectorAll('[data-action="select-folder-vault-tab"]')
      ).find(function (button) {
        return button.getAttribute('data-vault-id') === activeID;
      }) || null
    );
  }

  function vaultLockIcon(locked) {
    if (locked) {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12,1A5,5 0 0,1 17,6V8H18A2,2 0 0,1 20,10V21A2,2 0 0,1 18,23H6A2,2 0 0,1 4,21V10A2,2 0 0,1 6,8H7V6A5,5 0 0,1 12,1M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3M12,12A2,2 0 0,0 10,14A2,2 0 0,0 11,15.73V18H13V15.73A2,2 0 0,0 14,14A2,2 0 0,0 12,12Z"/></svg>';
    }

    return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10" width="15" height="10" rx="2.5"></rect><path d="M9 10V7.6A3.6 3.6 0 0 1 15.3 5.2"></path><path d="M15.2 5.2L18 7.8"></path><path d="M12 14.2V16.2"></path></svg>';
  }

  function syncCreateDialog() {
    if (!elements?.createOverlay) {
      return;
    }

    const showEmptyCreateMode = state.hasHydrated && state.vaults.length === 0;
    const canShow = Boolean(state.createDialogOpen);

    if (elements.createDialogTitle) {
      elements.createDialogTitle.textContent = showEmptyCreateMode
        ? 'Create Your First Vault'
        : 'Create New Vault';
    }

    if (elements.createDialogDescription) {
      elements.createDialogDescription.textContent = showEmptyCreateMode
        ? 'Start with one encrypted vault. Each vault has its own password and protected record set.'
        : 'Create a separately encrypted vault with its own password.';
    }

    if (elements.openCreateVaultBtn) {
      elements.openCreateVaultBtn.textContent = showEmptyCreateMode
        ? 'Create First Vault'
        : 'New Vault';
    }

    if (elements.createVaultBtn && !elements.createVaultBtn.disabled) {
      elements.createVaultBtn.textContent = showEmptyCreateMode
        ? 'Create First Vault'
        : 'Create Vault';
    }

    elements.createOverlay.hidden = !canShow;
    elements.modal?.classList.toggle('has-create-dialog', canShow);
  }

  function resetImportForm() {
    if (!elements) {
      return;
    }

    if (elements.importFileInput) {
      elements.importFileInput.value = '';
    }
    if (elements.importFileName) {
      elements.importFileName.textContent = 'No import file selected yet.';
    }
    if (elements.importPasswordInput) {
      elements.importPasswordInput.value = '';
    }
    if (elements.importModeInput) {
      elements.importModeInput.value = 'new';
    }
    if (elements.importVaultNameInput) {
      elements.importVaultNameInput.value = '';
    }
    if (elements.importVaultDescriptionInput) {
      elements.importVaultDescriptionInput.value = '';
    }
    if (elements.importVaultPasswordInput) {
      elements.importVaultPasswordInput.value = '';
    }
    if (elements.importConfirmVaultPasswordInput) {
      elements.importConfirmVaultPasswordInput.value = '';
    }
  }

  function syncImportDialog() {
    if (!elements?.importOverlay) {
      return;
    }

    const canImportCurrent = canImportIntoCurrentVault();
    const canShow = Boolean(state.importDialogOpen && state.hasHydrated);

    if (elements.importModeCurrentOption) {
      elements.importModeCurrentOption.disabled = !canImportCurrent;
      elements.importModeCurrentOption.hidden = !canImportCurrent;
    }

    if (
      elements.importModeInput &&
      (!canImportCurrent || elements.importModeInput.value !== 'current')
    ) {
      if (!elements.importModeInput.value || !canImportCurrent) {
        elements.importModeInput.value = 'new';
      }
    }

    const mode =
      elements.importModeInput?.value === 'current' && canImportCurrent ? 'current' : 'new';
    const currentVaultName = vaultDisplayLabel(activeVault());

    if (elements.importDialogDescription) {
      elements.importDialogDescription.textContent =
        mode === 'current'
          ? 'Import the encrypted bundle into ' +
            currentVaultName +
            '. The selected vault stays unlocked while Ori writes the restored records.'
          : 'Import the encrypted bundle into a freshly created vault with its own Ori password.';
    }

    if (elements.importCurrentHint) {
      elements.importCurrentHint.hidden = mode !== 'current';
      elements.importCurrentHint.textContent =
        'The selected vault "' + currentVaultName + '" is unlocked and ready for imported records.';
    }

    if (elements.importCreateFields) {
      elements.importCreateFields.hidden = mode !== 'new';
    }

    elements.importOverlay.hidden = !canShow;
    elements.modal?.classList.toggle('has-import-dialog', canShow);

    if (!canShow && elements.importBtn && !elements.importBtn.dataset.originalLabel) {
      resetImportForm();
    }
  }

  function resetExportForm() {
    if (!elements) {
      return;
    }

    if (elements.exportWorkspaceInput) {
      elements.exportWorkspaceInput.value = '';
    }
    if (elements.exportVaultPasswordInput) {
      elements.exportVaultPasswordInput.value = '';
    }
    if (elements.exportPasswordInput) {
      elements.exportPasswordInput.value = '';
    }
    if (elements.exportConfirmInput) {
      elements.exportConfirmInput.checked = false;
    }
  }

  function syncExportDialog() {
    if (!elements?.exportOverlay) {
      return;
    }

    const selectedVault = activeVault();
    const vaultLabel = vaultDisplayLabel(selectedVault);
    const canShow = Boolean(state.exportDialogOpen && state.hasHydrated && activeVaultID());

    if (elements.exportVaultName) {
      elements.exportVaultName.textContent = vaultLabel;
    }

    if (elements.exportDialogDescription) {
      elements.exportDialogDescription.textContent =
        'Create a password-protected export bundle for ' +
        vaultLabel +
        ' so it can be moved or archived safely.';
    }

    elements.exportOverlay.hidden = !canShow;
    elements.modal?.classList.toggle('has-export-dialog', canShow);

    if (!canShow && elements.exportBtn && !elements.exportBtn.dataset.originalLabel) {
      resetExportForm();
    }
  }

  function syncEntryDialog() {
    if (!elements?.entryOverlay) {
      return;
    }

    const selectedVault = activeVault();
    const vaultLabel = vaultDisplayLabel(selectedVault);
    const canShow = Boolean(
      state.entryDialogOpen && state.status && state.status.available && !state.status.locked
    );
    const editing = isEditingEntryDialog();

    if (elements.entryDialogTitle) {
      elements.entryDialogTitle.textContent = editing ? 'Edit Vault Item' : 'New Vault Item';
    }

    if (elements.saveBtn && !elements.saveBtn.dataset.originalLabel) {
      elements.saveBtn.textContent = editing ? 'Update Entry' : 'Save Entry';
    }

    if (elements.resetBtn) {
      elements.resetBtn.textContent = editing ? 'Reset Changes' : 'Clear';
    }

    elements.entryOverlay.hidden = !canShow;
    elements.modal?.classList.toggle('has-entry-dialog', canShow);

    if (!canShow) {
      return;
    }

    syncEntryComposerPresentation();

    if (elements.entryLabelInput) {
      elements.entryLabelInput.setAttribute('aria-label', 'Label for ' + vaultLabel);
    }
  }

  function syncWorkspaceTabs() {
    if (!elements) {
      return;
    }

    if (elements.workspaceKicker) {
      elements.workspaceKicker.textContent = 'Encrypted Library';
    }

    if (elements.workspaceTitle) {
      elements.workspaceTitle.textContent = 'Saved Items';
    }

    if (elements.workspaceDescription) {
      elements.workspaceDescription.innerHTML =
        'Browse the active vault like a private folder tree. Create your own folders, keep encrypted items where they belong, and use search for type, workspace, or tag metadata.';
    }

    if (elements.folderTabPanel) {
      elements.folderTabPanel.hidden = false;
    }
  }

  function syncUnlockDialog() {
    if (!elements?.unlockOverlay) {
      return;
    }

    const selectedVault = activeVault();
    const vaultLabel = vaultDisplayLabel(selectedVault);
    const canShow = Boolean(
      state.unlockDialogOpen && state.status && state.status.available && state.status.locked
    );

    if (elements.unlockVaultName) {
      elements.unlockVaultName.textContent = vaultLabel;
    }

    if (elements.unlockDialogDescription) {
      elements.unlockDialogDescription.textContent =
        'Enter the password for ' + vaultLabel + ' to load it inside Ori.';
    }

    elements.unlockOverlay.hidden = !canShow;
    elements.modal?.classList.toggle('has-unlock-dialog', canShow);

    if (!canShow && elements.passwordInput) {
      elements.passwordInput.value = '';
      elements.passwordInput.type = 'password';
    }
  }

  function applyModalMode() {
    if (!elements) {
      return;
    }

    const isInitialHydrate = state.isHydrating && !state.hasHydrated;
    const hasVaults = state.hasHydrated && state.vaults.length > 0;
    const showEmptyCreateMode = state.hasHydrated && state.vaults.length === 0;
    const unlocked = Boolean(state.status && state.status.available && !state.status.locked);
    if (elements.title) {
      elements.title.textContent = showEmptyCreateMode
        ? 'Create Your First Vault'
        : activeVault()?.name || 'Vaults';
    }

    if (elements.subtitle) {
      if (isInitialHydrate) {
        elements.subtitle.textContent =
          'Vault data is fetched on demand. Ori is loading your vault list and encrypted status now.';
      } else if (showEmptyCreateMode) {
        elements.subtitle.textContent =
          'Start with a single encrypted vault. Once it is created, you can organize items into your own folders.';
      } else if (hasVaults && !unlocked) {
        elements.subtitle.textContent = state.status?.available
          ? 'Locked · Unlock to view saved items.'
          : 'Check storage or choose another vault.';
      } else {
        elements.subtitle.textContent =
          'Unlocked · Close leaves the vault unlocked. Use the lock icon to clear private views in every tab.';
      }
    }

    if (elements.loadingState) {
      elements.loadingState.hidden = !isInitialHydrate;
    }

    if (elements.openEntryBtn) {
      elements.openEntryBtn.hidden = isInitialHydrate || showEmptyCreateMode || !unlocked;
    }

    if (elements.newFolderBtn) {
      elements.newFolderBtn.hidden = isInitialHydrate || showEmptyCreateMode || !unlocked;
      elements.newFolderBtn.disabled =
        isInitialHydrate || !hasVaults || !activeVaultID() || !unlocked;
    }

    if (elements.openImportBtn) {
      elements.openImportBtn.hidden = isInitialHydrate;
      elements.openImportBtn.disabled = isInitialHydrate;
    }

    if (elements.openExportBtn) {
      elements.openExportBtn.hidden = isInitialHydrate || showEmptyCreateMode || !unlocked;
      elements.openExportBtn.disabled =
        isInitialHydrate || !hasVaults || !activeVaultID() || !unlocked;
    }

    if (elements.mainGrid) {
      elements.mainGrid.hidden = isInitialHydrate;
    }

    if (elements.settingsLink) {
      elements.settingsLink.hidden = false;
      elements.settingsLink.href = '/vaults#vault=' + encodeURIComponent(activeVaultID());
    }

    if (elements.footer) {
      elements.footer.classList.remove('is-empty');
    }

    syncCreateDialog();
    syncImportDialog();
    syncExportDialog();
    syncEntryDialog();
    syncWorkspaceTabs();
    syncUnlockDialog();
  }

  function syncVaultEditor() {
    if (!elements) {
      return;
    }

    const selectedVault = activeVault();
    const canEdit = Boolean(selectedVault);

    if (elements.editVaultNameInput) {
      elements.editVaultNameInput.value = selectedVault?.name || '';
      elements.editVaultNameInput.disabled = !canEdit;
    }

    if (elements.editVaultDescriptionInput) {
      elements.editVaultDescriptionInput.value = selectedVault?.description || '';
      elements.editVaultDescriptionInput.disabled = !canEdit;
    }

    if (elements.renameVaultBtn) {
      elements.renameVaultBtn.disabled = !canEdit;
    }

    if (elements.deleteVaultBtn) {
      elements.deleteVaultBtn.disabled = !canEdit;
      elements.deleteVaultBtn.title = '';
    }
  }

  function renderVaultRail() {
    if (!elements?.vaultRail) {
      return;
    }

    if (!state.vaults.length) {
      elements.vaultRail.innerHTML = '';
      return;
    }

    elements.vaultRail.innerHTML = state.vaults
      .map(function (item) {
        const isActive = item.id === activeVaultID();
        const activeClass = isActive ? ' is-active' : '';
        const canToggleAccess = isActive && Boolean(state.status?.available);
        const locked = canToggleAccess ? Boolean(state.status?.locked) : true;
        const actionButton = canToggleAccess
          ? '<button type="button" class="vault-modal-vault-pill-icon" data-action="toggle-vault-access" data-vault-id="' +
            escapeHTML(item.id) +
            '" aria-label="' +
            escapeHTML((locked ? 'Unlock ' : 'Lock ') + item.name) +
            '" title="' +
            escapeHTML(locked ? 'Unlock vault' : 'Lock vault') +
            '">' +
            vaultLockIcon(locked) +
            '</button>'
          : '';

        return (
          '<div class="vault-modal-vault-pill' +
          activeClass +
          '">' +
          '<button type="button" class="vault-modal-vault-pill-main" data-action="select-vault-chip" data-vault-id="' +
          escapeHTML(item.id) +
          '">' +
          '<span class="vault-modal-vault-pill-label">' +
          escapeHTML(item.name) +
          '</span>' +
          '<span class="vault-modal-vault-pill-count">' +
          String(vaultRecordCount(item)) +
          '</span>' +
          '</button>' +
          actionButton +
          '</div>'
        );
      })
      .join('');
  }

  function renderVaultSelector() {
    if (!elements?.vaultSelect || !elements?.vaultMeta) {
      return;
    }

    if (!state.vaults.length) {
      elements.vaultSelect.innerHTML = '<option value="">No vaults available</option>';
      elements.vaultMeta.textContent = 'Create a vault to begin storing encrypted records.';
      if (elements.selectedVaultState) {
        elements.selectedVaultState.textContent = 'No vault loaded yet.';
      }
      renderVaultRail();
      syncVaultEditor();
      return;
    }

    elements.vaultSelect.innerHTML = state.vaults
      .map(function (item) {
        const selected = item.id === activeVaultID() ? ' selected' : '';
        const label = vaultDisplayLabel(item) + ' · ' + String(vaultRecordCount(item));
        return (
          '<option value="' +
          escapeHTML(item.id) +
          '"' +
          selected +
          '>' +
          escapeHTML(label) +
          '</option>'
        );
      })
      .join('');

    const selectedVault = activeVault();
    if (!selectedVault) {
      elements.vaultMeta.textContent = 'Select a vault to continue.';
      if (elements.selectedVaultState) {
        elements.selectedVaultState.textContent = 'Select a vault to continue.';
      }
      renderVaultRail();
      syncVaultEditor();
      return;
    }

    const metaParts = [];
    if (selectedVault.description) {
      metaParts.push(selectedVault.description);
    }
    metaParts.push(selectedVault.password_protected ? 'Own password' : 'Legacy vault');
    metaParts.push(
      String(vaultRecordCount(selectedVault)) +
        ' stored ' +
        (vaultRecordCount(selectedVault) === 1 ? 'entry' : 'entries')
    );
    elements.vaultMeta.textContent = metaParts.join(' • ');
    renderVaultRail();
    syncVaultEditor();
  }

  function closeCreateDialog(options) {
    state.createDialogOpen = false;
    for (const input of [
      elements.newVaultNameInput,
      elements.newVaultDescriptionInput,
      elements.newVaultPasswordInput,
      elements.confirmVaultPasswordInput
    ]) {
      if (input) input.value = '';
    }
    syncCreateDialog();
    const restoreFocus = options?.restoreFocus !== false;
    if (restoreFocus && elements?.modal?.classList.contains('show')) {
      window.requestAnimationFrame(function () {
        elements?.openCreateVaultBtn?.focus();
      });
    }
  }

  function openCreateDialog() {
    state.entryDialogOpen = false;
    syncEntryDialog();
    state.importDialogOpen = false;
    syncImportDialog();
    state.exportDialogOpen = false;
    syncExportDialog();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    clearDialogAlerts();
    state.createDialogOpen = true;
    syncCreateDialog();
    window.requestAnimationFrame(function () {
      elements?.newVaultNameInput?.focus();
    });
  }

  function closeImportDialog(options) {
    state.importDialogOpen = false;
    syncImportDialog();
    const restoreFocus = options?.restoreFocus !== false;
    if (restoreFocus && elements?.modal?.classList.contains('show')) {
      window.requestAnimationFrame(function () {
        elements?.openImportBtn?.focus();
      });
    }
  }

  function openImportDialog() {
    state.entryDialogOpen = false;
    syncEntryDialog();
    state.createDialogOpen = false;
    syncCreateDialog();
    state.exportDialogOpen = false;
    syncExportDialog();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    clearDialogAlerts();
    state.importDialogOpen = true;
    syncImportDialog();
    window.requestAnimationFrame(function () {
      elements?.importChooseFileBtn?.focus();
    });
  }

  function closeEntryDialog(options) {
    if (elements.entryOverlay.inert && options?.restoreFocus !== false) return;
    // The form held the contents it was opened from; leave none in the page.
    resetEntryDialogState();
    resetCreateForm();
    state.entryDialogOpen = false;
    syncEntryDialog();
    const restoreFocus = options?.restoreFocus !== false;
    if (restoreFocus && elements?.modal?.classList.contains('show')) {
      window.requestAnimationFrame(function () {
        elements?.openEntryBtn?.focus();
      });
    }
  }

  function openEntryDialog() {
    if (activeVault()?.auto_unlock)
      return showAlert(
        'Choose a password-only Vault for personal entries. This Vault opens automatically for email.',
        'warning'
      );
    if (!activeVaultID()) {
      showAlert('Create or select a vault before saving an entry.', 'warning');
      return;
    }

    if (!state.status || !state.status.available || state.status.locked) {
      showAlert('Unlock the selected vault before creating a new entry.', 'warning');
      return;
    }

    resetEntryDialogState();
    resetCreateForm();
    state.createDialogOpen = false;
    syncCreateDialog();
    state.importDialogOpen = false;
    syncImportDialog();
    state.exportDialogOpen = false;
    syncExportDialog();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    clearDialogAlerts();
    state.entryDialogOpen = true;
    syncEntryDialog();
    window.requestAnimationFrame(function () {
      elements?.entryLabelInput?.focus();
    });
  }

  function openEditEntryDialog(recordID) {
    if (!recordID) {
      showAlert('Select an entry before editing it.', 'warning');
      return;
    }

    if (!activeVaultID()) {
      showAlert('Create or select a vault before editing an entry.', 'warning');
      return;
    }

    if (!state.status || !state.status.available || state.status.locked) {
      showAlert('Unlock the selected vault before editing an entry.', 'warning');
      return;
    }

    // Saving sends the whole contents back, so edit only what was just read.
    const record = contents.record(recordID);
    if (!record) {
      showAlert('Reveal this entry before editing it.', 'warning');
      return;
    }

    if (
      record.vault_id !== activeVaultID() ||
      record.id !== recordID ||
      !Array.from(elements.entryTypeInput.options).some(option => option.value === record.type)
    ) {
      showAlert('This item cannot be edited here. Its contents have not changed.', 'warning');
      return;
    }
    state.entryDialogMode = 'edit';
    state.entryDialogRecord = record;
    populateEntryForm(record);
    state.createDialogOpen = false;
    syncCreateDialog();
    state.importDialogOpen = false;
    syncImportDialog();
    state.exportDialogOpen = false;
    syncExportDialog();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    clearDialogAlerts();
    state.entryDialogOpen = true;
    syncEntryDialog();
    window.requestAnimationFrame(function () {
      elements?.entryLabelInput?.focus();
      elements?.entryLabelInput?.select();
    });
  }

  // A password that waits is taken back when its dialog closes.
  let unlocking = null;

  function closeUnlockDialog(options) {
    unlocking?.abort();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    const restoreFocus = options?.restoreFocus !== false;
    if (restoreFocus && elements?.modal?.classList.contains('show') && state.status?.locked) {
      window.requestAnimationFrame(function () {
        const actionButton = currentVaultActionButton();
        if (actionButton) {
          actionButton.focus();
          return;
        }
        currentVaultTabButton()?.focus();
      });
    }
  }

  function closeExportDialog(options) {
    state.exportDialogOpen = false;
    syncExportDialog();
    if (elements) resetExportForm();
    const restoreFocus = options?.restoreFocus !== false;
    if (restoreFocus && elements?.modal?.classList.contains('show')) {
      window.requestAnimationFrame(function () {
        elements?.openExportBtn?.focus();
      });
    }
  }

  function openExportDialog() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before exporting.', 'warning');
      return;
    }

    if (window.OriVaultRecovery.opensItself(activeVault(), state.status)) {
      showAlert(window.OriVaultRecovery.notExported, 'info');
      return;
    }

    if (!state.status || !state.status.available || state.status.locked) {
      showAlert('Unlock the selected vault before exporting it.', 'warning');
      return;
    }

    state.entryDialogOpen = false;
    syncEntryDialog();
    state.createDialogOpen = false;
    syncCreateDialog();
    state.importDialogOpen = false;
    syncImportDialog();
    state.unlockDialogOpen = false;
    syncUnlockDialog();
    clearDialogAlerts();
    state.exportDialogOpen = true;
    syncExportDialog();
    window.requestAnimationFrame(function () {
      elements?.exportVaultPasswordInput?.focus();
    });
  }

  function openUnlockDialog() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before unlocking storage access.', 'warning');
      return;
    }

    if (!state.status || !state.status.available) {
      showAlert('Select a vault before unlocking storage access.', 'warning');
      return;
    }

    if (!state.status.locked) {
      return;
    }

    state.entryDialogOpen = false;
    syncEntryDialog();
    state.createDialogOpen = false;
    syncCreateDialog();
    state.importDialogOpen = false;
    syncImportDialog();
    state.exportDialogOpen = false;
    syncExportDialog();
    clearDialogAlerts();
    state.unlockDialogOpen = true;
    syncUnlockDialog();
    window.requestAnimationFrame(function () {
      elements?.passwordInput?.focus();
    });
  }

  async function loadVaults(/* preserveSelection */) {
    const data = await apiRequest('/api/vault/vaults');
    if (!Array.isArray(data.vaults)) throw new Error('Vault list unavailable.');
    state.vaults = data.vaults;
    revealLauncherIfVaultsHoldRecords(state.vaults);

    const check = view.guard();
    const id = await window.OriPrivateHome.viewed(state.vaults, state.selectedVaultID);
    check();
    state.selectedVaultID = id;
    applyModalMode();
    renderVaultSelector();
  }

  async function switchVault(nextVaultID, options) {
    nextVaultID = String(nextVaultID || '').trim();
    const promptUnlock = Boolean(options?.promptUnlock);

    if (!nextVaultID || nextVaultID === activeVaultID()) {
      renderVaultSelector();
      if (promptUnlock && state.status?.locked) {
        openUnlockDialog();
      }
      return;
    }

    clearView();
    state.selectedVaultID = nextVaultID;
    state.folderComposerOpen = false;
    clearSelection();
    state.selectedFolderPath = ROOT_FOLDER_PATH;
    await refreshVault(false);

    if (promptUnlock && state.status?.locked) {
      openUnlockDialog();
      return;
    }

    closeUnlockDialog();
  }

  async function createVault() {
    const name = String(elements?.newVaultNameInput?.value || '').trim();
    const description = String(elements?.newVaultDescriptionInput?.value || '').trim();
    const password = String(elements?.newVaultPasswordInput?.value || '');
    const confirmPassword = String(elements?.confirmVaultPasswordInput?.value || '');

    if (!name) {
      showAlert('New vault name is required before creating a vault.', 'warning');
      return;
    }
    if (!password.trim()) {
      showAlert('A vault password is required before creating a vault.', 'warning');
      return;
    }
    if (password !== confirmPassword) {
      showAlert('Vault password confirmation does not match.', 'warning');
      return;
    }

    try {
      setButtonLoading(elements.createVaultBtn, true, 'Creating vault');
      const response = await apiRequest('/api/vault/vaults', {
        method: 'POST',
        body: {
          name: name,
          description: description,
          vault_password: password
        }
      });

      if (elements.newVaultNameInput) {
        elements.newVaultNameInput.value = '';
      }
      if (elements.newVaultDescriptionInput) {
        elements.newVaultDescriptionInput.value = '';
      }
      if (elements.newVaultPasswordInput) {
        elements.newVaultPasswordInput.value = '';
      }
      if (elements.confirmVaultPasswordInput) {
        elements.confirmVaultPasswordInput.value = '';
      }

      await loadVaults(false);
      if (response?.vault?.id) {
        clearView();
        state.selectedVaultID = response.vault.id;
        renderVaultSelector();
      }
      state.folderComposerOpen = false;
      closeCreateDialog({ restoreFocus: false });
      clearSelection();
      state.selectedFolderPath = ROOT_FOLDER_PATH;
      notify('Vault created.', 'success');
      await refreshVault(false);
    } catch (error) {
      console.error('Failed to create vault:', error);
      showAlert(error.message || 'Failed to create vault.', 'error');
    } finally {
      setButtonLoading(elements.createVaultBtn, false);
    }
  }

  async function updateVault() {
    const selectedVault = activeVault();
    if (!selectedVault) {
      showAlert('Select a vault before updating its details.', 'warning');
      return;
    }

    const name = String(elements?.editVaultNameInput?.value || '').trim();
    const description = String(elements?.editVaultDescriptionInput?.value || '').trim();

    if (!name) {
      showAlert('Vault name is required before saving changes.', 'warning');
      return;
    }

    try {
      setButtonLoading(elements.renameVaultBtn, true, 'Saving vault');
      await apiRequest('/api/vault/vaults/' + encodeURIComponent(selectedVault.id), {
        method: 'PATCH',
        body: {
          name: name,
          description: description
        }
      });
      notify('Vault details updated.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to update vault:', error);
      showAlert(error.message || 'Failed to update vault.', 'error');
    } finally {
      setButtonLoading(elements.renameVaultBtn, false);
    }
  }

  async function deleteVault() {
    const selectedVault = activeVault();
    if (!selectedVault) {
      showAlert('Select a vault before deleting it.', 'warning');
      return;
    }
    const confirmed = window.confirm(
      `Remove "${selectedVault.name}" from Ori and keep its storage on disk?` +
        (selectedVault.auto_unlock
          ? ' Removing the automatic Email Vault deletes its generated Keychain password. Ori cannot reopen the retained package without it. This vault cannot be exported first, so connect its accounts again afterwards.'
          : '')
    );
    if (!confirmed) {
      return;
    }

    let removed = false;
    try {
      setButtonLoading(elements.deleteVaultBtn, true, 'Deleting vault');
      await apiRequest('/api/vault/vaults/' + encodeURIComponent(selectedVault.id), {
        method: 'DELETE'
      });
      clearView();
      state.selectedVaultID = DEFAULT_VAULT_ID;
      removed = true;
      window.OriVaultRecovery.locked(selectedVault.id);
      state.folderComposerOpen = false;
      clearSelection();
      state.selectedFolderPath = ROOT_FOLDER_PATH;
      notify('Vault deleted.', 'success');
      await refreshVault(false);
    } catch (error) {
      console.error('Failed to delete vault:', error);
      showAlert(error.message || 'Failed to delete vault.', 'error');
    } finally {
      if (!removed) window.OriVaultRecovery.locked(selectedVault.id);
      setButtonLoading(elements.deleteVaultBtn, false);
    }
  }

  function setInteractiveState(locked) {
    const createDisabled = !state.status || !state.status.available || Boolean(locked);
    const createFields = [
      elements.entryTypeInput,
      elements.entryWorkspaceInput,
      elements.entryLabelInput,
      elements.entryContentInput,
      elements.entryAttachBtn,
      elements.entryAttachmentsInput,
      elements.entryJsonModeInput,
      elements.entryTagsInput,
      elements.entryRetentionInput,
      elements.entryPayloadInput,
      elements.entryFolderPathInput,
      elements.entryUseSelectedFolderBtn,
      elements.newFolderBtn
    ];

    createFields.forEach(function (field) {
      if (field) {
        field.disabled = createDisabled;
      }
    });

    if (elements.saveBtn) {
      elements.saveBtn.disabled = createDisabled;
    }

    if (elements.resetBtn) {
      elements.resetBtn.disabled = false;
    }

    if (elements.openEntryBtn) {
      elements.openEntryBtn.disabled = createDisabled;
    }

    if (elements.unlockBtn) {
      elements.unlockBtn.disabled = !state.status || !state.status.available || !locked;
    }
  }

  function renderStatus(status) {
    state.status = status || null;
    if (!elements || !state.status) {
      return;
    }

    if (!state.status.available) {
      state.folderComposerOpen = false;
      if (elements.passwordHelp) {
        elements.passwordHelp.textContent =
          'Per-vault passwords are required for new vaults. Legacy vaults may still unlock through secure system storage or the older fallback passphrase flow.';
      }
      if (elements.selectedVaultState) {
        elements.selectedVaultState.textContent = 'Create a vault to begin.';
      }
      if (elements.vaultHint) {
        elements.vaultHint.textContent =
          'Use the vault chip lock icon to unlock or lock the selected vault.';
      }
      closeEntryDialog({ restoreFocus: false });
      renderVaultRail();
      closeUnlockDialog({ restoreFocus: false });
      applyModalMode();
      updateLauncherCount(state.status);
      setInteractiveState(true);
      return;
    }

    const locked = Boolean(state.status.locked);
    const _requiresPassphrase = Boolean(state.status.requires_passphrase);
    const passwordProtected = Boolean(state.status.password_protected);
    const _backend = String(state.status.secret_store?.backend || '');
    const selectedVault = activeVault();
    const vaultName = selectedVault?.name || state.status.vault_name || 'Vault';

    if (elements.passwordHelp) {
      elements.passwordHelp.textContent = passwordProtected
        ? 'Enter the password for the selected vault to unlock it.'
        : 'This legacy vault may still unlock through secure system storage or the older fallback passphrase flow.';
    }
    if (elements.selectedVaultState) {
      elements.selectedVaultState.textContent = locked
        ? vaultName + ' is locked. Unlock it to reveal saved items.'
        : vaultName + ' is loaded and ready for item browsing.';
    }
    if (elements.vaultHint) {
      elements.vaultHint.textContent = locked
        ? 'Use the lock icon on the selected vault chip to unlock it.'
        : 'Use the open-lock icon on the selected vault chip to lock it again.';
    }
    renderVaultRail();

    applyModalMode();
    updateLauncherCount(state.status);
    setInteractiveState(locked);

    if (!locked) {
      closeUnlockDialog({ restoreFocus: false });
    } else {
      state.folderComposerOpen = false;
      closeEntryDialog({ restoreFocus: false });
      syncUnlockDialog();
    }
  }

  function resetCreateForm() {
    if (!elements) {
      return;
    }

    if (isEditingEntryDialog() && state.entryDialogRecord) {
      populateEntryForm(state.entryDialogRecord);
      return;
    }

    elements.entryTypeInput.value = 'personal_note';
    elements.entryWorkspaceInput.value = '';
    elements.entryLabelInput.value = '';
    if (elements.entryFolderPathInput) {
      elements.entryFolderPathInput.value = selectedFolderRelativePath();
    }
    elements.entryContentInput.value = '';
    state.entryAttachments = [];
    state.entryAttachmentSnapshot = [];
    elements.entryJsonModeInput.checked = false;
    elements.entryTagsInput.value = '';
    elements.entryRetentionInput.value = '';
    elements.entryPayloadInput.value = defaultPayloadValue(elements.entryTypeInput.value);
    if (elements.entryAttachmentsInput) {
      elements.entryAttachmentsInput.value = '';
    }
    if (elements.entryAdvancedDetails) {
      elements.entryAdvancedDetails.open = false;
    }
    renderEntryAttachments();
    syncEntryComposerPresentation();
  }

  function clearSelection() {
    hideContents();
    state.selectedRecord = null;
  }

  // Also drops what a dragged entry or file still carries.
  function hideContents() {
    contents?.clear();
    clearRecordDrag();
    clearAttachmentDrag();
  }

  function focusReveal() {
    const preview = elements?.preview;
    const active = document.activeElement;
    if (!preview || (active && active !== document.body && !elements.modal.contains(active))) {
      return;
    }
    if (active && active.matches('input, textarea, select') && !preview.contains(active)) return;
    (
      preview.querySelector('[data-vault-contents-ask] input') ||
      preview.querySelector('[data-action="toggle-payload"]')
    )?.focus();
  }

  function togglePayloadReveal() {
    const id = state.selectedRecord?.id;
    if (!id) {
      return;
    }

    if (!contents.open(id)) {
      void contents.show(id);
      return;
    }
    hideContents();
    renderExplorerPreview();
    focusReveal();
  }

  function createFolderNode(path, name, parentPath, recordIDs, options) {
    return {
      path: path,
      folderPath: String(options?.folderPath || ''),
      name: name,
      parentPath: parentPath || '',
      recordIDs: Array.isArray(recordIDs) ? recordIDs.slice() : [],
      directRecordIDs: Array.isArray(options?.directRecordIDs)
        ? options.directRecordIDs.slice()
        : [],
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

  function buildFolderTree(records) {
    const index = new Map();
    const selectedVault = activeVault();
    const folderPaths = new Set();
    const recordsByID = new Map(
      records.map(function (record) {
        return [record.id, record];
      })
    );

    addFolderNode(
      index,
      createFolderNode(ROOT_FOLDER_PATH, vaultDisplayLabel(selectedVault) || 'Vault Root', '', [], {
        folderPath: '',
        description: 'Everything in the active vault, including nested folders.',
        meta: 'Vault root'
      })
    );

    state.folders.forEach(function (folder) {
      folderPathAncestors(folder.path).forEach(function (path) {
        folderPaths.add(path);
      });
    });
    records.forEach(function (record) {
      folderPathAncestors(record.folder_path || '').forEach(function (path) {
        folderPaths.add(path);
      });
    });

    Array.from(folderPaths)
      .sort(function (left, right) {
        const leftDepth = folderPathSegments(left).length;
        const rightDepth = folderPathSegments(right).length;
        if (leftDepth !== rightDepth) {
          return leftDepth - rightDepth;
        }
        return left.localeCompare(right, undefined, { sensitivity: 'base' });
      })
      .forEach(function (folderPath) {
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
              folderPath: folderPath,
              description: folderPath,
              meta: 'Encrypted folder'
            }
          )
        );
      });

    records.forEach(function (record) {
      [ROOT_FOLDER_PATH]
        .concat(folderPathAncestors(record.folder_path || '').map(folderNodePath))
        .forEach(function (nodePath) {
          const node = index.get(nodePath);
          if (node) {
            node.recordIDs.push(record.id);
          }
        });

      const directNode = index.get(folderNodePath(record.folder_path || ''));
      if (directNode) {
        directNode.directRecordIDs.push(record.id);
      }
    });

    index.forEach(function (node) {
      node.children.sort(function (left, right) {
        const leftNode = index.get(left);
        const rightNode = index.get(right);
        return String(leftNode?.name || '').localeCompare(
          String(rightNode?.name || ''),
          undefined,
          { sensitivity: 'base' }
        );
      });
      node.directRecordIDs.sort(function (leftID, rightID) {
        const leftRecord = recordsByID.get(leftID);
        const rightRecord = recordsByID.get(rightID);
        return String(leftRecord?.label || leftRecord?.id || '').localeCompare(
          String(rightRecord?.label || rightRecord?.id || ''),
          undefined,
          { sensitivity: 'base' }
        );
      });
    });

    return index;
  }

  function rebuildFolderTree() {
    state.folderIndex = buildFolderTree(state.records);
    state.expandedFolderPaths.add(ROOT_FOLDER_PATH);

    if (!state.folderIndex.has(state.selectedFolderPath)) {
      state.selectedFolderPath = ROOT_FOLDER_PATH;
    }
  }

  function selectedFolder() {
    return (
      state.folderIndex.get(state.selectedFolderPath) ||
      state.folderIndex.get(ROOT_FOLDER_PATH) ||
      null
    );
  }

  function recordByID(recordID) {
    return state.recordIndex.get(recordID) || null;
  }

  function recordsForFolder(folder) {
    if (!folder || !Array.isArray(folder.recordIDs)) {
      return [];
    }

    return folder.recordIDs.map(recordByID).filter(Boolean);
  }

  function directRecordsForFolder(folder) {
    if (!folder || !Array.isArray(folder.directRecordIDs)) {
      return [];
    }

    return folder.directRecordIDs.map(recordByID).filter(Boolean);
  }

  function filteredRecords(records) {
    const query = String(elements?.searchInput?.value || '')
      .trim()
      .toLowerCase();
    if (!query) {
      return records.slice();
    }

    return records.filter(function (record) {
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
    let current = state.folderIndex.get(folderPath);

    while (current) {
      chain.unshift(current);
      current = current.parentPath ? state.folderIndex.get(current.parentPath) : null;
    }

    return chain;
  }

  function folderPathLabel(folder) {
    return folderAncestorChain(folder?.path || ROOT_FOLDER_PATH)
      .map(function (node) {
        return node.name;
      })
      .join(' / ');
  }

  function isRootFolderPath(nodePath) {
    return String(nodePath || '') === ROOT_FOLDER_PATH;
  }

  function openFolderComposer() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before creating a folder.', 'warning');
      return;
    }

    if (!state.status || !state.status.available || state.status.locked) {
      showAlert('Unlock the selected vault before creating a folder.', 'warning');
      return;
    }

    state.folderComposerOpen = true;
    renderFolderTree();
    window.requestAnimationFrame(function () {
      elements?.folderTree?.querySelector('[data-folder-create-input]')?.focus();
    });
  }

  function closeFolderComposer() {
    state.folderComposerOpen = false;
    renderFolderTree();
  }

  async function createFolderFromComposer() {
    const input = elements?.folderTree?.querySelector('[data-folder-create-input]');
    const relativePath = String(input?.value || '').trim();
    const basePath = selectedFolderRelativePath();

    let nextPath = '';
    try {
      nextPath = joinFolderPath(basePath, relativePath);
    } catch (error) {
      showAlert(error.message || 'Folder path is invalid.', 'warning');
      return;
    }

    if (!nextPath) {
      showAlert('Folder name is required.', 'warning');
      return;
    }

    try {
      await apiRequest(vaultURL('/api/vault/folders'), {
        method: 'POST',
        body: {
          vault_id: activeVaultID(),
          path: nextPath
        }
      });
      state.folderComposerOpen = false;
      state.selectedFolderPath = folderNodePath(nextPath);
      notify('Folder created.', 'success');
      await refreshVault(false);
    } catch (error) {
      console.error('Failed to create folder:', error);
      showAlert(error.message || 'Failed to create folder.', 'error');
    }
  }

  async function deleteFolder(folderPath, triggerButton) {
    if (!state.recordsReady) return;
    const normalizedFolderPath = normalizeFolderPathInput(
      folderPathFromNodePath(folderPath) || folderPath
    );
    if (!normalizedFolderPath) {
      showAlert('Select a folder before deleting it.', 'warning');
      return;
    }

    const folder = state.folderIndex.get(folderNodePath(normalizedFolderPath));
    const folderLabel = folder?.name || normalizedFolderPath;
    const itemCount = Array.isArray(folder?.recordIDs) ? folder.recordIDs.length : 0;
    const nestedFolderCount = (function () {
      if (!folder || !Array.isArray(folder.children) || folder.children.length < 1) {
        return 0;
      }

      let count = 0;
      const queue = folder.children.slice();
      while (queue.length) {
        const childPath = queue.pop();
        const childNode = state.folderIndex.get(childPath);
        if (!childNode) {
          continue;
        }
        count += 1;
        if (Array.isArray(childNode.children) && childNode.children.length > 0) {
          queue.push.apply(queue, childNode.children);
        }
      }

      return count;
    })();
    const recursive = itemCount > 0 || nestedFolderCount > 0;
    const affectedParts = [];
    if (itemCount > 0) {
      affectedParts.push(String(itemCount) + ' ' + (itemCount === 1 ? 'item' : 'items'));
    }
    if (nestedFolderCount > 0) {
      affectedParts.push(
        String(nestedFolderCount) + ' nested ' + (nestedFolderCount === 1 ? 'folder' : 'folders')
      );
    }
    const confirmed = window.confirm(
      recursive
        ? 'Delete folder "' +
            folderLabel +
            '" and everything inside it? This will remove ' +
            affectedParts.join(' and ') +
            '. This cannot be undone.'
        : 'Delete empty folder "' + folderLabel + '"?'
    );
    if (!confirmed) {
      return;
    }

    try {
      setButtonLoading(triggerButton, true, 'Deleting');
      await apiRequest(vaultURL('/api/vault/folders'), {
        method: 'DELETE',
        body: {
          vault_id: activeVaultID(),
          path: normalizedFolderPath,
          recursive: recursive
        }
      });

      if (state.selectedFolderPath === folderNodePath(normalizedFolderPath)) {
        const parentPath = folderPathSegments(normalizedFolderPath);
        parentPath.pop();
        state.selectedFolderPath = folderNodePath(parentPath.join('/'));
      }

      notify('Folder deleted.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to delete folder:', error);
      showAlert(error.message || 'Failed to delete folder.', 'error');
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
        ? '<img class="vault-modal-attachment-thumb" src="' +
          escapeHTML(attachmentDataURL(normalized)) +
          '" alt="' +
          escapeHTML(normalized.name) +
          '">'
        : '<div class="vault-modal-attachment-thumb is-generic">' +
          attachmentIcon(normalized.kind) +
          '</div>';

    return (
      '<div class="vault-modal-attachment-card" draggable="true" data-drag-attachment="true" data-attachment-id="' +
      escapeHTML(normalized.id) +
      '" title="Drag into a workspace Files panel to attach as a reference file">' +
      thumbnail +
      '<div class="vault-modal-attachment-card-body">' +
      '<div class="vault-modal-attachment-name">' +
      escapeHTML(normalized.name) +
      '</div>' +
      '<div class="vault-modal-attachment-meta">' +
      escapeHTML(
        [normalized.kind === 'image' ? 'Image' : 'File', formatBytes(normalized.size_bytes)].join(
          ' • '
        )
      ) +
      '</div>' +
      '<button type="button" class="modern-btn modern-btn-secondary vault-modal-attachment-download" data-action="download-attachment" data-attachment-id="' +
      escapeHTML(normalized.id) +
      '">Download</button>' +
      '</div>' +
      '</div>'
    );
  }

  function folderRowMeta(node) {
    const count = Array.isArray(node.recordIDs) ? node.recordIDs.length : 0;
    const childCount = Array.isArray(node.children) ? node.children.length : 0;
    const itemLabel = String(count) + ' ' + (count === 1 ? 'item' : 'items');
    if (childCount < 1) {
      return itemLabel;
    }
    return itemLabel + ' • ' + String(childCount) + ' ' + (childCount === 1 ? 'folder' : 'folders');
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
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('text/plain', recordID);
      try {
        event.dataTransfer.setData('application/x-ori-vault-record', recordID);
      } catch (_) {
        /* non-standard MIME type may be rejected in some browsers */
      }
    }

    const record = recordByID(recordID);
    if (record) {
      const revealed = contents.record(record.id);
      const payloadRevealed = Boolean(revealed);
      const attachments = revealed
        ? entryAttachmentsFromPayload(revealed.payload).filter(function (item) {
            return item && String(item.content_base64 || '').trim();
          })
        : [];
      const decodedPayload = revealed ? payloadWithoutAttachments(revealed.payload) : null;
      window.__oriVaultDragRecord = {
        recordId: String(record.id || ''),
        recordLabel: String(record.label || ''),
        recordType: String(record.type || ''),
        vaultId: String(record.vault_id || activeVaultID() || ''),
        vaultName: String(vaultDisplayLabel(activeVault()) || 'Vault'),
        payloadRevealed: payloadRevealed,
        payload: decodedPayload,
        attachments: attachments.map(function (item) {
          return {
            id: String(item.id || ''),
            attachmentId: String(item.id || ''),
            name: String(item.name || 'attachment'),
            mimeType: String(item.mime_type || 'application/octet-stream'),
            kind: String(item.kind || ''),
            size: Number(item.size_bytes || 0),
            contentBase64: String(item.content_base64 || '')
          };
        })
      };
      document.body.dataset.vaultRecordDragging = 'true';
    }
  }

  function clearRecordDrag() {
    if (draggedRecordElement) {
      draggedRecordElement.classList.remove('is-dragging');
    }

    draggedRecordID = '';
    draggedRecordElement = null;
    window.__oriVaultDragRecord = null;
    delete document.body.dataset.vaultRecordDragging;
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
      await apiRequest(vaultURL('/api/vault/records/' + encodeURIComponent(recordID)), {
        method: 'PATCH',
        body: {
          folder_path: nextFolderPath
        }
      });

      [ROOT_FOLDER_PATH]
        .concat(folderPathAncestors(nextFolderPath).map(folderNodePath))
        .forEach(function (path) {
          state.expandedFolderPaths.add(path);
        });
      state.selectedFolderPath = folderNodePath(nextFolderPath);
      hideContents();
      state.selectedRecord = record;
      notify('Item moved.', 'success');
      await refreshVault();
    } catch (error) {
      console.error('Failed to move vault item:', error);
      showAlert(error.message || 'Failed to move item.', 'error');
    }
  }

  function renderFolderTreeRecord(recordID, folderPath, depth) {
    const record = recordByID(recordID);
    if (!record) {
      return '';
    }

    const isSelected = state.selectedRecord?.id === record.id;
    const metaParts = [recordTypeLabel(record.type)];
    if (record.workspace_id) {
      metaParts.push(record.workspace_id);
    }

    return (
      '<div class="vault-modal-tree-record' +
      (isSelected ? ' is-selected' : '') +
      '">' +
      '<div class="vault-modal-folder-row vault-modal-tree-record-row" style="--vault-tree-depth:' +
      String(depth) +
      ';">' +
      '<span class="vault-modal-folder-spacer"></span>' +
      '<button type="button" class="vault-modal-tree-record-main" draggable="true" data-action="select-tree-record" data-drag-record="true" data-folder-path="' +
      escapeHTML(folderPath) +
      '" data-record-id="' +
      escapeHTML(record.id) +
      '">' +
      '<span class="vault-modal-tree-record-icon">' +
      fileTypeIcon(record.type) +
      '</span>' +
      '<span class="vault-modal-tree-record-label">' +
      escapeHTML(record.label || 'Untitled entry') +
      '</span>' +
      '<span class="vault-modal-tree-record-meta">' +
      escapeHTML(metaParts.join(' • ')) +
      '</span>' +
      '</button>' +
      '<button type="button" class="vault-modal-tree-row-action" data-action="delete-tree-record" data-record-id="' +
      escapeHTML(record.id) +
      '">Delete</button>' +
      '</div>' +
      '</div>'
    );
  }

  function renderFolderTreeNode(nodePath, depth, forceExpanded) {
    const node = state.folderIndex.get(nodePath);
    if (!node) {
      return '';
    }

    const hasFolderChildren = Array.isArray(node.children) && node.children.length > 0;
    const hasRecordChildren =
      Array.isArray(node.directRecordIDs) && node.directRecordIDs.length > 0;
    const hasChildren = hasFolderChildren || hasRecordChildren;
    const canToggle = hasChildren;
    const isExpanded = hasChildren && (forceExpanded || state.expandedFolderPaths.has(node.path));
    const isSelected = state.selectedFolderPath === node.path;

    const toggle = canToggle
      ? '<button type="button" class="vault-modal-folder-toggle' +
        (isExpanded ? ' is-expanded' : '') +
        '" data-action="toggle-folder" data-folder-path="' +
        escapeHTML(node.path) +
        '" aria-label="' +
        (isExpanded ? 'Collapse folder' : 'Expand folder') +
        '">' +
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.59,16.59L13.17,12L8.59,7.41L10,6L16,12L10,18L8.59,16.59Z"/></svg>' +
        '</button>'
      : '<span class="vault-modal-folder-spacer"></span>';

    const childFoldersHTML =
      hasChildren && isExpanded
        ? node.children
            .map(function (childPath) {
              return renderFolderTreeNode(childPath, depth + 1, false);
            })
            .join('')
        : '';
    const recordChildrenHTML = isExpanded
      ? directRecordsForFolder(node)
          .map(function (record) {
            return renderFolderTreeRecord(record.id, node.path, depth + 1);
          })
          .join('')
      : '';
    const childrenHTML =
      childFoldersHTML || recordChildrenHTML
        ? '<div class="vault-modal-folder-children">' +
          childFoldersHTML +
          recordChildrenHTML +
          '</div>'
        : '';

    return (
      '<div class="vault-modal-folder-node' +
      (isSelected ? ' is-selected' : '') +
      '">' +
      '<div class="vault-modal-folder-row" style="--vault-tree-depth:' +
      String(depth) +
      ';">' +
      toggle +
      '<button type="button" class="vault-modal-folder-main" data-action="select-folder" data-folder-path="' +
      escapeHTML(node.path) +
      '">' +
      '<span class="vault-modal-folder-icon">' +
      folderIcon() +
      '</span>' +
      '<span class="vault-modal-folder-label">' +
      escapeHTML(node.name) +
      '</span>' +
      '<span class="vault-modal-folder-meta">' +
      escapeHTML(folderRowMeta(node)) +
      '</span>' +
      '</button>' +
      (node.path === ROOT_FOLDER_PATH
        ? ''
        : '<button type="button" class="vault-modal-tree-row-action" data-action="delete-folder" data-folder-path="' +
          escapeHTML(node.folderPath) +
          '">Delete</button>') +
      '</div>' +
      childrenHTML +
      '</div>'
    );
  }

  function renderFolderTree() {
    if (!elements?.folderTree) {
      return;
    }

    if (!state.status) {
      elements.folderTree.innerHTML =
        '<div class="vault-modal-empty">Checking vault availability.</div>';
      return;
    }

    if (!state.status.available) {
      elements.folderTree.innerHTML =
        '<div class="vault-modal-empty">No vault exists yet. Create your first encrypted vault to start saving private items.</div>';
      return;
    }

    if (state.status.locked) {
      elements.folderTree.innerHTML =
        '<div class="vault-modal-empty">Unlock the vault to browse saved items.</div>';
      return;
    }

    if (!state.recordsReady) {
      elements.folderTree.textContent = 'Checking folders…';
      return;
    }
    const root = state.folderIndex.get(ROOT_FOLDER_PATH);
    if (!root) {
      elements.folderTree.innerHTML =
        '<div class="vault-modal-empty">No ordinary entries in this Vault.</div>';
      return;
    }

    const destinationLabel = isRootFolderPath(state.selectedFolderPath)
      ? 'vault root'
      : selectedFolder()?.name || 'selected folder';

    elements.folderTree.innerHTML =
      '<div class="vault-modal-folder-tree-scroll">' +
      (state.folderComposerOpen
        ? '<div class="vault-modal-folder-create-card">' +
          '<div class="vault-modal-folder-create-copy">Create a folder inside ' +
          escapeHTML(destinationLabel) +
          '.</div>' +
          '<div class="vault-modal-folder-create-row">' +
          '<input type="text" class="form-control vault-modal-input" data-folder-create-input placeholder="Folder name or nested path">' +
          '<button type="button" class="modern-btn modern-btn-primary modern-btn-sm" data-action="save-folder-composer">Save</button>' +
          '<button type="button" class="modern-btn modern-btn-secondary modern-btn-sm" data-action="cancel-folder-composer">Cancel</button>' +
          '</div>' +
          '</div>'
        : '') +
      renderFolderTreeNode(ROOT_FOLDER_PATH, 0, true) +
      '</div>';
  }

  function renderFolderVaultTabs() {
    if (!elements?.folderVaultTabs) {
      return;
    }

    if (!state.status || state.vaults.length === 0) {
      elements.folderVaultTabs.hidden = true;
      elements.folderVaultTabs.innerHTML = '';
      return;
    }

    elements.folderVaultTabs.hidden = false;
    elements.folderVaultTabs.innerHTML = state.vaults
      .map(function (vaultItem) {
        const isActive = vaultItem.id === activeVaultID();
        const canToggleAccess = isActive && Boolean(state.status?.available);
        const locked = canToggleAccess ? Boolean(state.status?.locked) : true;
        const actionButton = canToggleAccess
          ? '<button type="button" class="vault-modal-folder-vault-tab-icon' +
            (locked ? ' is-locked' : ' is-unlocked') +
            '" data-action="toggle-vault-access" data-vault-id="' +
            escapeHTML(vaultItem.id) +
            '" aria-label="' +
            escapeHTML((locked ? 'Unlock ' : 'Lock ') + vaultDisplayLabel(vaultItem)) +
            '" title="' +
            escapeHTML(locked ? 'Unlock vault' : 'Lock vault') +
            '">' +
            vaultLockIcon(locked) +
            '</button>'
          : '';

        return (
          '<div class="vault-modal-folder-vault-tab-wrap' +
          (isActive ? ' is-active' : '') +
          '">' +
          '<button type="button" class="vault-modal-folder-vault-tab' +
          (isActive ? ' is-active' : '') +
          '" role="tab" aria-selected="' +
          (isActive ? 'true' : 'false') +
          '" data-action="select-folder-vault-tab" data-vault-id="' +
          escapeHTML(vaultItem.id) +
          '">' +
          '<span class="vault-modal-folder-vault-tab-label">' +
          escapeHTML(vaultDisplayLabel(vaultItem)) +
          '</span>' +
          '</button>' +
          actionButton +
          '</div>'
        );
      })
      .join('');
  }

  function renderFolderBreadcrumb() {
    if (!elements?.breadcrumb) {
      return;
    }

    if (!state.status || state.status.locked) {
      elements.breadcrumb.hidden = true;
      elements.breadcrumb.innerHTML = '';
      return;
    }

    const chain = folderAncestorChain(state.selectedFolderPath).slice(1);
    if (!chain.length) {
      elements.breadcrumb.hidden = true;
      elements.breadcrumb.innerHTML = '';
      return;
    }

    elements.breadcrumb.hidden = false;
    elements.breadcrumb.innerHTML = chain
      .map(function (node, index) {
        const separator =
          index === 0 ? '' : '<span class="vault-modal-folder-crumb-separator">/</span>';
        const active = index === chain.length - 1;

        if (active) {
          return (
            separator +
            '<span class="vault-modal-folder-crumb is-active">' +
            escapeHTML(node.name) +
            '</span>'
          );
        }

        return (
          separator +
          '<button type="button" class="vault-modal-folder-crumb" data-action="select-folder" data-folder-path="' +
          escapeHTML(node.path) +
          '">' +
          escapeHTML(node.name) +
          '</button>'
        );
      })
      .join('');
  }

  function renderSelectedRecordDetail() {
    if (!state.selectedRecord) {
      return (
        '<div class="vault-modal-preview-detail-empty">' +
        'Select an item to inspect its metadata and reveal its protected payload.' +
        '</div>'
      );
    }

    const record = state.selectedRecord;
    const revealed = contents.record(record.id);
    const opensItself = window.OriVaultRecovery.opensItself(activeVault(), state.status);
    const notice = contents.notice(record.id);
    const attachments = revealed ? entryAttachmentsFromPayload(revealed.payload) : [];
    const tags =
      Array.isArray(record.tags) && record.tags.length > 0
        ? record.tags
            .map(function (tag) {
              return '<span class="vault-modal-chip">' + escapeHTML(tag) + '</span>';
            })
            .join('')
        : '<span class="vault-modal-chip is-muted">No tags</span>';

    const revealLabel = contents.open(record.id) ? 'Hide Payload' : 'Reveal Payload';
    const payloadClass = 'vault-modal-payload-preview' + (revealed ? '' : ' is-concealed');
    const payloadToggleButton = opensItself
      ? ''
      : '<button type="button" class="modern-btn modern-btn-secondary" data-action="toggle-payload">' +
        escapeHTML(revealLabel) +
        '</button>';
    let concealed = 'Hidden until revealed';
    if (opensItself) concealed = window.OriVaultRecovery.withheld;
    else if (contents.open(record.id)) concealed = 'Opening…';
    const attachmentsHTML = attachments.length
      ? '<div class="vault-modal-attachments-wrap">' +
        '<div class="vault-modal-inline-head">' +
        '<div class="vault-modal-inline-head-copy">' +
        '<div class="vault-modal-payload-label">Encrypted attachments</div>' +
        '</div>' +
        payloadToggleButton +
        '</div>' +
        '<div class="vault-modal-attachment-grid">' +
        attachments.map(renderRecordAttachmentCard).join('') +
        '</div>' +
        '</div>'
      : '';

    return (
      '<div class="vault-modal-detail">' +
      '<div class="vault-modal-detail-header">' +
      '<div>' +
      '<div class="vault-modal-detail-title">' +
      escapeHTML(record.label || 'Untitled entry') +
      '</div>' +
      '<div class="vault-modal-detail-meta">' +
      escapeHTML(
        [recordTypeLabel(record.type), record.workspace_id].filter(Boolean).join(' • ') ||
          'Vault item'
      ) +
      '</div>' +
      '</div>' +
      '<div class="vault-modal-detail-actions">' +
      (revealed
        ? '<button type="button" class="modern-btn modern-btn-secondary" data-action="edit-record" data-record-id="' +
          escapeHTML(record.id) +
          '">Edit Entry</button>'
        : '') +
      '<button type="button" class="modern-btn modern-btn-secondary vault-modal-danger-btn" data-action="delete-record" data-record-id="' +
      escapeHTML(record.id) +
      '">Delete</button>' +
      '</div>' +
      '</div>' +
      '<div class="vault-modal-chip-row">' +
      tags +
      '</div>' +
      '<div class="vault-modal-detail-grid">' +
      '<div class="vault-modal-detail-item"><span>Type</span><strong>' +
      escapeHTML(recordTypeLabel(record.type)) +
      '</strong></div>' +
      '<div class="vault-modal-detail-item"><span>Folder</span><strong>' +
      escapeHTML(record.folder_path || 'Vault root') +
      '</strong></div>' +
      '<div class="vault-modal-detail-item"><span>Workspace</span><strong>' +
      escapeHTML(record.workspace_id || 'Global') +
      '</strong></div>' +
      '<div class="vault-modal-detail-item"><span>Retention</span><strong>' +
      escapeHTML(record.retention_policy || 'Not set') +
      '</strong></div>' +
      (revealed
        ? '<div class="vault-modal-detail-item"><span>Attachments</span><strong>' +
          String(attachments.length) +
          '</strong></div>'
        : '') +
      '<div class="vault-modal-detail-item vault-modal-detail-item-wide"><span>Updated</span><strong>' +
      escapeHTML(prettyDate(record.updated_at || record.created_at)) +
      '</strong></div>' +
      '</div>' +
      attachmentsHTML +
      '<div class="vault-modal-payload-wrap">' +
      (attachments.length
        ? '<div class="vault-modal-payload-label">Protected payload</div>'
        : '<div class="vault-modal-inline-head">' +
          '<div class="vault-modal-inline-head-copy">' +
          '<div class="vault-modal-payload-label">Protected payload</div>' +
          '</div>' +
          payloadToggleButton +
          '</div>') +
      (notice ||
        '<pre class="' +
          payloadClass +
          '">' +
          escapeHTML(revealed ? prettyPayload(payloadForPreview(revealed.payload)) : concealed) +
          '</pre>') +
      '</div>' +
      '</div>'
    );
  }

  function renderExplorerPreview() {
    if (!elements?.preview || !elements?.recordsSummary) {
      return;
    }

    if (!state.status) {
      elements.recordsSummary.textContent = 'Waiting for vault status...';
      elements.preview.innerHTML =
        '<div class="vault-modal-empty">Checking vault availability.</div>';
      return;
    }

    if (!state.status.available) {
      elements.recordsSummary.textContent = 'No vault selected';
      elements.preview.innerHTML =
        '<div class="vault-modal-empty">Create a vault to start saving encrypted items in your private library.</div>';
      return;
    }

    if (state.status.locked) {
      elements.recordsSummary.textContent = 'Vault is locked';
      elements.preview.innerHTML =
        '<div class="vault-modal-empty">Unlock the vault to browse saved items.</div>';
      return;
    }

    if (!state.recordsReady) {
      elements.recordsSummary.textContent = 'Checking saved items…';
      elements.preview.replaceChildren();
      return;
    }
    const folder = selectedFolder();
    if (!folder) {
      elements.recordsSummary.textContent = 'No view selected';
      elements.preview.innerHTML =
        '<div class="vault-modal-empty">Select a folder to continue.</div>';
      return;
    }

    const folderRecords = recordsForFolder(folder);
    const visibleRecords = filteredRecords(folderRecords);

    if (
      state.selectedRecord &&
      !folderRecords.some(function (record) {
        return record.id === state.selectedRecord.id;
      })
    ) {
      clearSelection();
    }

    elements.recordsSummary.textContent =
      String(visibleRecords.length) +
      ' of ' +
      String(folderRecords.length) +
      ' ' +
      (folderRecords.length === 1 ? 'item' : 'items') +
      ' in ' +
      folder.name;

    const filesHTML =
      visibleRecords.length > 0
        ? visibleRecords
            .map(function (record) {
              const selectedClass =
                state.selectedRecord && state.selectedRecord.id === record.id ? ' is-selected' : '';
              const subtitle = [recordTypeLabel(record.type), record.workspace_id || 'Global'].join(
                ' • '
              );
              const tags = Array.isArray(record.tags) ? record.tags.length : 0;

              return (
                '<button type="button" class="vault-modal-preview-file' +
                selectedClass +
                '" draggable="true" data-action="select-record" data-drag-record="true" data-record-id="' +
                escapeHTML(record.id) +
                '">' +
                '<span class="vault-modal-preview-file-icon">' +
                fileTypeIcon(record.type) +
                '</span>' +
                '<span class="vault-modal-preview-file-main">' +
                '<span class="vault-modal-preview-file-name">' +
                escapeHTML(record.label || 'Untitled entry') +
                '</span>' +
                '<span class="vault-modal-preview-file-meta">' +
                escapeHTML(subtitle) +
                '</span>' +
                '</span>' +
                '<span class="vault-modal-preview-file-side">' +
                '<span class="vault-modal-preview-file-updated">' +
                escapeHTML(prettyDate(record.updated_at || record.created_at)) +
                '</span>' +
                '<span class="vault-modal-chip">' +
                String(tags) +
                ' ' +
                (tags === 1 ? 'tag' : 'tags') +
                '</span>' +
                '</span>' +
                '</button>'
              );
            })
            .join('')
        : '<div class="vault-modal-preview-empty-inline">No items match this view and search combination yet.</div>';

    const previewSubtitle =
      folder.path === ROOT_FOLDER_PATH ? 'Vault root' : folderPathLabel(folder);
    const folderDeleteAction =
      folder.path === ROOT_FOLDER_PATH
        ? ''
        : '<button type="button" class="modern-btn modern-btn-secondary vault-modal-danger-btn" data-action="delete-folder" data-folder-path="' +
          escapeHTML(folder.folderPath) +
          '">Delete Folder</button>';

    elements.preview.innerHTML =
      '<div class="vault-modal-preview-header">' +
      '<div class="vault-modal-inline-head">' +
      '<div class="vault-modal-inline-head-copy">' +
      '<div class="vault-modal-preview-title">' +
      escapeHTML(folder.name) +
      '</div>' +
      '<div class="vault-modal-preview-subtitle">' +
      escapeHTML(previewSubtitle) +
      '</div>' +
      '</div>' +
      folderDeleteAction +
      '</div>' +
      '</div>' +
      '<div class="vault-modal-preview-stats">' +
      '<span class="vault-modal-chip">' +
      String(folderRecords.length) +
      ' ' +
      (folderRecords.length === 1 ? 'item' : 'items') +
      '</span>' +
      '<span class="vault-modal-chip is-muted">' +
      escapeHTML(folder.description || 'Encrypted folder') +
      '</span>' +
      '</div>' +
      '<div class="vault-modal-preview-file-list">' +
      filesHTML +
      '</div>' +
      renderSelectedRecordDetail();
  }

  function renderExplorer() {
    renderFolderVaultTabs();
    renderFolderTree();
    renderFolderBreadcrumb();
    renderExplorerPreview();
  }

  function selectFolder(folderPath) {
    if (!folderPath || !state.folderIndex.has(folderPath)) {
      return;
    }

    state.selectedFolderPath = folderPath;
    renderExplorer();
  }

  function toggleFolder(folderPath) {
    if (!folderPath || !state.folderIndex.has(folderPath) || folderPath === ROOT_FOLDER_PATH) {
      return;
    }

    if (state.expandedFolderPaths.has(folderPath)) {
      state.expandedFolderPaths.delete(folderPath);
    } else {
      state.expandedFolderPaths.add(folderPath);
    }

    renderFolderTree();
  }

  function folderCanToggle(folderPath) {
    const folder = state.folderIndex.get(folderPath);
    if (!folder) {
      return false;
    }

    return (
      (Array.isArray(folder.children) && folder.children.length > 0) ||
      (Array.isArray(folder.directRecordIDs) && folder.directRecordIDs.length > 0)
    );
  }

  async function loadVaultStatus() {
    if (!activeVaultID()) {
      const status = {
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
      activeVaultID()
    );
    window.OriVaultRecovery.locations(
      document.getElementById('vaultModalPrivate'),
      status,
      activeVault(),
      apiRequest
    );
    renderStatus(status);
    return status;
  }

  // Shows what the list says about a record. Reveal is what reads its contents.
  function selectRecord(recordID) {
    clearSelection();
    const record = recordByID(recordID);
    if (!record) {
      renderExplorerPreview();
      return;
    }

    const activeFolder = selectedFolder();
    const folderHasRecord =
      activeFolder &&
      Array.isArray(activeFolder.recordIDs) &&
      activeFolder.recordIDs.includes(record.id);
    if (!folderHasRecord) {
      state.selectedFolderPath = folderNodePath(record.folder_path || '');
    }
    state.selectedRecord = record;
    renderExplorer();
  }

  async function refreshVault(preserveSelection) {
    const selectedID = preserveSelection === false ? '' : state.selectedRecord?.id;
    state.recordsReady = false;
    renderExplorer();

    try {
      showAlert('');
      await loadVaults(preserveSelection);
      const status = await loadVaultStatus();
      if (!status.available) {
        state.folders = [];
        state.records = [];
        state.recordIndex = new Map();
        rebuildFolderTree();
        clearSelection();
        renderExplorer();
        renderVaultSelector();
        return;
      }

      if (!status.locked) {
        const data = await window.OriVaultRecovery.inventory(apiRequest, vaultURL, activeVaultID());
        Object.assign(state, data, { recordsReady: true });
        rebuildFolderTree();
        renderExplorer();
        if (selectedID && state.recordIndex.has(selectedID)) {
          selectRecord(selectedID);
        } else {
          clearSelection();
          renderExplorerPreview();
        }
      } else {
        state.folders = [];
        state.records = [];
        state.recordIndex = new Map();
        rebuildFolderTree();
        clearSelection();
        renderExplorer();
        renderVaultSelector();
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      clearView();
      console.error('Failed to refresh vault:', error);
      showAlert(error.message || 'Failed to refresh vault.', 'error');
    }
  }

  function focusPrimaryControl() {
    if (
      !elements ||
      !elements.modal.classList.contains('show') ||
      state.isHydrating ||
      !state.hasHydrated
    ) {
      return;
    }

    if (state.entryDialogOpen && !elements.entryOverlay?.hidden) {
      elements.entryLabelInput?.focus();
      return;
    }

    if (state.importDialogOpen && !elements.importOverlay?.hidden) {
      elements.importChooseFileBtn?.focus();
      return;
    }

    if (state.exportDialogOpen && !elements.exportOverlay?.hidden) {
      elements.exportVaultPasswordInput?.focus();
      return;
    }

    if (state.createDialogOpen && !elements.createOverlay?.hidden) {
      elements.newVaultNameInput?.focus();
      return;
    }

    if (state.unlockDialogOpen && !elements.unlockOverlay?.hidden) {
      elements.passwordInput?.focus();
      return;
    }

    if (state.folderComposerOpen) {
      elements.folderTree?.querySelector('[data-folder-create-input]')?.focus();
      return;
    }

    if (!state.vaults.length) {
      elements.openCreateVaultBtn?.focus();
      return;
    }
    if (state.status && state.status.locked) {
      const actionButton = currentVaultActionButton();
      if (actionButton) {
        actionButton.focus();
        return;
      }
      currentVaultTabButton()?.focus();
      return;
    }

    elements.searchInput?.focus();
  }

  async function hydrateModal() {
    if (state.isHydrating) {
      return;
    }

    state.isHydrating = true;
    applyModalMode();
    try {
      await refreshVault();
      state.hasHydrated = true;
    } finally {
      state.isHydrating = false;
      applyModalMode();
      focusPrimaryControl();
    }
  }

  function sayWait(message) {
    showAlert(message, 'warning', true);
  }

  async function unlockVault() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before unlocking storage access.', 'warning');
      return;
    }

    if (!String(elements.passwordInput?.value || '').trim()) {
      showAlert('Enter the selected vault password before unlocking.', 'warning');
      return;
    }

    try {
      setButtonLoading(elements.unlockBtn, true, 'Unlocking');
      const { signal } = (unlocking = new AbortController());
      const send = () =>
        apiRequest(vaultURL('/api/vault/unlock'), {
          method: 'POST',
          signal,
          body: {
            vault_id: activeVaultID(),
            vault_password: String(elements.passwordInput?.value || '')
          }
        });
      await window.OriVaultRecovery.whileWaiting(activeVaultID(), sayWait, send);
      if (elements.passwordInput) {
        elements.passwordInput.value = '';
      }
      notify('Vault unlocked.', 'success');
      closeUnlockDialog({ restoreFocus: false });
      await refreshVault(false);
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error('Failed to unlock vault:', error);
      showAlert(error.message || 'Failed to unlock vault.', 'error');
    } finally {
      elements.passwordInput.value = '';
      elements.passwordInput.type = 'password';
      setButtonLoading(elements.unlockBtn, false);
      setInteractiveState(Boolean(state.status?.locked));
    }
  }

  async function lockVault() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before changing vault access.', 'warning');
      return;
    }

    const actionButton = currentVaultActionButton();

    try {
      setButtonLoading(actionButton, true, 'Locking');
      await window.OriVaultRecovery.lock(activeVaultID());
      notify('Vault locked.', 'success');
    } catch (error) {
      console.error('Failed to lock vault:', error);
      showAlert(error.message || 'Failed to lock vault.', 'error');
    } finally {
      setButtonLoading(actionButton, false);
      setInteractiveState(Boolean(state.status?.locked));
    }
  }

  function buildEntryRequestBody() {
    const body = {
      vault_id: activeVaultID(),
      type: String(elements.entryTypeInput?.value || ''),
      workspace_id: String(elements.entryWorkspaceInput?.value || '').trim(),
      label: String(elements.entryLabelInput?.value || '').trim(),
      tags: parseTags(elements.entryTagsInput?.value),
      retention_policy: String(elements.entryRetentionInput?.value || '').trim()
    };

    if (!body.label) {
      throw new Error('Title is required before saving to the vault.');
    }

    body.folder_path = normalizeFolderPathInput(elements.entryFolderPathInput?.value);
    body.payload = payloadWithoutAttachments(parsePayloadInput());
    return body;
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

    return apiRequest(
      vaultURL('/api/vault/records/' + encodeURIComponent(recordID) + '/attachments'),
      {
        method: 'POST',
        body: formData
      }
    );
  }

  async function syncRecordAttachments(recordID, previousAttachments, nextAttachments) {
    if (!recordID) {
      return;
    }

    const previous = cloneEntryAttachments(previousAttachments);
    const next = cloneEntryAttachments(nextAttachments);
    const nextStoredIDs = new Set(
      next.filter(hasStoredAttachment).map(function (attachment) {
        return attachment.id;
      })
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
          '/api/vault/records/' +
            encodeURIComponent(recordID) +
            '/attachments/' +
            encodeURIComponent(attachment.id)
        ),
        {
          method: 'DELETE'
        }
      );
    }
  }

  async function saveRecord() {
    const editing = isEditingEntryDialog();

    if (!activeVaultID()) {
      showAlert('Create or select a vault before saving an entry.', 'warning');
      return;
    }

    if (!state.status || state.status.locked) {
      showAlert(
        editing
          ? 'Unlock the vault before editing an entry.'
          : 'Unlock the vault before creating a new entry.',
        'warning'
      );
      return;
    }

    const recordID = state.entryDialogRecord?.id || '';
    if (editing && !recordID) {
      showAlert('Select an entry before editing it.', 'warning');
      return;
    }

    let body;
    try {
      body = buildEntryRequestBody();
    } catch (error) {
      showAlert(error.message || 'Payload must be valid JSON.', 'warning');
      return;
    }

    if (!body.type || elements.entryOverlay.inert) return;
    const previousFiles = cloneEntryAttachments(state.entryAttachmentSnapshot);
    const nextFiles = cloneEntryAttachments(state.entryAttachments);
    elements.entryOverlay.inert = true;
    let persistedRecordID = recordID;
    let recordPersisted = false;

    try {
      setButtonLoading(elements.saveBtn, true, editing ? 'Updating entry' : 'Saving entry');
      const response = await apiRequest(
        editing
          ? vaultURL('/api/vault/records/' + encodeURIComponent(recordID))
          : '/api/vault/records',
        {
          method: editing ? 'PATCH' : 'POST',
          body: body
        }
      );
      persistedRecordID = persistedRecordID || String(response?.record?.id || '').trim();
      recordPersisted = true;

      await syncRecordAttachments(persistedRecordID, previousFiles, nextFiles);

      closeEntryDialog({ restoreFocus: false });

      if (editing) {
        notify('Vault entry updated.', 'success');
        await refreshVault();
      } else {
        resetCreateForm();
        state.selectedFolderPath = folderNodePath(body.folder_path);
        notify('Vault entry saved.', 'success');
        await refreshVault(false);

        const createdRecordID = response?.record?.id;
        if (createdRecordID) {
          selectRecord(createdRecordID);
        }
      }
    } catch (error) {
      console.error('Failed to save vault entry:', error);
      if (recordPersisted) {
        closeEntryDialog({ restoreFocus: false });
        notify(
          editing
            ? 'Vault entry updated, but attachments need attention.'
            : 'Vault entry saved, but attachments need attention.',
          'warning'
        );
        if (editing) {
          await refreshVault();
        } else {
          await refreshVault(false);
          if (persistedRecordID) {
            selectRecord(persistedRecordID);
          }
        }
        showAlert(error.message || 'The entry was saved, but attachments failed to sync.', 'error');
        return;
      }
      showAlert(
        error.message ||
          (editing ? 'Failed to update vault entry.' : 'Failed to save vault entry.'),
        'error'
      );
    } finally {
      elements.entryOverlay.inert = false;
      setButtonLoading(elements.saveBtn, false);
      setInteractiveState(Boolean(state.status?.locked));
    }
  }

  async function deleteRecord(recordID, triggerButton) {
    const targetRecord =
      state.selectedRecord && state.selectedRecord.id === recordID
        ? state.selectedRecord
        : state.recordIndex.get(recordID);

    if (!recordID || !targetRecord) {
      showAlert('Select an entry before deleting it.', 'warning');
      return;
    }

    const confirmed = window.confirm(
      'Delete "' +
        (targetRecord.label || 'Untitled entry') +
        '" from this vault? This cannot be undone.'
    );
    if (!confirmed) {
      return;
    }

    const deleteButton =
      triggerButton ||
      elements.preview?.querySelector(
        '[data-action="delete-record"][data-record-id="' + escapeSelectorValue(recordID) + '"]'
      );

    try {
      setButtonLoading(deleteButton, true, 'Deleting');
      await apiRequest(vaultURL('/api/vault/records/' + encodeURIComponent(recordID)), {
        method: 'DELETE'
      });

      if (state.entryDialogOpen && state.entryDialogRecord?.id === recordID) {
        closeEntryDialog({ restoreFocus: false });
      }
      if (state.selectedRecord?.id === recordID) {
        clearSelection();
      }

      notify('Vault entry deleted.', 'success');
      await refreshVault(false);
    } catch (error) {
      console.error('Failed to delete vault entry:', error);
      showAlert(error.message || 'Failed to delete vault entry.', 'error');
    } finally {
      setButtonLoading(deleteButton, false);
      setInteractiveState(Boolean(state.status?.locked));
    }
  }

  async function importVaultBundle() {
    const file = elements?.importFileInput?.files?.[0] || null;
    if (!file) {
      showAlert('Choose an export bundle before importing.', 'warning');
      return;
    }

    const importPassword = String(elements.importPasswordInput?.value || '').trim();
    if (!importPassword) {
      showAlert('Enter the import password before restoring a vault bundle.', 'warning');
      return;
    }

    const mode =
      elements.importModeInput?.value === 'current' && canImportIntoCurrentVault()
        ? 'current'
        : 'new';
    if (mode === 'current' && !canImportIntoCurrentVault()) {
      showAlert('Unlock the selected vault before importing into it.', 'warning');
      return;
    }

    const requestBody = new window.FormData();
    requestBody.append('file', file, String(file.name || 'vault-export.json'));
    requestBody.append('import_password', importPassword);

    if (mode === 'current') {
      requestBody.append('target_vault_id', activeVaultID());
    } else {
      const vaultPassword = String(elements.importVaultPasswordInput?.value || '').trim();
      const confirmPassword = String(elements.importConfirmVaultPasswordInput?.value || '').trim();
      if (!vaultPassword) {
        showAlert('Set a password for the imported vault before continuing.', 'warning');
        return;
      }
      if (vaultPassword !== confirmPassword) {
        showAlert('The imported vault passwords do not match.', 'warning');
        return;
      }
      requestBody.append(
        'create_vault_name',
        String(elements.importVaultNameInput?.value || '').trim()
      );
      requestBody.append(
        'create_vault_description',
        String(elements.importVaultDescriptionInput?.value || '').trim()
      );
      requestBody.append('create_vault_password', vaultPassword);
    }

    try {
      setButtonLoading(elements.importBtn, true, 'Importing');
      const response = await window.OriVaultRecovery.restore(apiRequest, requestBody);
      if (!response) return;

      const result = response?.result || {};
      if (result?.vault?.id) {
        clearView();
        state.selectedVaultID = String(result.vault.id);
      }

      await refreshVault();
      notify(
        `Restored to ${vaultDisplayLabel(result.vault)}: ${window.OriVaultRecovery.coverage(result)}`,
        'success'
      );
      closeImportDialog({ restoreFocus: false });
    } catch (error) {
      if (error.partialRestore) {
        closeImportDialog();
        await refreshVault();
      }
      showAlert(error.message || 'Failed to import vault bundle.', 'error');
    } finally {
      setButtonLoading(elements.importBtn, false);
    }
  }

  async function exportVaultBundle() {
    if (!activeVaultID()) {
      showAlert('Create or select a vault before exporting.', 'warning');
      return;
    }

    if (!state.status || !state.status.available || state.status.locked) {
      showAlert('Unlock the selected vault before exporting it.', 'warning');
      return;
    }

    if (!elements?.exportConfirmInput?.checked) {
      showAlert('Confirm the export warning before generating an export.', 'warning');
      return;
    }

    const vaultPassword = String(elements.exportVaultPasswordInput?.value || '');
    if (!vaultPassword.trim()) {
      showAlert('Enter this vault’s password before exporting.', 'warning');
      return;
    }
    const bundlePassword = String(elements.exportPasswordInput?.value || '').trim();
    if (!bundlePassword) {
      showAlert('Choose a password for the exported file.', 'warning');
      return;
    }

    const selectedVault = activeVault();
    const datePart = new Date().toISOString().slice(0, 10);
    const fileName =
      'ori-vault-export-' +
      slugifyFilename(selectedVault?.name || 'vault') +
      '-' +
      datePart +
      '.json';

    try {
      setButtonLoading(elements.exportBtn, true, 'Exporting');
      const bundle = await window.OriVaultRecovery.exportBundle(apiRequest, {
        id: activeVaultID(),
        workspace: String(elements.exportWorkspaceInput?.value || '').trim(),
        vaultPassword,
        bundlePassword,
        say: sayWait
      });

      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      closeExportDialog({ restoreFocus: false });
      const warning = window.OriVaultRecovery.exportNotice(blob);
      if (warning) showAlert(warning, 'warning');
      else notify('Vault export generated.', 'success');
    } catch (error) {
      console.error('Failed to export vault:', error);
      showAlert(error.message || 'Failed to export vault.', 'error');
    } finally {
      setButtonLoading(elements.exportBtn, false);
    }
  }

  function bindFolderTreeEvents() {
    elements.folderTree?.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action]');
      if (!target) {
        return;
      }

      const action = target.getAttribute('data-action');
      const folderPath = target.getAttribute('data-folder-path');

      if (action === 'delete-folder' && folderPath) {
        deleteFolder(folderPath, target);
        return;
      }

      if (action === 'delete-tree-record') {
        const recordID = target.getAttribute('data-record-id');
        if (recordID) {
          deleteRecord(recordID, target);
        }
        return;
      }

      if (action === 'toggle-folder' && folderPath) {
        toggleFolder(folderPath);
        return;
      }

      if (action === 'select-folder' && folderPath) {
        if (folderCanToggle(folderPath)) {
          toggleFolder(folderPath);
        }
        selectFolder(folderPath);
        return;
      }

      if (action === 'select-tree-record') {
        state.selectedFolderPath = folderPath || ROOT_FOLDER_PATH;
        const recordID = target.getAttribute('data-record-id');
        if (recordID) {
          selectRecord(recordID);
        }
        return;
      }

      if (action === 'open-folder-composer') {
        openFolderComposer();
        return;
      }

      if (action === 'save-folder-composer') {
        createFolderFromComposer();
        return;
      }

      if (action === 'cancel-folder-composer') {
        closeFolderComposer();
      }
    });

    elements.folderTree?.addEventListener('keydown', function (event) {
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

    elements.folderTree?.addEventListener('dragstart', function (event) {
      const button = dragRecordButtonFromTarget(event.target);
      if (!button) {
        return;
      }

      beginRecordDrag(button, event);
    });

    elements.folderTree?.addEventListener('dragend', function () {
      clearRecordDrag();
    });

    elements.folderTree?.addEventListener('dragover', function (event) {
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

    elements.folderTree?.addEventListener('dragleave', function (event) {
      if (!draggedRecordID) {
        return;
      }

      const nextTarget = event.relatedTarget;
      if (nextTarget instanceof Node && elements.folderTree.contains(nextTarget)) {
        return;
      }

      clearFolderDropTarget();
    });

    elements.folderTree?.addEventListener('drop', async function (event) {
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
  }

  function bindPreviewEvents() {
    elements.preview?.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action]');
      if (!target) {
        return;
      }

      const action = target.getAttribute('data-action');

      if (action === 'select-record') {
        const recordID = target.getAttribute('data-record-id');
        if (recordID) {
          selectRecord(recordID);
        }
        return;
      }

      if (action === 'toggle-payload') {
        togglePayloadReveal();
        return;
      }

      if (action === 'edit-record') {
        const recordID = target.getAttribute('data-record-id');
        if (recordID) {
          openEditEntryDialog(recordID);
        }
        return;
      }

      if (action === 'delete-record') {
        const recordID = target.getAttribute('data-record-id');
        if (recordID) {
          deleteRecord(recordID, target);
        }
        return;
      }

      if (action === 'delete-folder') {
        const folderPath = target.getAttribute('data-folder-path');
        if (folderPath) {
          deleteFolder(folderPath, target);
        }
        return;
      }

      if (action === 'download-attachment') {
        const attachmentID = target.getAttribute('data-attachment-id');
        const attachment = entryAttachmentsFromPayload(
          contents.record(state.selectedRecord?.id)?.payload
        ).find(function (item) {
          return item.id === attachmentID;
        });
        if (attachment) {
          downloadAttachment(attachment);
        }
      }
    });

    elements.preview?.addEventListener('submit', contents.submit);
    elements.preview?.addEventListener('dragstart', function (event) {
      const attachmentCard =
        event.target instanceof HTMLElement
          ? event.target.closest('[data-drag-attachment="true"][data-attachment-id]')
          : null;
      if (attachmentCard) {
        beginAttachmentDrag(attachmentCard, event);
        return;
      }

      const button = dragRecordButtonFromTarget(event.target);
      if (!button) {
        return;
      }

      beginRecordDrag(button, event);
    });

    elements.preview?.addEventListener('dragend', function () {
      clearAttachmentDrag();
      clearRecordDrag();
    });
  }

  function beginAttachmentDrag(card, event) {
    const attachmentID = String(card.getAttribute('data-attachment-id') || '').trim();
    if (!attachmentID) {
      return;
    }

    const record = contents.record(state.selectedRecord?.id);
    const attachment = entryAttachmentsFromPayload(record?.payload).find(function (item) {
      return item.id === attachmentID;
    });
    if (!attachment || !String(attachment.content_base64 || '').trim()) {
      return;
    }

    const payload = {
      source: 'vault',
      id:
        String(record.id || '') +
        ':' +
        String(attachment.id || '') +
        ':' +
        String(attachment.name || 'attachment'),
      name: String(attachment.name || 'vault-attachment'),
      size: Number(attachment.size_bytes || 0),
      mimeType: String(attachment.mime_type || 'application/octet-stream'),
      kind: String(attachment.kind || ''),
      contentBase64: String(attachment.content_base64 || ''),
      recordId: String(record.id || ''),
      recordLabel: String(record.label || ''),
      recordType: String(record.type || ''),
      vaultId: String(record.vault_id || activeVaultID() || ''),
      vaultName: String(vaultDisplayLabel(activeVault()) || 'Vault'),
      attachmentId: String(attachment.id || ''),
      updatedAt: record.updated_at || record.created_at || ''
    };

    window.__oriVaultDragAttachment = payload;
    card.classList.add('is-dragging');
    document.body.dataset.vaultAttachmentDragging = 'true';

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy';
      try {
        event.dataTransfer.setData('application/x-ori-vault-attachment', payload.id);
      } catch (err) {
        // Some browsers restrict custom mime types in older versions; the window-scoped payload still works.
      }
      event.dataTransfer.setData('text/plain', payload.name);
    }
  }

  function clearAttachmentDrag() {
    if (elements?.preview) {
      const dragging = elements.preview.querySelector('[data-drag-attachment="true"].is-dragging');
      if (dragging) {
        dragging.classList.remove('is-dragging');
      }
    }
    window.__oriVaultDragAttachment = null;
    delete document.body.dataset.vaultAttachmentDragging;
  }

  // Drop on the modal/window itself: clean up flags even if the page-level
  // drop target never fired (e.g., dropped back on the modal).
  document.addEventListener('drop', function () {
    if (document.body.dataset.vaultAttachmentDragging === 'true') {
      clearAttachmentDrag();
    }
    if (document.body.dataset.vaultRecordDragging === 'true') {
      clearRecordDrag();
    }
  });
  document.addEventListener('dragend', function () {
    if (document.body.dataset.vaultAttachmentDragging === 'true') {
      clearAttachmentDrag();
    }
    if (document.body.dataset.vaultRecordDragging === 'true') {
      clearRecordDrag();
    }
  });

  function setupMovableModal() {
    const modalEl = document.getElementById('vaultModal');
    if (!modalEl || modalEl.dataset.movableBound === 'true') {
      return;
    }
    modalEl.dataset.movableBound = 'true';

    const dialog = modalEl.querySelector('.vault-modal-dialog');
    const header = modalEl.querySelector('.vault-modal-header');
    if (!dialog || !header) {
      return;
    }

    let dragState = null;

    function onPointerDown(event) {
      if (event.button !== 0) {
        return;
      }
      // Ignore drags initiated on interactive controls (close button, etc).
      if (event.target.closest('button, a, input, textarea, select, [role="button"]')) {
        return;
      }

      const rect = dialog.getBoundingClientRect();
      if (!dialog.classList.contains('is-floating')) {
        dialog.classList.add('is-floating');
        dialog.style.left = rect.left + 'px';
        dialog.style.top = rect.top + 'px';
      }

      dragState = {
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        pointerId: event.pointerId
      };
      header.classList.add('is-dragging-modal');
      header.setPointerCapture(event.pointerId);
      event.preventDefault();
    }

    function onPointerMove(event) {
      if (!dragState || event.pointerId !== dragState.pointerId) {
        return;
      }

      const dialogRect = dialog.getBoundingClientRect();
      const maxX = Math.max(0, window.innerWidth - dialogRect.width);
      const maxY = Math.max(0, window.innerHeight - dialogRect.height);
      const nextX = Math.min(maxX, Math.max(0, event.clientX - dragState.offsetX));
      const nextY = Math.min(maxY, Math.max(0, event.clientY - dragState.offsetY));
      dialog.style.left = nextX + 'px';
      dialog.style.top = nextY + 'px';
    }

    function onPointerUp(event) {
      if (!dragState || event.pointerId !== dragState.pointerId) {
        return;
      }
      try {
        header.releasePointerCapture(dragState.pointerId);
      } catch (_) {
        /* pointer capture release may fail if already released */
      }
      dragState = null;
      header.classList.remove('is-dragging-modal');
    }

    header.addEventListener('pointerdown', onPointerDown);
    header.addEventListener('pointermove', onPointerMove);
    header.addEventListener('pointerup', onPointerUp);
    header.addEventListener('pointercancel', onPointerUp);

    // Reset position and size when the modal is reopened.
    modalEl.addEventListener('hidden.bs.modal', function () {
      dialog.classList.remove('is-floating');
      dialog.style.left = '';
      dialog.style.top = '';
      dialog.style.width = '';
      dialog.style.height = '';
    });
  }

  function bindBreadcrumbEvents() {
    elements.breadcrumb?.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action="select-folder"]');
      if (!target) {
        return;
      }

      const folderPath = target.getAttribute('data-folder-path');
      if (folderPath) {
        selectFolder(folderPath);
      }
    });

    elements.folderVaultTabs?.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action]');
      if (!target) {
        return;
      }

      const action = target.getAttribute('data-action');
      const vaultID = target.getAttribute('data-vault-id');
      if (!vaultID) {
        return;
      }

      if (action === 'toggle-vault-access') {
        if (vaultID !== activeVaultID()) {
          switchVault(vaultID, { promptUnlock: false })
            .then(function () {
              if (state.status?.locked) {
                openUnlockDialog();
                return;
              }
              lockVault();
            })
            .catch(function (error) {
              console.error('Failed to toggle folder vault tab access:', error);
            });
          return;
        }

        if (state.status?.locked) {
          openUnlockDialog();
        } else if (state.status?.available) {
          lockVault();
        }
        return;
      }

      if (action === 'select-folder-vault-tab') {
        switchVault(vaultID, { promptUnlock: true }).catch(function (error) {
          console.error('Failed to switch vault from folder tabs:', error);
        });
      }
    });
  }

  function bindEvents() {
    elements.togglePasswordBtn?.addEventListener('click', function () {
      if (!elements.passwordInput) {
        return;
      }

      const nextType = elements.passwordInput.type === 'password' ? 'text' : 'password';
      elements.passwordInput.type = nextType;
    });

    elements.passwordInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        unlockVault();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeUnlockDialog();
      }
    });

    elements.openCreateVaultBtn?.addEventListener('click', function () {
      openCreateDialog();
    });

    elements.openImportBtn?.addEventListener('click', function () {
      openImportDialog();
    });

    elements.openExportBtn?.addEventListener('click', function () {
      openExportDialog();
    });

    elements.newFolderBtn?.addEventListener('click', function () {
      openFolderComposer();
    });

    elements.openEntryBtn?.addEventListener('click', function () {
      openEntryDialog();
    });

    elements.unlockBtn?.addEventListener('click', function () {
      unlockVault();
    });

    elements.createCancelBtn?.addEventListener('click', function () {
      closeCreateDialog();
    });

    elements.entryCancelBtn?.addEventListener('click', function () {
      closeEntryDialog();
    });

    elements.importCancelBtn?.addEventListener('click', function () {
      closeImportDialog();
    });

    elements.exportCancelBtn?.addEventListener('click', function () {
      closeExportDialog();
    });

    elements.unlockCancelBtn?.addEventListener('click', function () {
      closeUnlockDialog();
    });

    elements.createOverlay?.addEventListener('click', function (event) {
      const dismissTrigger = event.target.closest('[data-action="dismiss-create-dialog"]');
      if (dismissTrigger) {
        closeCreateDialog();
      }
    });

    elements.entryOverlay?.addEventListener('click', function (event) {
      const dismissTrigger = event.target.closest('[data-action="dismiss-entry-dialog"]');
      if (dismissTrigger) {
        closeEntryDialog();
      }
    });

    elements.importOverlay?.addEventListener('click', function (event) {
      const dismissTrigger = event.target.closest('[data-action="dismiss-import-dialog"]');
      if (dismissTrigger) {
        closeImportDialog();
      }
    });

    elements.exportOverlay?.addEventListener('click', function (event) {
      const dismissTrigger = event.target.closest('[data-action="dismiss-export-dialog"]');
      if (dismissTrigger) {
        closeExportDialog();
      }
    });

    elements.unlockOverlay?.addEventListener('click', function (event) {
      const dismissTrigger = event.target.closest('[data-action="dismiss-unlock-dialog"]');
      if (dismissTrigger) {
        closeUnlockDialog();
      }
    });

    elements.vaultSelect?.addEventListener('change', function (event) {
      switchVault(event.target.value, { promptUnlock: true });
    });

    elements.vaultRail?.addEventListener('click', function (event) {
      const trigger = event.target.closest('[data-action]');
      if (!trigger) {
        return;
      }

      const action = trigger.getAttribute('data-action');
      const vaultID = trigger.getAttribute('data-vault-id');
      if (!vaultID) {
        return;
      }

      if (action === 'toggle-vault-access') {
        if (vaultID !== activeVaultID()) {
          switchVault(vaultID, { promptUnlock: false })
            .then(function () {
              if (state.status?.locked) {
                openUnlockDialog();
                return;
              }
              lockVault();
            })
            .catch(function (error) {
              console.error('Failed to switch vault before toggling access:', error);
            });
          return;
        }

        if (state.status?.locked) {
          openUnlockDialog();
        } else if (state.status?.available) {
          lockVault();
        }
        return;
      }

      if (action === 'select-vault-chip') {
        switchVault(vaultID, { promptUnlock: true });
      }
    });

    elements.renameVaultBtn?.addEventListener('click', function () {
      updateVault();
    });

    elements.deleteVaultBtn?.addEventListener('click', function () {
      deleteVault();
    });

    elements.createVaultBtn?.addEventListener('click', function () {
      createVault();
    });

    elements.editVaultNameInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        updateVault();
      }
    });

    elements.newVaultNameInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        createVault();
      }
    });

    elements.confirmVaultPasswordInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        createVault();
      }
    });

    elements.importChooseFileBtn?.addEventListener('click', function () {
      elements.importFileInput?.click();
    });

    elements.importFileInput?.addEventListener('change', function () {
      const file = elements.importFileInput?.files?.[0] || null;
      if (elements.importFileName) {
        elements.importFileName.textContent = file
          ? String(file.name || 'import-bundle.json')
          : 'No import file selected yet.';
      }
    });

    elements.importModeInput?.addEventListener('change', function () {
      syncImportDialog();
    });

    elements.importConfirmVaultPasswordInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        importVaultBundle();
      }
    });

    elements.importPasswordInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        importVaultBundle();
      }
    });

    elements.exportPasswordInput?.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        exportVaultBundle();
      }
    });

    elements.entryTypeInput?.addEventListener('change', function () {
      syncEntryComposerPresentation();
    });

    elements.entryJsonModeInput?.addEventListener('change', function () {
      syncEntryComposerPresentation();
    });

    elements.entryUseSelectedFolderBtn?.addEventListener('click', function () {
      if (elements.entryFolderPathInput) {
        elements.entryFolderPathInput.value = selectedFolderRelativePath();
      }
    });

    elements.entryAttachBtn?.addEventListener('click', function () {
      elements.entryAttachmentsInput?.click();
    });

    elements.entryAttachmentsInput?.addEventListener('change', function (event) {
      addEntryAttachments(event.target.files).catch(function (error) {
        console.error('Failed to add vault attachments:', error);
        showAlert(error.message || 'Failed to add attachment.', 'error');
      });
    });

    elements.entryAttachmentsList?.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action="remove-entry-attachment"]');
      if (!target) {
        return;
      }

      const attachmentID = target.getAttribute('data-attachment-id');
      if (attachmentID) {
        removeEntryAttachment(attachmentID);
      }
    });

    elements.resetBtn?.addEventListener('click', function () {
      resetCreateForm();
      showAlert('');
    });

    elements.saveBtn?.addEventListener('click', function () {
      saveRecord();
    });

    elements.importBtn?.addEventListener('click', function () {
      importVaultBundle();
    });

    elements.exportBtn?.addEventListener('click', function () {
      exportVaultBundle();
    });

    elements.searchInput?.addEventListener('input', function () {
      renderExplorerPreview();
    });

    bindFolderTreeEvents();
    bindPreviewEvents();
    bindBreadcrumbEvents();

    elements.modal?.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.entryDialogOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeEntryDialog();
        return;
      }
      if (event.key === 'Escape' && state.importDialogOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeImportDialog();
        return;
      }
      if (event.key === 'Escape' && state.exportDialogOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeExportDialog();
        return;
      }
      if (event.key === 'Escape' && state.createDialogOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeCreateDialog();
        return;
      }
      if (event.key === 'Escape' && state.unlockDialogOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeUnlockDialog();
      }
    });

    elements.modal.addEventListener('show.bs.modal', function () {
      setLauncherActive(true);
      if (!state.hasHydrated) {
        hydrateModal();
        return;
      }
      refreshVault();
    });

    elements.modal.addEventListener('hide.bs.modal', event => {
      if (elements.entryOverlay.inert) event.preventDefault();
    });
    elements.modal.addEventListener('hidden.bs.modal', function () {
      setLauncherActive(false);
      clearView();
      state.selectedVaultID = '';
      void loadLauncherVisibility(true);
    });

    elements.modal.addEventListener('shown.bs.modal', function () {
      focusPrimaryControl();
    });
  }

  async function init() {
    loadLauncherVisibility();
    elements = getElements();
    if (!elements) {
      return;
    }

    window.addEventListener('ori:vault-locked', event => {
      updateLauncherCount(null);
      if (!elements.modal.classList.contains('show')) return void loadLauncherVisibility(true);
      if (event.detail !== activeVaultID()) return;
      clearView();
      void refreshVault(false);
    });
    window.addEventListener('ori:vault-default', () => void loadLauncherVisibility(true));
    window.addEventListener('pagehide', clearView);
    window.addEventListener('pageshow', event => {
      if (event.persisted && elements.modal.classList.contains('show')) void refreshVault(false);
    });
    window.addEventListener('focus', async () => {
      if (!elements.modal.classList.contains('show')) return void loadLauncherVisibility(true);
      if (!state.status?.available || state.status.locked) return;
      try {
        const status = window.OriVaultRecovery.verify(
          await apiRequest(vaultURL('/api/vault/status')),
          activeVaultID()
        );
        if (status.available && !status.locked) return contents.heard(status);
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
      clearView();
      void refreshVault(false);
    });
    mountDialogOverlaysToModalRoot();
    resetCreateForm();
    rebuildFolderTree();
    applyModalMode();
    renderExplorer();
    bindEvents();
    setupMovableModal();
    updateLauncherCount(null);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

// Agent Management Module
// Handles all agent-related functionality including CRUD operations and UI management

// Create a contextual logger for this module
const agentsLog = Logger.withContext('Agents');

// Agent state management
// Agents already defined, so the create form can steer away from their names
// and characters. Read once per page and again after a hire.
let knownAgents = [];
let availableProviders = []; // Cache for available providers and models
let systemModelPreferencePromise = null;
let cachedSystemModelPreference = null;
let standaloneAgentCreateForm = null;
// The modal's Profile block, standalone mode only: the tag widget and the
// staged Appearance editor. Both are rebuilt on every open.
let standaloneAgentTagsInput = null;
let standaloneAgentAppearanceEditor = null;

function ensureStandaloneAgentCreateForm() {
  const host = document.getElementById('agentCreateFormHost');
  if (!host || !window.AgentCreateForm) return null;
  if (!standaloneAgentCreateForm || standaloneAgentCreateForm.host !== host) {
    standaloneAgentCreateForm = window.AgentCreateForm.mount(host, {
      idPrefix: 'agent',
      profile: window.AgentCreateForm.PROFILE_STANDALONE,
      providers: availableProviders,
      values: {
        name: '',
        role: 'general',
        model: '',
        provider: '',
        reasoningEffort: 'medium',
        systemPrompt: ''
      }
    });
    bindStandaloneAppearanceInputs(standaloneAgentCreateForm);
  }
  return standaloneAgentCreateForm;
}

// Create Workspace temporarily mounts the template profile into the same modal
// host. Restore a fresh standalone controller when that draft-only use closes;
// retaining the old controller would leave its profile pointed at replaced DOM.
function resetStandaloneAgentCreateForm() {
  const host = document.getElementById('agentCreateFormHost');
  if (host) host.replaceChildren();
  standaloneAgentCreateForm = null;
  return ensureStandaloneAgentCreateForm();
}

// The generated portrait is seeded from the name and the suggested character
// follows the role, so both fields repaint the staged appearance as they
// change. Bound once per mount; the editor is looked up at event time because
// it is rebuilt on every open of the modal.
function bindStandaloneAppearanceInputs(form) {
  form?.get('name')?.addEventListener('input', event => {
    standaloneAgentAppearanceEditor?.setAgentName(event.target.value);
  });
  form?.get('role')?.addEventListener('change', event => {
    standaloneAgentAppearanceEditor?.setAgentRole(event.target.value);
  });
}

// Characters already worn by an agent, so the picker suggests an unused one
// first — the same hint the Agents page gives its own New Agent panel. Reuse
// stays allowed; this only changes what is recommended.
function standaloneTakenCharacterIds() {
  return knownAgents
    .map(agent => String(agent?.appearance?.character?.catalog_id || '').trim())
    .filter(Boolean);
}

// Mounts the shared Appearance editor in staged (create) mode: the same
// control the Agents page and the agent's own page use, so the three sources
// read the same everywhere. Nothing is persisted before the create succeeds;
// a chosen file waits for the upload call that follows it.
function mountStandaloneAgentAppearanceEditor() {
  destroyStandaloneAgentAppearanceEditor();
  const host = document.getElementById('agentCreateAppearanceHost');
  if (!host || !window.AgentAppearanceEditor) return null;
  const section = document.getElementById('agentCreateAppearanceSection');
  if (section) section.hidden = false;
  const form = ensureStandaloneAgentCreateForm();
  standaloneAgentAppearanceEditor = window.AgentAppearanceEditor.create({
    host,
    idPrefix: 'agentCreateAppearance',
    mode: 'create',
    agent: {
      name: String(form?.get('name')?.value || ''),
      source: 'user',
      role: String(form?.get('role')?.value || '')
    },
    takenCharacterIds: standaloneTakenCharacterIds,
    // A new agent starts with a face suited to its role instead of a
    // monogram — a suggestion in the form, changeable before anything is
    // created, not a change to what the API does by default.
    suggestCharacter: true
  });
  return standaloneAgentAppearanceEditor;
}

// Releases the object URL a staged upload was holding and empties the host.
function destroyStandaloneAgentAppearanceEditor() {
  if (standaloneAgentAppearanceEditor?.destroy) standaloneAgentAppearanceEditor.destroy();
  standaloneAgentAppearanceEditor = null;
  const host = document.getElementById('agentCreateAppearanceHost');
  if (host) host.replaceChildren();
  const section = document.getElementById('agentCreateAppearanceSection');
  if (section) section.hidden = true;
}

// The shared tag widget when the page has it; otherwise plain comma-separated
// entry, exactly as the Agents page falls back.
function ensureStandaloneAgentTagsInput() {
  const host = document.getElementById('agentCreateTagsHost');
  if (!host) return null;
  if (standaloneAgentTagsInput && host.contains(standaloneAgentTagsInput.element)) {
    return standaloneAgentTagsInput;
  }
  host.replaceChildren();
  if (window.OriTagInput?.createTagInput) {
    standaloneAgentTagsInput = window.OriTagInput.createTagInput({
      container: host,
      placeholder: 'Add tag…'
    });
    return standaloneAgentTagsInput;
  }
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'agentCreateTagsText';
  input.className = 'modern-input w-100';
  input.placeholder = 'tag1, tag2';
  input.setAttribute('aria-labelledby', 'agentCreateTagsLabel');
  host.appendChild(input);
  standaloneAgentTagsInput = {
    element: input,
    getTags: () =>
      input.value
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean),
    setTags: tags => {
      input.value = (Array.isArray(tags) ? tags : []).join(', ');
    }
  };
  return standaloneAgentTagsInput;
}

// What the Profile block sends besides the shared core — the same fields the
// Agents page's New Agent panel sends.
function readStandaloneAgentProfile() {
  return {
    description: String(document.getElementById('agentCreateDescription')?.value || '').trim(),
    tags: ensureStandaloneAgentTagsInput()?.getTags() || [],
    favorite: Boolean(document.getElementById('agentCreateFavorite')?.checked)
  };
}

function resetStandaloneAgentProfile() {
  const description = document.getElementById('agentCreateDescription');
  if (description) description.value = '';
  ensureStandaloneAgentTagsInput()?.setTags([]);
  const favorite = document.getElementById('agentCreateFavorite');
  if (favorite) favorite.checked = false;
  const role = document.getElementById('agentRole');
  if (role) {
    role.value = 'general';
    role.disabled = false;
  }
}

// The create-time upload, once the agent exists: the same two-call shape as
// the Agents page (FR-46). A failure here is a partial success — the agent is
// real and shows its generated portrait — and the toast says so rather than
// claiming a finished create.
async function uploadStandaloneAgentAppearance(agentName, file) {
  const summary = { imageUploaded: false, failures: [] };
  if (!file) return summary;
  const form = new FormData();
  form.append('image', file);
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(agentName)}/appearance/upload`, {
      method: 'POST',
      body: form
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.message || body?.error || `HTTP ${response.status}`);
    }
    summary.imageUploaded = true;
  } catch (error) {
    summary.failures.push(`image upload: ${error.message || 'failed'}`);
  }
  return summary;
}
const AGENT_CREATION_SKILL_CATALOG_AGENT = '__ori_agent_create_catalog__';
const agentCreationCapabilityState = {
  mcpServers: [],
  skills: [],
  selectedMCPServers: new Set(),
  selectedSkills: new Set(),
  errors: {
    mcp: '',
    skills: ''
  },
  loadingToken: 0
};

function createDefaultAgentCreationFlowState() {
  return {
    seedName: '',
    seedRole: '',
    autoDescription: '',
    preferAutoConfig: false,
    workspaceId: '',
    taskId: '',
    assignTask: false,
    suggestedMCPServers: [],
    suggestedSkills: [],
    onCreated: null
  };
}

let pendingAgentCreationFlow = createDefaultAgentCreationFlowState();

function isWorkspaceGeneratedMCPServer(server) {
  const name = String(server?.name || '').trim();
  return /^ws:[^:]+:mcp:/i.test(name);
}

function normalizeProviderName(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function getProviderDisplayName(providerName) {
  const normalized = normalizeProviderName(providerName);
  const provider = availableProviders.find(
    item => normalizeProviderName(item?.name) === normalized
  );
  return String(provider?.display_name || providerName || '').trim();
}

function formatProviderModelLabel(providerName, modelName) {
  const providerLabel = getProviderDisplayName(providerName) || providerName;
  const modelLabel = String(modelName || '').trim();
  if (!providerLabel) return modelLabel;
  if (!modelLabel) return providerLabel;
  return `${providerLabel} / ${modelLabel}`;
}

function setAgentModelRecommendationMessage(message) {
  const helper = document.getElementById('agentModelRecommendation');
  if (!helper) return;

  const text = String(message || '').trim();
  helper.textContent = text;
  helper.classList.toggle('d-none', text === '');
}

async function loadSystemModelPreference(forceRefresh = false) {
  if (forceRefresh) {
    systemModelPreferencePromise = null;
    cachedSystemModelPreference = null;
  }
  if (cachedSystemModelPreference) {
    return cachedSystemModelPreference;
  }
  if (!systemModelPreferencePromise) {
    systemModelPreferencePromise = API.get('/api/settings/system-model')
      .then(data => {
        cachedSystemModelPreference = data || {};
        return cachedSystemModelPreference;
      })
      .catch(error => {
        agentsLog.debug('Failed to load system model preference', {
          error: error && error.message ? error.message : error
        });
        cachedSystemModelPreference = {};
        return cachedSystemModelPreference;
      });
  }
  return systemModelPreferencePromise;
}

function selectModelOption(modelSelect, providerName, modelName) {
  if (!modelSelect) return false;

  const normalizedProvider = normalizeProviderName(providerName);
  const normalizedModel = String(modelName || '').trim();
  if (!normalizedModel) return false;

  for (let index = 0; index < modelSelect.options.length; index += 1) {
    const option = modelSelect.options[index];
    const optionProvider = normalizeProviderName(option.getAttribute('data-provider'));
    if (option.disabled) continue;
    if (option.value === normalizedModel && optionProvider === normalizedProvider) {
      modelSelect.selectedIndex = index;
      return true;
    }
  }

  for (let index = 0; index < modelSelect.options.length; index += 1) {
    const option = modelSelect.options[index];
    if (option.disabled) continue;
    if (option.value === normalizedModel) {
      modelSelect.selectedIndex = index;
      return true;
    }
  }

  return false;
}

// Shows the reasoning level only for a model that takes one (Codex, Claude
// Code), with that provider's levels. `preferred` seeds a level explicitly (a
// flow's seed or a reset); without it the current choice is kept when the
// newly selected model accepts it.
function updateAgentReasoningVisibility(preferred) {
  const field = document.getElementById('agentReasoningField');
  const select = document.getElementById('agentReasoning');
  const modelSelect = document.getElementById('agentModel');
  const reasoning = window.OriReasoningEffort;
  if (!field || !select || !modelSelect) return;

  const selectedOption = modelSelect.selectedOptions?.[0];
  const provider = selectedOption?.getAttribute('data-provider') || '';
  const show = Boolean(reasoning && reasoning.supports(provider, modelSelect.value));

  field.classList.toggle('d-none', !show);
  select.disabled = !show;
  if (!show) return;
  reasoning.syncSelect(
    select,
    provider,
    modelSelect.value,
    preferred === undefined ? select.value : preferred
  );
  const help = document.getElementById('agentReasoningHelp');
  if (help) help.textContent = reasoning.helpText(provider, modelSelect.value);
  if (preferred !== undefined) {
    // The shared form remembers the choice across model changes.
    select.dispatchEvent(new Event('change'));
  }
}

// Fetch available providers and models from API
async function loadAvailableProviders() {
  try {
    const data = await API.get('/api/providers');
    availableProviders = data.providers || [];
    return availableProviders;
  } catch (error) {
    agentsLog.error('Failed to load providers', error);
    return [];
  }
}

// Populate model select with options from available providers
function populateModelSelect(modelSelect) {
  if (!modelSelect || availableProviders.length === 0) return;

  const sharedForm = ensureStandaloneAgentCreateForm();
  if (sharedForm && sharedForm.get('model') === modelSelect) {
    const selectedOption = modelSelect.selectedOptions?.[0];
    sharedForm.setProviders(availableProviders, {
      model: modelSelect.value,
      provider: selectedOption?.getAttribute('data-provider') || ''
    });
    return;
  }

  // Clear existing options
  modelSelect.innerHTML = '';

  // Group models by provider
  availableProviders.forEach(provider => {
    const providerGroup = document.createElement('optgroup');
    providerGroup.label = provider.display_name;

    provider.models.forEach(model => {
      const option = document.createElement('option');
      option.value = model.value;
      option.textContent = model.label;
      option.setAttribute('data-provider', model.provider);
      providerGroup.appendChild(option);
    });

    modelSelect.appendChild(providerGroup);
  });

  if (modelSelect.options.length > 0) {
    modelSelect.selectedIndex = 0;
  }
}

// Initialize models on page load
async function initializeModels() {
  await loadAvailableProviders();

  // Populate the model select in the create agent modal
  const agentModelSelect = document.getElementById('agentModel');
  if (agentModelSelect) {
    populateModelSelect(agentModelSelect);
    updateAgentReasoningVisibility();
  }
}

// Initialize form validation for agent creation modal
function initializeAgentFormValidation() {
  if (typeof FormValidation === 'undefined') return;

  // Initialize character counter for system prompt
  const systemPromptInput = document.getElementById('agentSystemPrompt');
  if (systemPromptInput) {
    FormValidation.initCharCounter(systemPromptInput, { maxLength: 4000 });
  }

  // Initialize character counter for auto-config description
  const autoConfigDescription = document.getElementById('baseAutoConfigDescription');
  if (autoConfigDescription) {
    FormValidation.initCharCounter(autoConfigDescription, { maxLength: 1000 });
  }

  // Name validation is owned by AgentCreateForm so standalone creation and
  // template-agent setup cannot drift to different character or length rules.
}

// Call initialization when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    ensureStandaloneAgentCreateForm();
    initializeModels();
    initializeAgentFormValidation();
  });
} else {
  ensureStandaloneAgentCreateForm();
  initializeModels();
  initializeAgentFormValidation();
}

// Agent Management Functions
function selectAgent(agentName) {
  agentsLog.debug('Selecting agent', { agent: agentName });
  currentAgent = agentName;
  // Update UI to reflect selected agent
  document.querySelectorAll('.agent-item').forEach(item => {
    item.style.background = 'var(--bg-secondary)';
  });
  event.target.closest('.agent-item').style.background = 'var(--primary-color-light)';
}

// ---- Hire tab (agents-hire-with-a-brief) ----------------------------------
// The modal offers Hire (default) beside Advanced — the form below, unchanged
// — when its caller asks (options.hire), the page loaded the Hire card
// (agent-hire-card.js), and a personal assistant is hired. Otherwise it is the
// form alone, exactly as before.
let agentHireCard = null;
let agentHireTabsBound = false;
let agentHireOpenToken = 0;
let agentHireSavedTitle = '';

function agentHireElements() {
  return {
    modal: document.getElementById('addAgentModal'),
    tabs: document.getElementById('agentCreateTabs'),
    hireTab: document.getElementById('agentCreateHireTab'),
    advancedTab: document.getElementById('agentCreateAdvancedTab'),
    panel: document.getElementById('agentHirePanel'),
    form: document.getElementById('addAgentForm'),
    hireBtn: document.getElementById('hireAgentBtn'),
    createBtn: document.getElementById('createAgentBtn'),
    title: document.getElementById('addAgentModalTitleText')
  };
}

function selectAgentCreateTab(tab) {
  const els = agentHireElements();
  const api = window.OriAgentHire;
  if (!api || !els.hireTab || !els.advancedTab) return;
  api.selectTab([els.hireTab, els.advancedTab], tab);
  const hiring = tab === els.hireTab;
  if (els.createBtn) els.createBtn.hidden = hiring;
  if (els.hireBtn) els.hireBtn.hidden = !hiring;
  if (els.title) els.title.textContent = hiring ? 'Hire an agent' : agentHireSavedTitle;
}

// leaveAgentHireTabs hands the modal back as the plain form. It runs when the
// modal closes and when a caller opens it without asking for Hire.
function leaveAgentHireTabs() {
  agentHireOpenToken += 1;
  const els = agentHireElements();
  agentHireCard?.destroy();
  agentHireCard = null;
  if (els.tabs && !els.tabs.hidden && els.title && agentHireSavedTitle) {
    els.title.textContent = agentHireSavedTitle;
  }
  if (els.tabs) els.tabs.hidden = true;
  if (els.panel) {
    els.panel.hidden = true;
    els.panel.replaceChildren();
  }
  if (els.form) els.form.hidden = false;
  if (els.createBtn) els.createBtn.hidden = false;
  if (els.hireBtn) {
    els.hireBtn.hidden = true;
    els.hireBtn.disabled = false;
    els.hireBtn.removeAttribute('aria-busy');
    els.hireBtn.textContent = 'Hire and start';
  }
}

// offerAgentHireTab shows the Hire tab when the relationship allows a hire.
// A caller that already read the assistant passes it (hire.assistant), so the
// tab is up before the modal shows; otherwise it is read first.
async function offerAgentHireTab(hire) {
  const api = window.OriAgentHire;
  const els = agentHireElements();
  if (!hire || !api || !els.tabs || !els.panel || !els.hireBtn || !els.form) {
    leaveAgentHireTabs();
    return;
  }
  leaveAgentHireTabs();
  const token = agentHireOpenToken;
  let assistant = hire.assistant;
  try {
    if (assistant === undefined) {
      const response = await fetch('/api/personal-assistant', {
        headers: { Accept: 'application/json' }
      });
      assistant = response.ok ? (await response.json())?.personal_assistant : null;
    }
  } catch (_) {
    assistant = null;
  }
  if (token !== agentHireOpenToken || !api.assistantAllowsHire(assistant)) return;

  if (!agentHireTabsBound) {
    api.bindTablist([els.hireTab, els.advancedTab], selectAgentCreateTab);
    agentHireTabsBound = true;
  }
  agentHireSavedTitle = els.title?.textContent || 'Create New Agent';
  els.tabs.hidden = false;
  els.panel.innerHTML = '<p class="form-helper">Loading roles…</p>';
  selectAgentCreateTab(els.hireTab);
  els.hireBtn.disabled = true;

  let catalog;
  try {
    catalog = await api.loadHireCatalog();
  } catch (error) {
    agentsLog.error('Could not load the role catalog for Hire', error);
    if (token === agentHireOpenToken) {
      els.panel.innerHTML =
        '<p class="form-helper" role="alert">Could not load the roles. Use Advanced, or close and try again.</p>';
    }
    return;
  }
  if (token !== agentHireOpenToken) return;
  agentHireCard = api.mountHireCard(els.panel, {
    catalog,
    prefill: hire.prefill || {},
    idPrefix: 'agentHire',
    takenNames: () =>
      typeof hire.takenNames === 'function' ? hire.takenNames() : knownAgents.map(getAgentName),
    takenCharacterIds: standaloneTakenCharacterIds,
    onChange: view => {
      els.hireBtn.disabled = view.busy;
      els.hireBtn.textContent = view.buttonLabel;
      if (view.busy) els.hireBtn.setAttribute('aria-busy', 'true');
      else els.hireBtn.removeAttribute('aria-busy');
    },
    onHired: result => {
      const message = api.hiredMessage(result);
      if (els.modal && typeof bootstrap !== 'undefined') {
        bootstrap.Modal.getOrCreateInstance(els.modal).hide();
      }
      if (typeof window.notifyToast === 'function') window.notifyToast(message, 'success');
      // The page that shows agents refreshes itself (the roster selects the
      // new one); the taken names and characters are this module's own.
      window.dispatchEvent(new CustomEvent('ori:agent-hired', { detail: { ...result, message } }));
      void loadKnownAgents();
    }
  });
  if (els.modal?.classList.contains('show')) agentHireCard.focus();
}

// Show add agent modal
function showAddAgentModal(options = {}) {
  void offerAgentHireTab(options.hire);
  pendingAgentCreationFlow = normalizeAgentCreationFlowOptions(options);
  systemModelPreferencePromise = null;
  cachedSystemModelPreference = null;
  const modalElement = document.getElementById('addAgentModal');
  if (!modalElement) {
    agentsLog.debug('addAgentModal not available on this page');
    return;
  }
  // The page's one instance: the Agents page opens this form in place of its
  // personal-assistant preset while the modal is already up, and a second
  // instance would show a second backdrop.
  const modal = bootstrap.Modal.getOrCreateInstance(modalElement);
  const agentNameInput = document.getElementById('agentName');
  const agentSystemPromptInput = document.getElementById('agentSystemPrompt');
  const agentModelInput = document.getElementById('agentModel');
  const agentTemperatureInput = document.getElementById('agentTemperature');
  const temperatureValueSpan = document.getElementById('temperatureValue');
  const agentAllowWebSearchInput = document.getElementById('agentAllowWebSearch');

  // Clear previous inputs
  if (agentNameInput) {
    agentNameInput.value = '';
  }
  if (agentSystemPromptInput) {
    agentSystemPromptInput.value = '';
  }
  if (agentModelInput) {
    // Models are already loaded on page init
    populateModelSelect(agentModelInput);
  }
  setAgentModelRecommendationMessage('');
  if (agentTemperatureInput) {
    agentTemperatureInput.value = '1.0';
    if (temperatureValueSpan) {
      temperatureValueSpan.textContent = '1.0';
    }
  }
  if (agentAllowWebSearchInput) {
    agentAllowWebSearchInput.checked = !options.folderManagerWorkspace;
  }
  const destination = document.getElementById('folderManagerDestination');
  if (destination) {
    destination.hidden = !options.folderManagerWorkspace;
    destination.textContent = options.folderManagerWorkspace
      ? `Create this agent and add it to ${options.folderManagerWorkspace}${options.folderLeadRole === 'manager' ? ' as Manager' : options.folderLeadRole ? ' as Project Lead' : ''}. No new workspace will be created.`
      : '';
  }
  const choice = document.getElementById('folderManagerLookChoice');
  const check = document.getElementById('folderManagerLookCheck');
  const submit = document.getElementById('createAgentBtn');
  if (choice && check && submit) {
    choice.hidden = !options.folderLookLink;
    // A workspace on an existing folder starts its first look once it has a
    // lead (link-folder-look PRD 5): the box starts ticked; unticking it hires
    // only, and Look around stays on the page.
    check.checked = Boolean(options.folderLookLink);
    check.onchange = () => {
      submit.textContent = check.checked ? 'Hire & look around' : 'Hire only';
    };
    if (options.folderManagerWorkspace) {
      submit.textContent = check.checked ? 'Hire & look around' : 'Hire only';
      modalElement.addEventListener(
        'hidden.bs.modal',
        () => {
          choice.hidden = true;
          submit.textContent = 'Create Agent';
        },
        { once: true }
      );
    }
  }
  resetBaseAutoConfigState();
  resetAgentCreationCapabilitySelections();
  setAgentCreationCapabilityLoadingState();
  updateAgentCreationCapabilityCopy();
  // A fresh form starts at the selected model's default level.
  updateAgentReasoningVisibility('');
  // The Profile block starts empty too, with a freshly staged appearance: a
  // file chosen and then cancelled last time must not survive into this open.
  resetStandaloneAgentProfile();
  mountStandaloneAgentAppearanceEditor();

  modal.show();
  void loadAgentCreationCapabilityCatalog();
  void applyPendingAgentCreationFlowToModal();

  // Focus on input after modal is shown
  setTimeout(() => {
    const hirePanel = document.getElementById('agentHirePanel');
    if (agentHireCard && hirePanel && !hirePanel.hidden) {
      agentHireCard.focus();
    } else if (agentNameInput) {
      agentNameInput.focus();
    }
  }, 500);
}

function normalizeAgentCreationFlowSelections(values) {
  const source = Array.isArray(values) ? values : [values];
  const seen = new Set();
  const normalized = [];

  source.forEach(value => {
    const name = String(value || '').trim();
    const key = normalizeAgentCapabilityName(name);
    if (!name || !key || seen.has(key)) return;
    seen.add(key);
    normalized.push(name);
  });

  return normalized;
}

function normalizeAgentCreationFlowOptions(options = {}) {
  return {
    folderLookLink: String(options?.folderLookLink || ''),
    // The only lead slot this flow fills is a Blank workspace's own manager.
    folderLeadRole: options.folderLeadRole === 'manager' ? options.folderLeadRole : '',
    seedName: String(options?.seedName || '').trim(),
    seedRole: String(options?.seedRole || '')
      .trim()
      .toLowerCase(),
    seedModel: String(options?.seedModel || '').trim(),
    seedProvider: String(options?.seedProvider || '').trim(),
    seedReasoningEffort: String(options?.seedReasoningEffort || '').trim(),
    seedSystemPrompt: String(options?.seedSystemPrompt || '').trim(),
    autoDescription: String(options?.autoDescription || '').trim(),
    preferAutoConfig: Boolean(options?.preferAutoConfig),
    workspaceId: String(options?.workspaceId || '').trim(),
    taskId: String(options?.taskId || '').trim(),
    assignTask: Boolean(options?.assignTask),
    suggestedMCPServers: normalizeAgentCreationFlowSelections(options?.suggestedMCPServers),
    suggestedSkills: normalizeAgentCreationFlowSelections(options?.suggestedSkills),
    // A page that keeps its own collection current (the Agents roster) takes
    // the created agent from here and is not reloaded. Every other caller
    // still gets the reload that shows the new agent.
    onCreated: typeof options?.onCreated === 'function' ? options.onCreated : null
  };
}

function clearPendingAgentCreationFlow() {
  pendingAgentCreationFlow = createDefaultAgentCreationFlowState();
}

async function applyPendingAgentCreationFlowToModal() {
  const options = pendingAgentCreationFlow;
  if (!options) return;

  const agentNameInput = document.getElementById('agentName');
  const agentModelInput = document.getElementById('agentModel');
  const agentReasoningInput = document.getElementById('agentReasoning');
  const descriptionTextarea = document.getElementById('baseAutoConfigDescription');
  const autoModeInput = document.getElementById('baseConfigModeAuto');
  const manualModeInput = document.getElementById('baseConfigModeManual');

  if (options.seedName && agentNameInput) {
    agentNameInput.value = options.seedName;
    standaloneAgentAppearanceEditor?.setAgentName(options.seedName);
  }

  // A flow that opened the modal for a specific role (a workspace manager
  // hire) creates the agent in that role: shown in the Role field, but not up
  // for change here. The suggested face follows it.
  const agentRoleInput = document.getElementById('agentRole');
  if (agentRoleInput && options.seedRole) {
    const offered = Array.from(agentRoleInput.options).some(
      option => option.value === options.seedRole
    );
    if (offered) agentRoleInput.value = options.seedRole;
    agentRoleInput.disabled = true;
    standaloneAgentAppearanceEditor?.setAgentRole(options.seedRole);
  }

  let systemPref = null;
  if (options.seedRole === 'orchestrator') {
    systemPref = await loadSystemModelPreference();
    if (pendingAgentCreationFlow !== options) return;
  }

  if (options.seedModel && agentModelInput) {
    selectModelOption(agentModelInput, options.seedProvider, options.seedModel);
    if (agentReasoningInput) updateAgentReasoningVisibility(options.seedReasoningEffort || '');
  } else if (
    options.seedRole === 'orchestrator' &&
    agentModelInput &&
    systemPref &&
    systemPref.configured &&
    systemPref.model
  ) {
    // No explicit seed model — the user's configured system model is the
    // right default for an orchestrator, matching the backend auto-config
    // override in validateAndSanitizeConfig.
    selectModelOption(agentModelInput, systemPref.provider, systemPref.model);
    if (agentReasoningInput) updateAgentReasoningVisibility(systemPref.reasoning_effort || '');
  }

  if (options.seedSystemPrompt) {
    const systemPromptInput = document.getElementById('agentSystemPrompt');
    if (systemPromptInput) {
      systemPromptInput.value = options.seedSystemPrompt;
    }
  }

  if (options.autoDescription && descriptionTextarea) {
    descriptionTextarea.value = options.autoDescription;
  }

  if (options.preferAutoConfig && options.autoDescription) {
    if (autoModeInput) autoModeInput.checked = true;
    if (manualModeInput) manualModeInput.checked = false;
    await checkBaseLLMAvailability();
    handleBaseConfigModeChange('auto');
    if (baseLLMAvailable) {
      await generateBaseAutoConfig();
    }
  }

  updateAgentReasoningVisibility();
}

function normalizeAgentCapabilityName(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function getAgentCreationCapabilityElements() {
  return {
    title: document.getElementById('agentCreateCapabilitiesTitle'),
    grid: document.getElementById('agentCreateCapabilitiesGrid'),
    mcpPanel: document.getElementById('agentCreateMCPPanel'),
    mcpList: document.getElementById('agentCreateMCPList'),
    skillsList: document.getElementById('agentCreateSkillsList'),
    mcpCount: document.getElementById('agentCreateMCPCount'),
    skillCount: document.getElementById('agentCreateSkillCount'),
    capabilitiesIntro: document.getElementById('agentCreateCapabilitiesIntro'),
    mcpSubtitle: document.getElementById('agentCreateMCPSubtitle'),
    capabilitiesNote: document.getElementById('agentCreateCapabilitiesNote')
  };
}

function isAgentCreationMCPSelectionEnabled() {
  return Boolean(String(pendingAgentCreationFlow?.workspaceId || '').trim());
}

function updateAgentCreationCapabilityCopy() {
  const { title, grid, mcpPanel, capabilitiesIntro, mcpSubtitle, capabilitiesNote } =
    getAgentCreationCapabilityElements();
  const hasWorkspace = isAgentCreationMCPSelectionEnabled();

  // When creating from a workspace context, hide the entire MCP/Skills section.
  // MCP connectors and skills are managed from the workspace detail panels instead.
  const section = document.getElementById('agentCreateCapabilitiesSection');
  if (section) {
    section.hidden = hasWorkspace;
  }
  if (hasWorkspace) return;

  // Standalone agent creation (no workspace) — show skills only
  if (title) {
    title.textContent = 'Review Skills';
  }

  if (mcpPanel) {
    mcpPanel.hidden = true;
  }

  if (grid) {
    grid.classList.add('is-single-column');
  }

  if (capabilitiesIntro) {
    capabilitiesIntro.textContent =
      'Optional. Skills attach to the agent here. If a skill needs MCP connectors, you will bind them after adding the agent to a workspace.';
  }

  if (mcpSubtitle) {
    mcpSubtitle.textContent = 'Global connectors shown for reference until a workspace is selected';
  }

  if (capabilitiesNote) {
    capabilitiesNote.textContent =
      'Skills with scripts are trusted for this agent when selected. MCP connector access is configured later from the target workspace.';
  }
}

function buildAgentCreationCommandSummary(server) {
  const pieces = [server?.command, ...(Array.isArray(server?.args) ? server.args.slice(0, 3) : [])]
    .map(piece => String(piece || '').trim())
    .filter(Boolean);

  return pieces.length > 0 ? pieces.join(' ') : 'Configured MCP server';
}

function resetAgentCreationCapabilitySelections() {
  agentCreationCapabilityState.selectedMCPServers = new Set();
  agentCreationCapabilityState.selectedSkills = new Set();
  agentCreationCapabilityState.errors = { mcp: '', skills: '' };
}

function applyPendingAgentCreationCapabilitySuggestions() {
  const flow = pendingAgentCreationFlow || createDefaultAgentCreationFlowState();
  const suggestedMCPServers = normalizeAgentCreationFlowSelections(flow.suggestedMCPServers);
  const suggestedSkills = normalizeAgentCreationFlowSelections(flow.suggestedSkills);
  if (suggestedMCPServers.length === 0 && suggestedSkills.length === 0) {
    return;
  }

  const availableMCPKeys = new Set(
    agentCreationCapabilityState.mcpServers.map(server =>
      normalizeAgentCapabilityName(server?.name)
    )
  );
  suggestedMCPServers.forEach(serverName => {
    const key = normalizeAgentCapabilityName(serverName);
    if (key && availableMCPKeys.has(key)) {
      agentCreationCapabilityState.selectedMCPServers.add(key);
    }
  });

  const skillByKey = new Map(
    agentCreationCapabilityState.skills.map(skill => [
      normalizeAgentCapabilityName(skill?.name),
      skill
    ])
  );
  suggestedSkills.forEach(skillName => {
    const key = normalizeAgentCapabilityName(skillName);
    const skill = skillByKey.get(key);
    if (!key || !skill) return;

    const validationErrors = Array.isArray(skill.validationErrors) ? skill.validationErrors : [];
    if (validationErrors.length > 0) return;

    const requiredMCPServers = Array.isArray(skill.requiredMCPServers)
      ? skill.requiredMCPServers
      : [];
    const missingMCPServers = requiredMCPServers.filter(
      serverName => !availableMCPKeys.has(normalizeAgentCapabilityName(serverName))
    );
    if (missingMCPServers.length > 0) return;

    agentCreationCapabilityState.selectedSkills.add(key);
  });
}

function getRequiredAgentCreationMCPServerKeys() {
  const required = new Set();
  const skillIndex = new Map(
    agentCreationCapabilityState.skills.map(skill => [
      normalizeAgentCapabilityName(skill?.name),
      skill
    ])
  );

  agentCreationCapabilityState.selectedSkills.forEach(skillKey => {
    const skill = skillIndex.get(skillKey);
    if (!skill || !Array.isArray(skill.requiredMCPServers)) return;
    skill.requiredMCPServers.forEach(serverName => {
      const normalized = normalizeAgentCapabilityName(serverName);
      if (normalized) required.add(normalized);
    });
  });

  return required;
}

function getSelectedAgentCreationMCPServers() {
  const serverNameByKey = new Map(
    agentCreationCapabilityState.mcpServers.map(server => [
      normalizeAgentCapabilityName(server?.name),
      server?.name
    ])
  );
  const selected = new Set([
    ...agentCreationCapabilityState.selectedMCPServers,
    ...getRequiredAgentCreationMCPServerKeys()
  ]);

  return Array.from(selected)
    .map(key => serverNameByKey.get(key))
    .filter(Boolean);
}

function getSelectedAgentCreationSkills() {
  return agentCreationCapabilityState.skills.filter(skill =>
    agentCreationCapabilityState.selectedSkills.has(normalizeAgentCapabilityName(skill?.name))
  );
}

function renderAgentCreationCapabilityCounts() {
  const { mcpCount, skillCount } = getAgentCreationCapabilityElements();
  const availableMCPCount = Array.isArray(agentCreationCapabilityState.mcpServers)
    ? agentCreationCapabilityState.mcpServers.length
    : 0;
  const requiredMCPCount = getRequiredAgentCreationMCPServerKeys().size;
  const suggestedMCPCount = agentCreationCapabilityState.selectedMCPServers.size;
  const selectedSkillCount = getSelectedAgentCreationSkills().length;

  if (mcpCount) {
    if (requiredMCPCount > 0) {
      mcpCount.textContent = `${requiredMCPCount} required`;
    } else if (suggestedMCPCount > 0) {
      mcpCount.textContent = `${suggestedMCPCount} suggested`;
    } else {
      mcpCount.textContent = `${availableMCPCount} available`;
    }
  }
  if (skillCount) {
    skillCount.textContent = `${selectedSkillCount} selected`;
  }
}

function setAgentCreationCapabilityLoadingState() {
  const { mcpList, skillsList } = getAgentCreationCapabilityElements();
  if (mcpList) {
    mcpList.innerHTML = '<div class="agent-create-capability-empty">Loading MCP servers...</div>';
  }
  if (skillsList) {
    skillsList.innerHTML = '<div class="agent-create-capability-empty">Loading skills...</div>';
  }
  renderAgentCreationCapabilityCounts();
}

function renderAgentCreationMCPServers() {
  const { mcpList } = getAgentCreationCapabilityElements();
  if (!mcpList) return;

  const errorMessage = agentCreationCapabilityState.errors.mcp;
  if (errorMessage) {
    mcpList.innerHTML = `<div class="agent-create-capability-empty is-error">${escapeHtml(errorMessage)}</div>`;
    renderAgentCreationCapabilityCounts();
    return;
  }

  const servers = Array.isArray(agentCreationCapabilityState.mcpServers)
    ? agentCreationCapabilityState.mcpServers
    : [];
  const requiredKeys = getRequiredAgentCreationMCPServerKeys();
  const selectionEnabled = isAgentCreationMCPSelectionEnabled();

  if (servers.length === 0) {
    mcpList.innerHTML = `
      <div class="agent-create-capability-empty">
        No global MCP servers are configured yet.
        <a href="/mcp">Open MCP Servers</a>
      </div>
    `;
    renderAgentCreationCapabilityCounts();
    return;
  }

  mcpList.innerHTML = servers
    .map(server => {
      const name = String(server?.name || '').trim();
      const normalizedName = normalizeAgentCapabilityName(name);
      const isRequired = requiredKeys.has(normalizedName);
      const isSuggested = agentCreationCapabilityState.selectedMCPServers.has(normalizedName);
      const isHighlighted = isRequired || isSuggested;
      const commandSummary = buildAgentCreationCommandSummary(server);
      const toolCount = Number.isFinite(server?.toolCount) ? server.toolCount : 0;
      const status = String(server?.status || 'configured').trim() || 'configured';
      const statusClass =
        status === 'running'
          ? 'is-success'
          : status === 'starting' || status === 'restarting'
            ? 'is-warning'
            : 'is-muted';
      const wrapperTag = selectionEnabled ? 'label' : 'div';
      const selectionInput = selectionEnabled
        ? `
        <input type="checkbox"
               value="${escapeHtml(name)}"
               data-agent-create-mcp="true"
               ${isHighlighted ? 'checked' : ''}
               ${isRequired ? 'disabled' : ''}>
      `
        : '';
      const availabilityTag = selectionEnabled
        ? '<span class="agent-create-capability-tag is-required">bind on create</span>'
        : '<span class="agent-create-capability-tag is-muted">bind from a workspace</span>';

      return `
      <${wrapperTag} class="agent-create-capability-card${isHighlighted ? ' is-selected' : ''}${isRequired ? ' is-locked' : ''}${selectionEnabled ? '' : ' is-readonly'}">
        ${selectionInput}
        <span class="agent-create-capability-copy">
          <span class="agent-create-capability-title-row">
            <span class="agent-create-capability-title">${escapeHtml(name)}</span>
            <span class="agent-create-capability-pills">
              <span class="agent-create-capability-pill ${statusClass}">${escapeHtml(status)}</span>
              ${toolCount > 0 ? `<span class="agent-create-capability-pill is-muted">${toolCount} tool${toolCount === 1 ? '' : 's'}</span>` : ''}
            </span>
          </span>
          <span class="agent-create-capability-description">${escapeHtml(commandSummary)}</span>
          <span class="agent-create-capability-tags">
            <span class="agent-create-capability-tag is-muted">${escapeHtml(server?.transport || 'stdio')}</span>
            <span class="agent-create-capability-tag is-muted">global</span>
            ${availabilityTag}
            ${isRequired ? '<span class="agent-create-capability-tag is-required">required by selected skill</span>' : ''}
            ${!isRequired && isSuggested ? '<span class="agent-create-capability-tag is-required">suggested</span>' : ''}
          </span>
        </span>
      </${wrapperTag}>
    `;
    })
    .join('');

  if (selectionEnabled) {
    mcpList.querySelectorAll('input[data-agent-create-mcp]').forEach(checkbox => {
      checkbox.addEventListener('change', () => {
        const normalizedName = normalizeAgentCapabilityName(checkbox.value);
        if (!normalizedName) return;

        if (checkbox.checked) {
          agentCreationCapabilityState.selectedMCPServers.add(normalizedName);
        } else {
          agentCreationCapabilityState.selectedMCPServers.delete(normalizedName);
        }

        renderAgentCreationMCPServers();
      });
    });
  }

  renderAgentCreationCapabilityCounts();
}

function renderAgentCreationSkills() {
  const { skillsList } = getAgentCreationCapabilityElements();
  if (!skillsList) return;

  const errorMessage = agentCreationCapabilityState.errors.skills;
  if (errorMessage) {
    skillsList.innerHTML = `<div class="agent-create-capability-empty is-error">${escapeHtml(errorMessage)}</div>`;
    renderAgentCreationCapabilityCounts();
    return;
  }

  const skills = Array.isArray(agentCreationCapabilityState.skills)
    ? agentCreationCapabilityState.skills
    : [];
  const availableMCPServerKeys = new Set(
    agentCreationCapabilityState.mcpServers.map(server =>
      normalizeAgentCapabilityName(server?.name)
    )
  );
  const selectionEnabled = isAgentCreationMCPSelectionEnabled();

  if (skills.length === 0) {
    skillsList.innerHTML = `
      <div class="agent-create-capability-empty">
        No reusable skills are available yet.
        <a href="/skills">Open Skills</a>
      </div>
    `;
    renderAgentCreationCapabilityCounts();
    return;
  }

  skillsList.innerHTML = skills
    .map(skill => {
      const name = String(skill?.name || '').trim();
      const normalizedName = normalizeAgentCapabilityName(name);
      const validationErrors = Array.isArray(skill?.validationErrors) ? skill.validationErrors : [];
      const requiredMCPServers = Array.isArray(skill?.requiredMCPServers)
        ? skill.requiredMCPServers.filter(Boolean)
        : [];
      const missingMCPServers = requiredMCPServers.filter(
        serverName => !availableMCPServerKeys.has(normalizeAgentCapabilityName(serverName))
      );
      const hasBlockingIssue = validationErrors.length > 0 || missingMCPServers.length > 0;
      const isSelected = agentCreationCapabilityState.selectedSkills.has(normalizedName);
      const description = String(skill?.description || '').trim() || 'No description provided.';

      return `
      <label class="agent-create-capability-card${isSelected ? ' is-selected' : ''}">
        <input type="checkbox"
               value="${escapeHtml(name)}"
               data-agent-create-skill="true"
               ${isSelected ? 'checked' : ''}
               ${hasBlockingIssue ? 'disabled' : ''}>
        <span class="agent-create-capability-copy">
          <span class="agent-create-capability-title-row">
            <span class="agent-create-capability-title">${escapeHtml(name)}</span>
            <span class="agent-create-capability-pills">
              <span class="agent-create-capability-pill is-source">${escapeHtml(skill?.source || 'repo')}</span>
              ${skill?.hasScripts ? '<span class="agent-create-capability-pill is-script">scripted</span>' : ''}
              ${hasBlockingIssue ? '<span class="agent-create-capability-pill is-danger">unavailable</span>' : ''}
            </span>
          </span>
          <span class="agent-create-capability-description">${escapeHtml(description)}</span>
          ${
            requiredMCPServers.length > 0
              ? `
            <span class="agent-create-capability-tags">
              ${requiredMCPServers
                .map(serverName => {
                  const missing = missingMCPServers.includes(serverName);
                  return `<span class="agent-create-capability-tag ${missing ? 'is-danger' : 'is-required'}">${escapeHtml(serverName)}</span>`;
                })
                .join('')}
            </span>
          `
              : ''
          }
          ${requiredMCPServers.length > 0 && !selectionEnabled ? '<span class="agent-create-capability-meta">Bind these connectors after adding the agent to a workspace.</span>' : ''}
          ${validationErrors.length > 0 ? `<span class="agent-create-capability-meta">${escapeHtml(validationErrors.join('; '))}</span>` : ''}
          ${missingMCPServers.length > 0 ? `<span class="agent-create-capability-meta">Missing MCP servers: ${escapeHtml(missingMCPServers.join(', '))}</span>` : ''}
        </span>
      </label>
    `;
    })
    .join('');

  skillsList.querySelectorAll('input[data-agent-create-skill]').forEach(checkbox => {
    checkbox.addEventListener('change', () => {
      const normalizedName = normalizeAgentCapabilityName(checkbox.value);
      if (!normalizedName) return;

      if (checkbox.checked) {
        agentCreationCapabilityState.selectedSkills.add(normalizedName);
      } else {
        agentCreationCapabilityState.selectedSkills.delete(normalizedName);
      }

      renderAgentCreationSkills();
      renderAgentCreationMCPServers();
    });
  });

  renderAgentCreationCapabilityCounts();
}

async function loadAgentCreationCapabilityCatalog() {
  const currentLoadToken = ++agentCreationCapabilityState.loadingToken;
  agentCreationCapabilityState.errors = { mcp: '', skills: '' };

  const [mcpResult, skillsResult] = await Promise.allSettled([
    fetch('/api/mcp/servers'),
    fetch(`/api/skills?agent=${encodeURIComponent(AGENT_CREATION_SKILL_CATALOG_AGENT)}`)
  ]);

  if (currentLoadToken !== agentCreationCapabilityState.loadingToken) {
    return;
  }

  if (mcpResult.status === 'fulfilled') {
    const response = mcpResult.value;
    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      const stats = data?.stats && typeof data.stats === 'object' ? data.stats : {};
      const servers = Array.isArray(data?.servers) ? data.servers : [];
      agentCreationCapabilityState.mcpServers = servers
        .filter(server => !isWorkspaceGeneratedMCPServer(server))
        .map(server => {
          const name = String(server?.name || '').trim();
          if (!name) return null;
          const stat = stats[name] || {};
          const toolCount = Number(stat?.tool_count ?? stat?.toolCount ?? 0);
          return {
            name,
            command: server?.command || '',
            args: Array.isArray(server?.args) ? server.args : [],
            transport: server?.transport || 'stdio',
            status: stat?.status || (server?.enabled === false ? 'disabled' : 'configured'),
            toolCount
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    } else {
      agentCreationCapabilityState.mcpServers = [];
      agentCreationCapabilityState.errors.mcp = 'Failed to load MCP servers.';
    }
  } else {
    agentCreationCapabilityState.mcpServers = [];
    agentCreationCapabilityState.errors.mcp = 'Failed to load MCP servers.';
  }

  if (skillsResult.status === 'fulfilled') {
    const response = skillsResult.value;
    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      const skills = Array.isArray(data?.skills) ? data.skills : [];
      agentCreationCapabilityState.skills = skills
        .map(skill => {
          const name = String(skill?.name || '').trim();
          if (!name) return null;
          return {
            name,
            description: skill?.description || '',
            source: skill?.source || 'repo',
            hasScripts: Boolean(skill?.has_scripts),
            requiredMCPServers: Array.isArray(skill?.required_mcp_servers)
              ? skill.required_mcp_servers
              : [],
            validationErrors: Array.isArray(skill?.validation_errors) ? skill.validation_errors : []
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    } else {
      const data = await response.json().catch(() => ({}));
      agentCreationCapabilityState.skills = [];
      agentCreationCapabilityState.errors.skills = data?.error || 'Failed to load skills.';
    }
  } else {
    agentCreationCapabilityState.skills = [];
    agentCreationCapabilityState.errors.skills = 'Failed to load skills.';
  }

  applyPendingAgentCreationCapabilitySuggestions();
  renderAgentCreationSkills();
  renderAgentCreationMCPServers();
}

async function applyAgentCreationCapabilities(agentName) {
  const selectedSkills = getSelectedAgentCreationSkills();
  const summary = {
    skillsEnabled: 0,
    scriptedSkillsTrusted: 0,
    failures: []
  };

  await Promise.all(
    selectedSkills.map(async skill => {
      try {
        await API.post(`/api/skills/${encodeURIComponent(skill.name)}/enable`, {
          agent: agentName,
          enabled: true
        });
        summary.skillsEnabled += 1;
      } catch (error) {
        summary.failures.push(`Skill ${skill.name}: ${error.message || 'failed to enable'}`);
        return;
      }

      if (skill.hasScripts) {
        try {
          await API.post(`/api/skills/${encodeURIComponent(skill.name)}/trust`, {
            agent: agentName,
            trusted: true
          });
          summary.scriptedSkillsTrusted += 1;
        } catch (error) {
          summary.failures.push(`Skill ${skill.name}: ${error.message || 'failed to trust'}`);
        }
      }
    })
  );

  return summary;
}

function describeAgentCreationCapabilities(summary) {
  const parts = [];
  if (summary.skillsEnabled > 0) {
    parts.push(`${summary.skillsEnabled} skill${summary.skillsEnabled === 1 ? '' : 's'}`);
  }
  if (summary.scriptedSkillsTrusted > 0) {
    parts.push(
      `${summary.scriptedSkillsTrusted} scripted trust${summary.scriptedSkillsTrusted === 1 ? '' : 's'}`
    );
  }

  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function findAgentCreationWorkspaceBindingByServerName(workspaceData, serverName) {
  if (!workspaceData || !serverName) return null;

  const target = normalizeAgentCapabilityName(serverName);
  const bindings = Array.isArray(workspaceData.mcp_bindings) ? workspaceData.mcp_bindings : [];
  return (
    bindings.find(binding => normalizeAgentCapabilityName(binding?.server_name) === target) || null
  );
}

function getAgentCreationWorkspaceAccessEntry(workspaceData, agentInstanceId) {
  if (!workspaceData || !agentInstanceId) return null;

  const target = String(agentInstanceId || '').trim();
  const entries = Array.isArray(workspaceData.agent_mcp_access)
    ? workspaceData.agent_mcp_access
    : [];
  return entries.find(entry => String(entry?.agent_instance_id || '').trim() === target) || null;
}

function upsertAgentCreationWorkspaceBinding(workspaceData, nextBinding) {
  if (!workspaceData || !nextBinding) return;

  const bindings = Array.isArray(workspaceData.mcp_bindings)
    ? workspaceData.mcp_bindings.slice()
    : [];
  const bindingId = String(nextBinding.id || '').trim();
  const existingIndex = bindings.findIndex(
    binding => String(binding?.id || '').trim() === bindingId
  );
  if (existingIndex >= 0) {
    bindings[existingIndex] = nextBinding;
  } else {
    bindings.push(nextBinding);
  }
  workspaceData.mcp_bindings = bindings;
}

function upsertAgentCreationWorkspaceAccessEntry(workspaceData, nextEntry) {
  if (!workspaceData || !nextEntry) return;

  const entries = Array.isArray(workspaceData.agent_mcp_access)
    ? workspaceData.agent_mcp_access.slice()
    : [];
  const agentInstanceId = String(nextEntry.agent_instance_id || '').trim();
  const existingIndex = entries.findIndex(
    entry => String(entry?.agent_instance_id || '').trim() === agentInstanceId
  );
  if (existingIndex >= 0) {
    entries[existingIndex] = nextEntry;
  } else {
    entries.push(nextEntry);
  }
  workspaceData.agent_mcp_access = entries;
}

function mergeAgentCreationBindingIDs(values = []) {
  return Array.from(new Set(values.map(value => String(value || '').trim()).filter(Boolean)));
}

async function bindAgentCreationMCPServersForWorkspace(
  workspaceId,
  agentInstanceId,
  serverNames,
  workspaceData
) {
  const normalizedWorkspaceId = String(workspaceId || '').trim();
  const normalizedAgentInstanceId = String(agentInstanceId || '').trim();
  const dedupedServerNames = Array.from(
    new Set(
      (Array.isArray(serverNames) ? serverNames : [])
        .map(value => String(value || '').trim())
        .filter(Boolean)
    )
  );
  const summary = {
    connectorsReady: 0,
    failures: []
  };

  if (!normalizedWorkspaceId || !normalizedAgentInstanceId || dedupedServerNames.length === 0) {
    return summary;
  }

  const localWorkspaceData =
    workspaceData && typeof workspaceData === 'object'
      ? workspaceData
      : { mcp_bindings: [], agent_mcp_access: [] };

  if (!Array.isArray(localWorkspaceData.mcp_bindings)) {
    localWorkspaceData.mcp_bindings = [];
  }
  if (!Array.isArray(localWorkspaceData.agent_mcp_access)) {
    localWorkspaceData.agent_mcp_access = [];
  }

  for (const serverName of dedupedServerNames) {
    let binding = findAgentCreationWorkspaceBindingByServerName(localWorkspaceData, serverName);

    try {
      if (!binding) {
        const created = await API.post(
          `/api/workspaces/${encodeURIComponent(normalizedWorkspaceId)}/mcp-bindings`,
          {
            server_name: serverName,
            enabled: true
          }
        );
        binding = created?.binding || {
          id: '',
          server_name: serverName,
          enabled: true
        };
      } else if (binding.enabled === false) {
        const updated = await API.put(
          `/api/workspaces/${encodeURIComponent(normalizedWorkspaceId)}/mcp-bindings/${encodeURIComponent(binding.id)}`,
          { enabled: true }
        );
        binding = updated?.binding || { ...binding, enabled: true };
      }
    } catch (error) {
      summary.failures.push(`MCP ${serverName}: ${error.message || 'failed to bind in workspace'}`);
      continue;
    }

    upsertAgentCreationWorkspaceBinding(localWorkspaceData, binding);

    const bindingId = String(binding?.id || '').trim();
    if (!bindingId) {
      summary.failures.push(`MCP ${serverName}: missing workspace binding identifier`);
      continue;
    }

    const accessEntry = getAgentCreationWorkspaceAccessEntry(
      localWorkspaceData,
      normalizedAgentInstanceId
    );
    const nextBindingIDs = mergeAgentCreationBindingIDs([
      ...(Array.isArray(accessEntry?.enabled_binding_ids) ? accessEntry.enabled_binding_ids : []),
      bindingId
    ]);

    try {
      await API.put(
        `/api/workspaces/${encodeURIComponent(normalizedWorkspaceId)}/agent-mcp-access/${encodeURIComponent(normalizedAgentInstanceId)}`,
        { enabled_binding_ids: nextBindingIDs }
      );
      upsertAgentCreationWorkspaceAccessEntry(localWorkspaceData, {
        ...(accessEntry || {}),
        agent_instance_id: normalizedAgentInstanceId,
        enabled_binding_ids: nextBindingIDs
      });
      summary.connectorsReady += 1;
    } catch (error) {
      summary.failures.push(
        `MCP ${serverName}: ${error.message || 'failed to update agent access'}`
      );
    }
  }

  return summary;
}

async function applyPendingAgentCreationFollowUp(agentName, flow = pendingAgentCreationFlow) {
  const summary = {
    workspaceAdded: false,
    workspaceMCPReady: 0,
    taskAssigned: false,
    failures: []
  };

  if (!flow || (!flow.workspaceId && !flow.taskId)) {
    return summary;
  }

  let workspaceAgentInstanceId = '';
  let workspaceData = null;

  if (flow.workspaceId) {
    try {
      const url = `/api/workspaces/${encodeURIComponent(flow.workspaceId)}`;
      let result;
      if (flow.folderLeadRole) {
        // One binding adds membership and fills the reviewed role. Never fall
        // back to a loose attachment if another tab filled the vacancy.
        await API.put(`${url}/roles/${encodeURIComponent(flow.folderLeadRole)}`, {
          mode: 'assign',
          name: agentName
        });
        summary.workspaceAdded = true;
        if (getSelectedAgentCreationMCPServers().length) {
          const workspace = await API.get(url);
          result = {
            workspace,
            agent_instance: workspace?.agent_instances?.find(
              instance => instance.name === agentName
            )
          };
        }
      } else {
        result = await API.post(`${url}/agents`, { agent_name: agentName });
      }
      summary.workspaceAdded = true;
      workspaceAgentInstanceId = String(result?.agent_instance?.id || '').trim();
      workspaceData =
        result?.workspace && typeof result.workspace === 'object'
          ? {
              ...result.workspace,
              mcp_bindings: Array.isArray(result.workspace.mcp_bindings)
                ? result.workspace.mcp_bindings
                : [],
              agent_mcp_access: Array.isArray(result.workspace.agent_mcp_access)
                ? result.workspace.agent_mcp_access
                : []
            }
          : { mcp_bindings: [], agent_mcp_access: [] };
      if (window.EventBus) {
        EventBus.emit('workspace:agents:updated', { workspaceId: flow.workspaceId, agentName });
      }
    } catch (error) {
      summary.failures.push(`workspace add: ${error.message || 'failed'}`);
    }
  }

  if (flow.workspaceId && summary.workspaceAdded && getSelectedAgentCreationMCPServers().length) {
    if (!workspaceAgentInstanceId) {
      summary.failures.push('MCP binding: missing workspace agent instance');
    } else {
      const mcpBindingSummary = await bindAgentCreationMCPServersForWorkspace(
        flow.workspaceId,
        workspaceAgentInstanceId,
        getSelectedAgentCreationMCPServers(),
        workspaceData
      );
      summary.workspaceMCPReady = mcpBindingSummary.connectorsReady;
      if (mcpBindingSummary.failures.length > 0) {
        summary.failures.push(...mcpBindingSummary.failures);
      }
    }
  }

  if (flow.taskId && flow.assignTask && (!flow.workspaceId || summary.workspaceAdded)) {
    try {
      await API.put(`/api/orchestration/tasks/${encodeURIComponent(flow.taskId)}`, {
        to: agentName
      });
      summary.taskAssigned = true;
      if (window.EventBus) {
        EventBus.emit('task:updated', { workspaceId: flow.workspaceId, taskId: flow.taskId });
      }
    } catch (error) {
      summary.failures.push(`ticket assignment: ${error.message || 'failed'}`);
    }
  }

  return summary;
}

function describeAgentCreationFollowUp(summary) {
  const parts = [];
  if (summary.workspaceAdded) {
    parts.push('added to the workspace');
  }
  if (summary.workspaceMCPReady > 0) {
    parts.push(
      `${summary.workspaceMCPReady} MCP connector${summary.workspaceMCPReady === 1 ? '' : 's'} ready in the workspace`
    );
  }
  if (summary.taskAssigned) {
    parts.push('assigned to the ticket');
  }
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// Create new agent
async function createNewAgent() {
  // In workspace-draft mode sessions.js owns this modal's submit and stages the
  // values for the final atomic workspace request. This backstop ensures a
  // listener-order regression can never persist an agent early. The Agents
  // page's personal-assistant preset hires through its own button; an Enter in
  // one of its fields must not create an ordinary agent instead.
  const pageOwnedMode = document.getElementById('addAgentModal')?.dataset.agentCreateMode;
  if (pageOwnedMode === 'workspace-draft' || pageOwnedMode === 'assistant-hire') {
    return;
  }
  const sharedForm = ensureStandaloneAgentCreateForm();
  const agentNameInput = document.getElementById('agentName');
  const agentSystemPromptInput = document.getElementById('agentSystemPrompt');
  const agentReasoningInput = document.getElementById('agentReasoning');
  const agentTemperatureInput = document.getElementById('agentTemperature');
  const agentAllowWebSearchInput = document.getElementById('agentAllowWebSearch');
  const createBtn = document.getElementById('createAgentBtn');

  if (!sharedForm || !agentNameInput || !createBtn) return;

  const extracted = sharedForm.extract();
  if (!extracted.valid) {
    const firstField = Object.keys(extracted.errors)[0] || 'name';
    if (window.Toast) {
      Toast.warning(extracted.errors[firstField], { title: 'Check Agent Setup' });
    }
    sharedForm.focus(firstField);
    return;
  }
  const formValues = extracted.values;
  const agentName = formValues.name;
  // Taken now: hiding the modal below clears the pending flow before the
  // success path reaches it.
  const reviewedFlow = pendingAgentCreationFlow;
  const onCreated = reviewedFlow.onCreated;
  const lookLink =
    document.getElementById('folderManagerLookCheck')?.checked && reviewedFlow.folderLookLink;
  let lookUnverified = false;

  // Set loading state
  const originalText = createBtn.textContent;
  createBtn.disabled = true;
  createBtn.innerHTML =
    '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Creating...';

  try {
    const requestBody = { name: agentName };
    requestBody.allow_web_search = agentAllowWebSearchInput
      ? Boolean(agentAllowWebSearchInput.checked)
      : true;

    // A flow that opened this modal for a specific role (e.g. a workspace
    // manager hire) creates the agent in that role; otherwise the Role field
    // decides, defaulting to Unspecialized like the Agents page.
    requestBody.role = pendingAgentCreationFlow.seedRole || formValues.role || 'general';

    const profile = readStandaloneAgentProfile();
    if (profile.description) {
      requestBody.description = profile.description;
    }
    if (profile.tags.length > 0) {
      requestBody.tags = profile.tags;
    }
    if (profile.favorite) {
      requestBody.favorite = true;
    }

    // Appearance travels in the create itself, so a chosen source is never
    // lost between creating the agent and opening it (FR-45). An upload is
    // the exception: the file needs an agent to belong to, so it is a second
    // call once the create has succeeded (FR-46).
    const pendingAppearanceFile = standaloneAgentAppearanceEditor?.pendingFile() || null;
    if (standaloneAgentAppearanceEditor) {
      requestBody.appearance = standaloneAgentAppearanceEditor.createRequest();
    }

    // Add model if provided
    if (formValues.model) {
      requestBody.model = formValues.model;
      if (formValues.provider) {
        requestBody.llm_provider = formValues.provider;
      }
      // The form returns a level only for a model that takes one.
      if (formValues.reasoningEffort) {
        requestBody.reasoning_effort = formValues.reasoningEffort;
      }
    }

    // Add temperature if provided
    if (agentTemperatureInput && agentTemperatureInput.value) {
      requestBody.temperature = parseFloat(agentTemperatureInput.value);
    }

    // Add system prompt if provided
    if (formValues.systemPrompt) {
      requestBody.system_prompt = formValues.systemPrompt;
    }

    await API.post('/api/agents', requestBody);

    let appearanceSummary = { imageUploaded: false, failures: [] };
    if (pendingAppearanceFile) {
      createBtn.innerHTML =
        '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Uploading image...';
      appearanceSummary = await uploadStandaloneAgentAppearance(agentName, pendingAppearanceFile);
    }

    const capabilitySelections = {
      mcpServers: getSelectedAgentCreationMCPServers(),
      skills: getSelectedAgentCreationSkills()
    };
    let capabilitySummary = {
      skillsEnabled: 0,
      scriptedSkillsTrusted: 0,
      failures: []
    };

    if (capabilitySelections.skills.length > 0) {
      createBtn.innerHTML =
        '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Configuring...';
      capabilitySummary = await applyAgentCreationCapabilities(agentName);
    }

    let followUpSummary = {
      workspaceAdded: false,
      taskAssigned: false,
      failures: []
    };
    if (reviewedFlow.workspaceId || reviewedFlow.taskId) {
      createBtn.innerHTML =
        '<span class="spinner-border spinner-border-sm me-2" role="status"></span>Linking...';
      followUpSummary = await applyPendingAgentCreationFollowUp(agentName, reviewedFlow);
      if (lookLink && followUpSummary.workspaceAdded) {
        try {
          await API.post(
            `/api/workspaces/${encodeURIComponent(reviewedFlow.workspaceId)}/folder-manager-look`,
            { link: lookLink, agent: agentName, brief: formValues.systemPrompt }
          );
        } catch {
          lookUnverified = true;
        }
      }
    }

    // Success - close modal and refresh agent list
    const modal = bootstrap.Modal.getInstance(document.getElementById('addAgentModal'));
    if (modal) {
      modal.hide();
    }

    // Clear form
    agentNameInput.value = '';
    if (agentSystemPromptInput) {
      agentSystemPromptInput.value = '';
    }
    if (agentTemperatureInput) {
      agentTemperatureInput.value = '1.0';
    }
    if (agentAllowWebSearchInput) {
      agentAllowWebSearchInput.checked = true;
    }
    resetBaseAutoConfigState();
    resetAgentCreationCapabilitySelections();
    clearPendingAgentCreationFlow();
    if (agentReasoningInput) updateAgentReasoningVisibility('');
    resetStandaloneAgentProfile();
    destroyStandaloneAgentAppearanceEditor();

    // Show success message
    agentsLog.info('Agent created successfully', {
      agent: agentName,
      appearance: appearanceSummary,
      capabilities: capabilitySummary,
      followUp: followUpSummary
    });
    const failures = [
      ...appearanceSummary.failures,
      ...capabilitySummary.failures,
      ...followUpSummary.failures
    ];
    if (window.Toast) {
      const capabilityDetails = describeAgentCreationCapabilities(capabilitySummary);
      const followUpDetails = describeAgentCreationFollowUp(followUpSummary);
      const detailParts = [
        appearanceSummary.imageUploaded ? 'its image uploaded' : '',
        capabilityDetails,
        followUpDetails
      ].filter(Boolean);
      const detailText = detailParts.length > 0 ? ` with ${detailParts.join(' and ')}` : '';
      if (failures.length > 0) {
        Toast.warning(
          `Agent "${agentName}" created${detailText}, but ${failures.length} follow-up update${failures.length === 1 ? '' : 's'} failed.`
        );
      } else {
        Toast.success(`Agent "${agentName}" created successfully${detailText}.`);
      }
    }
    if (failures.length > 0) {
      agentsLog.warn('Agent created with follow-up warnings', {
        agent: agentName,
        failures
      });
    }

    // Emit event for other modules
    EventBus.emit('agent:created', { name: agentName, role: requestBody.role });

    // The opener that asked for the result shows the new agent itself.
    if (lookUnverified) {
      window.Toast?.warning(
        `Added ${agentName}, but the first look is not verified. Check Folder first look in the workspace; do not hire again.`
      );
      window.dispatchEvent(new Event('ori:refresh-folder-look'));
      return;
    }
    if (onCreated) {
      onCreated({ name: agentName, role: requestBody.role });
      return;
    }

    // Force page reload to ensure UI updates
    agentsLog.debug('Reloading page to show new agent...');
    window.location.reload();
  } catch (error) {
    agentsLog.error('Error creating agent', error);
    if (window.Toast) {
      Toast.error(`Failed to create agent: ${error.message}`);
    }
  } finally {
    // Reset button state
    createBtn.disabled = false;
    // A closed folder-specific form must not leak its submit label into a
    // later ordinary Agent form. Keep the choice on validation/write errors.
    createBtn.textContent =
      pendingAgentCreationFlow === reviewedFlow ? originalText : 'Create Agent';
  }
}

// Reads the defined agents for the create form's taken-name and character
// hints. A failure leaves the previous list: the hints are suggestions only.
async function loadKnownAgents() {
  try {
    const data = await API.get('/api/agents');
    knownAgents = (Array.isArray(data.agents) ? data.agents : []).filter(agent => !!agent);
  } catch (error) {
    agentsLog.debug('Agent list unavailable for create hints', { error: error?.message || error });
  }
}

function getAgentName(agent) {
  return typeof agent === 'string' ? agent : agent?.name;
}

// Setup agent management event listeners
function setupAgentManagement() {
  ensureStandaloneAgentCreateForm();
  if (document.getElementById('addAgentModal')) {
    void loadKnownAgents();
  }

  // Create agent button in modal
  const createAgentBtn = document.getElementById('createAgentBtn');
  if (createAgentBtn) {
    createAgentBtn.addEventListener('click', () => {
      createNewAgent();
    });
  }

  // Hire and start, while the Hire tab is up.
  const hireAgentBtn = document.getElementById('hireAgentBtn');
  if (hireAgentBtn) {
    hireAgentBtn.addEventListener('click', () => {
      void agentHireCard?.submit();
    });
  }

  // Handle form submission with Enter key
  const addAgentForm = document.getElementById('addAgentForm');
  if (addAgentForm) {
    addAgentForm.addEventListener('submit', e => {
      e.preventDefault();
      createNewAgent();
    });
  }

  const addAgentModal = document.getElementById('addAgentModal');
  if (addAgentModal) {
    addAgentModal.addEventListener('hidden.bs.modal', () => {
      leaveAgentHireTabs();
      clearPendingAgentCreationFlow();
      // A cancelled open must not keep a staged file (and its object URL)
      // alive until the next one.
      destroyStandaloneAgentAppearanceEditor();
    });
  }

  // Temperature slider update
  const agentTemperatureInput = document.getElementById('agentTemperature');
  const temperatureValueSpan = document.getElementById('temperatureValue');
  if (agentTemperatureInput && temperatureValueSpan) {
    agentTemperatureInput.addEventListener('input', e => {
      temperatureValueSpan.textContent = e.target.value;
    });
  }

  const agentModelInput = document.getElementById('agentModel');
  if (agentModelInput) {
    agentModelInput.addEventListener('change', () => {
      updateAgentReasoningVisibility();
    });
  }

  // Auto-config mode toggle listeners
  setupAutoConfigListeners();

  agentsLog.debug('Agent management setup complete');
}

// State for auto-config
let baseAutoConfigApplied = false;
let baseLLMAvailable = false;
let baseSystemModelConfigured = false;

function isBaseAutoConfigFallback(config) {
  return Boolean(
    config &&
    typeof config.reasoning === 'string' &&
    config.reasoning.startsWith('Auto-config failed')
  );
}

// Setup auto-config event listeners
function setupAutoConfigListeners() {
  const configModeManual = document.getElementById('baseConfigModeManual');
  const configModeAuto = document.getElementById('baseConfigModeAuto');

  if (configModeManual) {
    configModeManual.addEventListener('change', function () {
      if (this.checked) handleBaseConfigModeChange('manual');
    });
  }

  if (configModeAuto) {
    configModeAuto.addEventListener('change', async function () {
      if (this.checked) {
        await checkBaseLLMAvailability();
        handleBaseConfigModeChange('auto');
      }
    });
  }

  // Generate auto-config button
  const generateBtn = document.getElementById('baseGenerateAutoConfigBtn');
  if (generateBtn) {
    generateBtn.addEventListener('click', generateBaseAutoConfig);
  }
}

// Check if any LLM provider is available
async function checkBaseLLMAvailability() {
  try {
    const data = await API.get('/api/agents/auto-config/availability');
    baseLLMAvailable = data.available;
    baseSystemModelConfigured = data.system_model_configured || false;
    return data;
  } catch (error) {
    agentsLog.error('Failed to check LLM availability', error);
    baseLLMAvailable = false;
    baseSystemModelConfigured = false;
    return {
      available: false,
      system_model_configured: false,
      message: 'Failed to check LLM availability'
    };
  }
}

// Handle config mode toggle
function handleBaseConfigModeChange(mode) {
  const autoConfigSection = document.getElementById('baseAutoConfigSection');
  const llmWarning = document.getElementById('baseLlmNotAvailableWarning');
  const llmWarningMessage = document.getElementById('baseLlmWarningMessage');
  const configModeHelp = document.getElementById('baseConfigModeHelp');
  const autoSelectedIndicator = document.getElementById('baseAutoSelectedIndicator');

  if (mode === 'auto') {
    if (configModeHelp) configModeHelp.classList.remove('d-none');

    if (baseLLMAvailable) {
      if (autoConfigSection) autoConfigSection.classList.remove('d-none');
      if (llmWarning) llmWarning.classList.add('d-none');
    } else {
      if (autoConfigSection) autoConfigSection.classList.add('d-none');
      if (llmWarning) llmWarning.classList.remove('d-none');
      // Update warning message based on what's missing
      if (llmWarningMessage) {
        if (!baseSystemModelConfigured) {
          llmWarningMessage.textContent = 'Auto-config requires a Default model to be configured.';
        } else {
          llmWarningMessage.textContent =
            'Auto-config requires an LLM provider. Please set up an API key or install Ollama.';
        }
      }
    }
  } else {
    // Manual mode
    if (autoConfigSection) autoConfigSection.classList.add('d-none');
    if (llmWarning) llmWarning.classList.add('d-none');
    if (configModeHelp) configModeHelp.classList.add('d-none');
    if (autoSelectedIndicator) autoSelectedIndicator.classList.add('d-none');
    baseAutoConfigApplied = false;
  }
}

// Generate auto-config from description
async function generateBaseAutoConfig() {
  const description = document.getElementById('baseAutoConfigDescription').value.trim();
  const generateBtn = document.getElementById('baseGenerateAutoConfigBtn');
  const autoConfigStatus = document.getElementById('baseAutoConfigStatus');

  if (!description) {
    if (window.Toast) {
      Toast.warning('Please describe what you want your agent to do', {
        title: 'Missing Description'
      });
    }
    return;
  }

  // Show loading state
  generateBtn.disabled = true;
  generateBtn.innerHTML = `
    <span class="spinner-border spinner-border-sm me-1" role="status"></span>
    Generating...
  `;
  if (autoConfigStatus) {
    autoConfigStatus.textContent = 'Analyzing...';
    autoConfigStatus.classList.remove('d-none', 'bg-success', 'bg-danger');
    autoConfigStatus.classList.add('bg-secondary');
  }

  try {
    const config = await API.post('/api/agents/auto-config', {
      description,
      role: pendingAgentCreationFlow.seedRole || ''
    });

    // Apply the configuration to form fields
    applyBaseAutoConfig(config);

    // Show success status
    const fallback = isBaseAutoConfigFallback(config);
    if (autoConfigStatus) {
      autoConfigStatus.textContent = fallback ? 'Applied (defaults)' : 'Applied!';
      autoConfigStatus.classList.remove('bg-secondary', 'bg-success', 'bg-danger', 'bg-warning');
      autoConfigStatus.classList.add(fallback ? 'bg-warning' : 'bg-success');
    }

    // Show the auto-selected indicator
    const indicator = document.getElementById('baseAutoSelectedIndicator');
    if (indicator) indicator.classList.remove('d-none');
    baseAutoConfigApplied = true;

    if (config.reasoning) {
      agentsLog.debug('Auto-config reasoning', { reasoning: config.reasoning });
    }
    if (fallback && window.Toast) {
      Toast.warning('Auto-config failed, using defaults. Review the settings before saving.');
    }
  } catch (error) {
    agentsLog.error('Auto-config error', error);
    if (autoConfigStatus) {
      autoConfigStatus.textContent = 'Failed';
      autoConfigStatus.classList.remove('bg-secondary');
      autoConfigStatus.classList.add('bg-danger');
    }
    if (window.Toast) {
      Toast.error('Failed to generate configuration: ' + error.message);
    }
  } finally {
    // Restore button
    generateBtn.disabled = false;
    generateBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" class="me-1">
        <path d="M12,3L2,12H5V20H19V12H22L12,3M12,8.75A2.25,2.25 0 0,1 14.25,11A2.25,2.25 0 0,1 12,13.25A2.25,2.25 0 0,1 9.75,11A2.25,2.25 0 0,1 12,8.75Z"/>
      </svg>
      Generate Config
    `;
  }
}

// Apply auto-generated config to form fields
function applyBaseAutoConfig(config) {
  // Apply model (need to wait a moment for model list to repopulate)
  setTimeout(() => {
    const modelSelect = document.getElementById('agentModel');
    if (modelSelect && config.model) {
      for (let i = 0; i < modelSelect.options.length; i++) {
        if (modelSelect.options[i].value === config.model) {
          modelSelect.selectedIndex = i;
          break;
        }
      }
      updateAgentReasoningVisibility();
    }
  }, 100);

  // Apply temperature
  const tempSlider = document.getElementById('agentTemperature');
  const tempValue = document.getElementById('temperatureValue');
  if (tempSlider && config.temperature !== undefined) {
    tempSlider.value = config.temperature;
    if (tempValue) {
      tempValue.textContent = config.temperature.toFixed(1);
    }
  }

  // Apply system prompt
  const promptTextarea = document.getElementById('agentSystemPrompt');
  if (promptTextarea && config.system_prompt) {
    promptTextarea.value = config.system_prompt;
  }

  // Add visual feedback - briefly highlight the changed fields
  highlightBaseAutoConfiguredFields();
}

// Briefly highlight fields that were auto-configured
function highlightBaseAutoConfiguredFields() {
  const fields = ['agentModel', 'agentTemperature', 'agentSystemPrompt'];

  fields.forEach(id => {
    const element = document.getElementById(id);
    if (element) {
      element.style.transition = 'box-shadow 0.3s ease';
      element.style.boxShadow = '0 0 0 2px var(--primary-color)';
      setTimeout(() => {
        element.style.boxShadow = '';
      }, 1500);
    }
  });
}

// Reset auto-config state (call after form submission)
function resetBaseAutoConfigState() {
  baseAutoConfigApplied = false;

  const configModeManual = document.getElementById('baseConfigModeManual');
  if (configModeManual) configModeManual.checked = true;

  const autoConfigSection = document.getElementById('baseAutoConfigSection');
  const llmWarning = document.getElementById('baseLlmNotAvailableWarning');
  const configModeHelp = document.getElementById('baseConfigModeHelp');
  const autoSelectedIndicator = document.getElementById('baseAutoSelectedIndicator');
  const autoConfigStatus = document.getElementById('baseAutoConfigStatus');
  const descriptionTextarea = document.getElementById('baseAutoConfigDescription');

  if (autoConfigSection) autoConfigSection.classList.add('d-none');
  if (llmWarning) llmWarning.classList.add('d-none');
  if (configModeHelp) configModeHelp.classList.add('d-none');
  if (autoSelectedIndicator) autoSelectedIndicator.classList.add('d-none');
  if (autoConfigStatus) autoConfigStatus.classList.add('d-none');
  if (descriptionTextarea) descriptionTextarea.value = '';
}

// Initialize agent management when DOM is ready
window.showAddAgentModal = showAddAgentModal;
window.resetStandaloneAgentCreateForm = resetStandaloneAgentCreateForm;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupAgentManagement);
} else {
  setupAgentManagement();
}

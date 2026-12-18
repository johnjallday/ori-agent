import js from '@eslint/js';
import globals from 'globals';
import json from '@eslint/json';
import markdown from '@eslint/markdown';
import css from '@eslint/css';
import { defineConfig } from 'eslint/config';

const appGlobals = {
  API: 'readonly',
  Logger: 'readonly',
  EventBus: 'readonly',
  DOMUtils: 'readonly',
  escapeHtml: 'readonly',
  escapeAttr: 'readonly',
  escapeJs: 'readonly',
  stripVersionSuffix: 'readonly',
  Toast: 'readonly',
  FormValidation: 'writable',
  ExternalAgents: 'readonly',
  showNotification: 'readonly',
  showPluginConfigModal: 'readonly',
  showPluginStoreModal: 'readonly',
  showPluginUploadModal: 'readonly',
  loadAgents: 'readonly',
  loadAgentsForSidebar: 'readonly',
  loadPlugins: 'readonly',
  loadPluginsForSidebar: 'readonly',
  loadSettings: 'readonly',
  loadAgent: 'readonly',
  refreshPluginList: 'readonly',
  currentAgent: 'writable',
  showToast: 'readonly',
  themeManager: 'readonly',
  addMessageToChat: 'readonly',
  appendMessageToUI: 'readonly',
  clearChatHistory: 'readonly',
  FileManager: 'readonly',
  loadAvailableProviders: 'readonly',
  studiosSystemAgents: 'writable',
  loadWorkspaceAgents: 'readonly',
  loadWorkspaces: 'readonly',
  selectedAgents: 'writable',
  availableAgents: 'writable',
  MessageTimeline: 'readonly',
  SettingsNavigation: 'readonly',
  SettingsController: 'readonly',
  showAddTaskModal: 'readonly',
  resetBaseAutoConfigState: 'readonly',
  bootstrap: 'readonly',
  marked: 'readonly',
  hljs: 'readonly',
  mermaid: 'readonly',
  ethers: 'readonly',
  web3SettingsManager: 'readonly',
  module: 'readonly',
  require: 'readonly',
  exports: 'readonly',
  DOMPurify: 'readonly'
};

// Every `.js` file directly in internal/web/static/js/modules/ is linted as an
// ES module, with no line in this file, except the older plain scripts named
// here: they keep the script setting of the first block, so lint still refuses
// an `import` or `export` in them. A subfolder or a `.mjs` file there is not
// covered by the pattern.
//
// This list takes no new names and only gets shorter. When one of these files
// becomes a module or is deleted, remove its line. A new `.js` file in the
// folder is read as a module, a plain script included, so write new code as a
// module.
const legacyPlainScripts = [
  'internal/web/static/js/modules/action-center.js',
  'internal/web/static/js/modules/activity-bubble-lines.js',
  'internal/web/static/js/modules/agent-appearance.js',
  'internal/web/static/js/modules/agent-avatar.js',
  'internal/web/static/js/modules/agent-create-form.js',
  'internal/web/static/js/modules/agent-edit-session.js',
  'internal/web/static/js/modules/agent-give-task.js',
  'internal/web/static/js/modules/agent-hire-card.js',
  'internal/web/static/js/modules/agent-map.js',
  'internal/web/static/js/modules/agent-origin.js',
  'internal/web/static/js/modules/agent-settings-ownership.js',
  'internal/web/static/js/modules/agent-workspace-editor.js',
  'internal/web/static/js/modules/agents-catalog.js',
  'internal/web/static/js/modules/agents.js',
  'internal/web/static/js/modules/apikey.js',
  'internal/web/static/js/modules/backup-recovery-console.js',
  'internal/web/static/js/modules/behavior-studio.js',
  'internal/web/static/js/modules/blueprint-intake-pending.js',
  'internal/web/static/js/modules/blueprint-intake-review.js',
  'internal/web/static/js/modules/blueprint-intake-step.js',
  'internal/web/static/js/modules/blueprint-readiness.js',
  'internal/web/static/js/modules/calendar-console.js',
  'internal/web/static/js/modules/calendar-ops-setup.js',
  'internal/web/static/js/modules/character-catalog.js',
  'internal/web/static/js/modules/character-picker.js',
  'internal/web/static/js/modules/claude-sync.js',
  'internal/web/static/js/modules/codex-sync.js',
  'internal/web/static/js/modules/collapsible-chat.js',
  'internal/web/static/js/modules/create-workspace-build-pane.js',
  'internal/web/static/js/modules/create-workspace-placement-draft.js',
  'internal/web/static/js/modules/create-workspace-team-draft.js',
  'internal/web/static/js/modules/dashboard.js',
  'internal/web/static/js/modules/device-capabilities.js',
  'internal/web/static/js/modules/economy-price-line.js',
  'internal/web/static/js/modules/external-agents.js',
  'internal/web/static/js/modules/file-janitor-console.js',
  'internal/web/static/js/modules/file-upload.js',
  'internal/web/static/js/modules/filing-return-review.js',
  'internal/web/static/js/modules/filing-station-build.js',
  'internal/web/static/js/modules/filing-station-method.js',
  'internal/web/static/js/modules/filing-station-shelves.js',
  'internal/web/static/js/modules/folder-home-staffing.js',
  'internal/web/static/js/modules/folder-plan-lines.js',
  'internal/web/static/js/modules/folder-recognition-lines.js',
  'internal/web/static/js/modules/folder-setup-visual.js',
  'internal/web/static/js/modules/form-validation.js',
  'internal/web/static/js/modules/github-connection.js',
  'internal/web/static/js/modules/github-proposals.js',
  'internal/web/static/js/modules/github-setup-step.js',
  'internal/web/static/js/modules/google-connection.js',
  'internal/web/static/js/modules/group-template-creator.js',
  'internal/web/static/js/modules/home-dashboard.js',
  'internal/web/static/js/modules/keyboard-navigation.js',
  'internal/web/static/js/modules/location-settings.js',
  'internal/web/static/js/modules/location.js',
  'internal/web/static/js/modules/map-activity-feed.js',
  'internal/web/static/js/modules/mcp.js',
  'internal/web/static/js/modules/meet-assistant-quest.js',
  'internal/web/static/js/modules/message-timeline.js',
  'internal/web/static/js/modules/navbar-offset.js',
  'internal/web/static/js/modules/note-page-tickets.js',
  'internal/web/static/js/modules/ori-guide-coachmarks.js',
  'internal/web/static/js/modules/ori-guide.js',
  'internal/web/static/js/modules/personal-hq-quest.js',
  'internal/web/static/js/modules/personalize.js',
  'internal/web/static/js/modules/plugin-lifecycle.js',
  'internal/web/static/js/modules/plugin-recovery-client.js',
  'internal/web/static/js/modules/plugin-update-notifications.js',
  'internal/web/static/js/modules/plugin-workspace-list.js',
  'internal/web/static/js/modules/project-templates-manage.js',
  'internal/web/static/js/modules/reasoning-effort.js',
  'internal/web/static/js/modules/reset-generation.js',
  'internal/web/static/js/modules/reset-status.js',
  'internal/web/static/js/modules/result-card.js',
  'internal/web/static/js/modules/role-catalog.js',
  'internal/web/static/js/modules/sessions.js',
  'internal/web/static/js/modules/settings-controller.js',
  'internal/web/static/js/modules/settings-navigation.js',
  'internal/web/static/js/modules/settings-page.js',
  'internal/web/static/js/modules/settings-reset.js',
  'internal/web/static/js/modules/settings.js',
  'internal/web/static/js/modules/setup-wizard.js',
  'internal/web/static/js/modules/skills-import-panel.js',
  'internal/web/static/js/modules/stage-up-toast.js',
  'internal/web/static/js/modules/task-modal-controller.js',
  'internal/web/static/js/modules/templates-page.js',
  'internal/web/static/js/modules/themeManager.js',
  'internal/web/static/js/modules/toast.js',
  'internal/web/static/js/modules/update-checker.js',
  'internal/web/static/js/modules/user-profile.js',
  'internal/web/static/js/modules/vault-modal.js',
  'internal/web/static/js/modules/vault-recovery.js',
  'internal/web/static/js/modules/voice-input.js',
  'internal/web/static/js/modules/web3-settings.js',
  'internal/web/static/js/modules/workspace-agent-modals.js',
  'internal/web/static/js/modules/workspace-agent-portrait.js',
  'internal/web/static/js/modules/workspace-bootstrap-review.js',
  'internal/web/static/js/modules/workspace-building-art.js',
  'internal/web/static/js/modules/workspace-capabilities.js',
  'internal/web/static/js/modules/workspace-continuity-status.js',
  'internal/web/static/js/modules/workspace-continuity.js',
  'internal/web/static/js/modules/workspace-creator-state.js',
  'internal/web/static/js/modules/workspace-goal-prepare.js',
  'internal/web/static/js/modules/workspace-group-options.js',
  'internal/web/static/js/modules/workspace-hub-files.js',
  'internal/web/static/js/modules/workspace-hub-modals.js',
  'internal/web/static/js/modules/workspace-hub-notes.js',
  'internal/web/static/js/modules/workspace-hub-selection.js',
  'internal/web/static/js/modules/workspace-hub-sessions.js',
  'internal/web/static/js/modules/workspace-hub-state.js',
  'internal/web/static/js/modules/workspace-hub-tickets.js',
  'internal/web/static/js/modules/workspace-hub-utils.js',
  'internal/web/static/js/modules/workspace-map.js',
  'internal/web/static/js/modules/workspace-mission.js',
  'internal/web/static/js/modules/workspace-palette.js',
  'internal/web/static/js/modules/workspace-realtime.js',
  'internal/web/static/js/modules/workspace-role-roster.js',
  'internal/web/static/js/modules/workspace-sync.js',
  'internal/web/static/js/modules/workspace-toolbox.js',
  'internal/web/static/js/modules/workspace-tools.js',
  'internal/web/static/js/modules/workspace-triggers.js'
];

export default defineConfig([
  {
    files: ['**/*.{js,mjs,cjs}'],
    plugins: { js },
    extends: ['js/recommended'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...appGlobals
      }
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-redeclare': ['error', { builtinGlobals: false }],
      'no-unused-vars': [
        'error',
        {
          vars: 'local',
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_|^(e|err|error|event|index|idx|x|y)$',
          caughtErrors: 'none'
        }
      ]
    }
  },
  {
    files: [
      'internal/web/static/js/modules/*.js',
      // ES modules outside that folder keep their own lines. `npm run lint`
      // visits only internal/web/static/js/ and never reaches the last two.
      'internal/web/static/js/plugin/workspace-surface-sdk.js',
      'internal/workspacesurfacedemo/testdata/plugin/ui/*.js',
      'examples/plugins/workspace-surface-demo/ui/*.js'
    ],
    ignores: legacyPlainScripts,
    languageOptions: {
      sourceType: 'module'
    }
  },
  {
    files: [
      'scripts/demo-folder-first.mjs',
      'scripts/learning-missions-demo.mjs',
      'scripts/learning-missions-demo-control.mjs',
      'scripts/learning-missions-demo.test.mjs',
      'scripts/demo-assistant-drawer.mjs',
      'tests/fixtures/assistant-folder-response*.js'
    ],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } }
  },
  {
    files: ['internal/web/static/js/utils/*.js'],
    rules: {
      'no-unused-vars': 'off'
    }
  },
  {
    files: ['internal/web/static/js/modules/*.test.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        ...globals.node
      }
    }
  },
  { files: ['**/*.json'], plugins: { json }, language: 'json/json', extends: ['json/recommended'] },
  {
    files: ['**/*.md'],
    plugins: { markdown },
    language: 'markdown/gfm',
    extends: ['markdown/recommended']
  },
  { files: ['**/*.css'], plugins: { css }, language: 'css/css', extends: ['css/recommended'] },
  {
    ignores: [
      'node_modules/',
      'vendor/',
      '*.min.js',
      '**/*.min.js',
      'internal/web/static/js/vendor/**',
      'dist/',
      'example_plugins/'
    ]
  }
]);

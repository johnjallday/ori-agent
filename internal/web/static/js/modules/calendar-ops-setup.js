// calendar-ops-setup.js — the guided Calendar Ops connector setup card on the
// workspace detail page (Workspace MCP tab).
//
// It reads GET /api/calendar-ops/setup?workspace_id=ID, which reports
// applicable:false for every non-Calendar-Ops workspace so this module stays
// dormant everywhere else. When applicable, it walks the user through:
// choosing an existing connector or adding the shipped Google Calendar
// (Developer Preview) preset, authenticating through the existing MCP
// connect flow, reviewing guided mapping suggestions (editable as JSON —
// this IS the "advanced editor": every tool/argument/field pointer is
// directly correctable), running the connection test, and picking visible
// calendars, a display timezone, and permitted meeting-prep context
// workspaces before saving.
//
// This module never calls an MCP tool directly and never exposes a write
// operation — it only drives the setup HTTP API, which itself persists a
// read-only tool allowlist (see internal/calendarhttp).
(function () {
  'use strict';

  const els = () => ({
    card: document.getElementById('calendarOpsSetupCard'),
    status: document.getElementById('calendarOpsSetupStatus'),
    badge: document.getElementById('calendarOpsSetupBadge'),
    body: document.getElementById('calendarOpsSetupBody'),
    actions: document.getElementById('calendarOpsSetupActions')
  });

  let workspaceId = '';
  let lastState = null; // last GET /setup response
  let mappingText = ''; // editable JSON mapping textarea contents
  let selectedCalendarIds = new Set();
  let selectedContextIds = new Set();
  let lastCalendars = [];

  function wsId() {
    if (workspaceId) return workspaceId;
    // The URL is authoritative and available immediately. window.currentWorkspaceId
    // is set by a module script that runs after this deferred one, so relying on
    // it alone leaves this module idle on exactly the load that matters — the
    // first one, when the Setup Wizard is already asking for content.
    const match =
      typeof window !== 'undefined' &&
      /^\/workspaces\/([^/?#]+)/.exec(window.location?.pathname || '');
    if (match) return decodeURIComponent(match[1]);
    return (typeof window !== 'undefined' && window.currentWorkspaceId) || '';
  }

  function setBadge(badge, label) {
    if (!badge) return;
    badge.textContent = label;
    badge.className =
      'workspace-setup-badge workspace-setup-badge-' + label.toLowerCase().replace(/[^a-z]+/g, '-');
  }

  function el(tag, opts = {}, children = []) {
    const node = document.createElement(tag);
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined) node.textContent = opts.text;
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, v);
    }
    if (opts.style) node.style.cssText = opts.style;
    if (opts.onClick) node.addEventListener('click', opts.onClick);
    for (const c of children) if (c) node.appendChild(c);
    return node;
  }

  function button(label, opts = {}) {
    return el('button', {
      className: 'modern-btn ' + (opts.primary ? 'modern-btn-primary' : 'modern-btn-secondary'),
      text: label,
      style: 'font-size:12px;',
      attrs: { type: 'button' },
      onClick: opts.onClick
    });
  }

  async function apiGet(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('request failed: ' + resp.status);
    return resp.json();
  }

  async function apiPost(url, body) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const message = (data && (data.error || data.message)) || 'request failed: ' + resp.status;
      throw new Error(message);
    }
    return data;
  }

  // stepCtx is set while this module is rendering into the shared Setup
  // Wizard, and cleared when it renders its own card. The section builders
  // below are shared by both surfaces, so busy state, re-rendering, and errors
  // route through whichever one is actually on screen — the alternative is two
  // copies of every section, which is how the two would drift apart.
  let stepCtx = null;

  function setBusy(on, label) {
    if (stepCtx) {
      stepCtx.setBusy(on, on ? label || 'Working…' : '');
      return;
    }
    const { actions } = els();
    if (actions) actions.querySelectorAll('button, input').forEach(n => (n.disabled = on));
  }

  // rerender redraws the surface that is showing. In the wizard the shell owns
  // that: asking it to refresh re-reads server-decided readiness and redraws
  // the step, so a section can never advance the flow by itself.
  function rerender() {
    if (stepCtx) {
      void stepCtx.refresh();
      return;
    }
    render(lastState);
  }

  function reportError(message) {
    if (stepCtx) {
      stepCtx.setError(message);
      return;
    }
    window.alert(message);
  }

  function stateLabel(state) {
    switch (state) {
      case 'connector_missing':
        return 'Setup';
      case 'auth_required':
        return 'Connect';
      case 'mapping_required':
        return 'Map';
      case 'validation_failed':
        return 'Verify';
      case 'ready':
        return 'Ready';
      case 'degraded':
        return 'Degraded';
      default:
        return 'Setup';
    }
  }

  // --- section builders -----------------------------------------------------

  function renderPresetSection(container, resp) {
    container.appendChild(
      el('div', { text: 'Choose a calendar connector', style: 'font-weight:600;margin-top:8px;' })
    );

    // A connector on this machine (Calendars on this Mac) comes first: it
    // needs no account of its own and nothing typed.
    const presets = (resp.presets || [])
      .slice()
      .sort((a, b) => Number(Boolean(b.local)) - Number(Boolean(a.local)));
    presets.forEach(preset => {
      if (preset.local) {
        renderLocalPresetCard(container, preset);
        return;
      }
      const already = !!(resp.preset_added && resp.preset_added[preset.id]);
      const card = el('div', {
        style:
          'border:1px solid var(--border-color,#3333);border-radius:8px;padding:10px;margin:6px 0;'
      });
      card.appendChild(el('div', { text: preset.display_name, style: 'font-weight:600;' }));
      if (preset.developer_preview) {
        card.appendChild(
          el('div', {
            text: 'Developer Preview — requires your Google account to be enrolled.',
            style: 'font-size:12px;opacity:0.8;'
          })
        );
      }
      if (Array.isArray(preset.prerequisites) && preset.prerequisites.length) {
        const list = el('ul', { style: 'font-size:12px;margin:6px 0 6px 18px;padding:0;' });
        preset.prerequisites.forEach(p => list.appendChild(el('li', { text: p })));
        card.appendChild(list);
      }
      if (preset.docs_url) {
        card.appendChild(
          el('a', {
            text: 'Official setup docs',
            attrs: { href: preset.docs_url, target: '_blank', rel: 'noopener' },
            style: 'font-size:12px;'
          })
        );
      }
      const row = el('div', { style: 'margin-top:8px;' });
      row.appendChild(
        button(already ? 'Use this connector' : 'Add this connector', {
          primary: true,
          onClick: () => selectConnector({ preset_id: preset.id })
        })
      );
      card.appendChild(row);
      container.appendChild(card);
    });

    if (resp.existing_connectors && resp.existing_connectors.length) {
      container.appendChild(
        el('div', {
          text: 'Or use an existing MCP server',
          style: 'font-weight:600;margin-top:12px;'
        })
      );
      resp.existing_connectors.forEach(c => {
        const row = el('div', { style: 'display:flex;align-items:center;gap:8px;margin:4px 0;' });
        row.appendChild(
          el('span', {
            text: c.name + (c.remote ? ' (remote)' : ' (local)'),
            style: 'font-size:13px;'
          })
        );
        row.appendChild(
          button('Use this connector', { onClick: () => selectConnector({ server_name: c.name }) })
        );
        container.appendChild(row);
      });
    }
  }

  // --- Calendars on this Mac ------------------------------------------------
  //
  // The connector Ori ships for the calendars macOS already has. Its "sign-in"
  // is the macOS calendar permission, asked once through one Allow access
  // button, and Ori knows its tools, so there are no OAuth fields, no mapping
  // editor, and no tool discovery. The permission state comes from the same
  // setup state as everything else (resp.connector.access).

  let macWaiting = false; // Allow access pressed; the macOS dialog is open
  let macCalendarsLoad = ''; // '' | 'loading' | 'loaded' | 'unavailable'
  let macTestResults = null;
  let macNotice = '';
  let macSaveNotice = '';

  function isMac(resp) {
    return Boolean(resp && resp.binding && resp.binding.kind === 'mac');
  }

  function macAccess(resp) {
    return (resp && resp.connector && resp.connector.access) || '';
  }

  function renderLocalPresetCard(container, preset) {
    const card = el('div', {
      className: 'calendar-ops-preset calendar-ops-preset-local',
      style:
        'border:1px solid var(--border-color,#3333);border-radius:8px;padding:10px;margin:6px 0;'
    });
    card.appendChild(el('div', { text: preset.display_name, style: 'font-weight:600;' }));
    if (preset.description) {
      card.appendChild(
        el('div', { text: preset.description, style: 'font-size:12px;opacity:0.85;' })
      );
    }
    const row = el('div', { style: 'margin-top:8px;' });
    row.appendChild(
      button('Use the calendars on this Mac', {
        primary: true,
        onClick: () => selectConnector({ preset_id: preset.id })
      })
    );
    card.appendChild(row);
    container.appendChild(card);
  }

  async function recheckMac() {
    macNotice = '';
    await refresh();
    rerender();
  }

  // requestMacAccess is the only place the page asks macOS for access, and it
  // runs only on the person's click. The request answers once they choose in
  // the macOS dialog, which can take a while: the page says so meanwhile.
  async function requestMacAccess() {
    macWaiting = true;
    macNotice = '';
    rerender();
    setBusy(true, 'Waiting for your answer in the macOS dialog.');
    try {
      await apiPost('/api/calendar-ops/setup/mac-access', {});
    } catch (err) {
      macNotice = 'The calendars on this Mac are temporarily unavailable. Try again.';
    } finally {
      macWaiting = false;
      setBusy(false);
    }
    await refresh();
    rerender();
  }

  async function openMacPrivacySettings() {
    macNotice = '';
    try {
      const result = await apiPost('/api/calendar-ops/setup/mac-privacy-settings', {});
      if (!result || !result.opened) {
        macNotice =
          'Open System Settings yourself, then Privacy & Security › Calendars, and switch Ori on.';
      }
    } catch (_) {
      macNotice =
        'Open System Settings yourself, then Privacy & Security › Calendars, and switch Ori on.';
    }
    rerender();
  }

  function renderMacAccessSection(container, resp) {
    const access = macAccess(resp);
    const box = el('div', { className: 'calendar-ops-mac-access', style: 'margin-top:8px;' });
    container.appendChild(box);
    const line = text => box.appendChild(el('div', { text, style: 'margin-bottom:6px;' }));

    if (macWaiting) {
      box.appendChild(
        el('div', {
          className: 'calendar-ops-mac-waiting',
          text: 'Waiting for your answer in the macOS dialog.',
          attrs: { role: 'status' }
        })
      );
      return;
    }

    const row = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;' });
    switch (access) {
      case 'allowed':
        line('Ori can read the calendars on this Mac.');
        break;
      case 'denied':
        line('Calendar access is off for Ori.');
        line(
          'macOS asks only once, so switch Ori on in System Settings › Privacy & Security › Calendars, then check again.'
        );
        row.appendChild(
          button('Open Privacy settings', { primary: true, onClick: openMacPrivacySettings })
        );
        // Inside the wizard its own footer button already checks again.
        if (!stepCtx) row.appendChild(button('Check again', { onClick: recheckMac }));
        break;
      case 'restricted':
        line(
          'This Mac does not allow apps to read its calendars. Its administrator controls that setting.'
        );
        break;
      case 'unsupported':
        line('Calendars on this Mac needs macOS 14 or later.');
        break;
      case 'unavailable':
        line('The calendars on this Mac are temporarily unavailable.');
        row.appendChild(button('Retry', { primary: true, onClick: recheckMac }));
        break;
      case 'add_only':
        line(
          'Ori may add events on this Mac but not read them. Allow full access so Ori can show what is coming up.'
        );
        row.appendChild(button('Allow access', { primary: true, onClick: requestMacAccess }));
        break;
      default:
        line(
          'Ori reads the calendars already in the Calendar app on this Mac. macOS asks you once.'
        );
        row.appendChild(button('Allow access', { primary: true, onClick: requestMacAccess }));
    }
    if (row.children.length) box.appendChild(row);
    if (macNotice)
      box.appendChild(el('div', { text: macNotice, style: 'font-size:12px;margin-top:6px;' }));
  }

  // loadMacCalendars lists this Mac's calendars through the connection test
  // endpoint, which runs Ori's own mapping for this connector.
  async function loadMacCalendars() {
    macCalendarsLoad = 'loading';
    try {
      const result = await apiPost('/api/calendar-ops/setup/validate', {
        workspace_id: wsId(),
        mapping: {}
      });
      if (result && result.all_succeeded && !result.calendars_error) {
        lastCalendars = result.calendars || [];
        macCalendarsLoad = 'loaded';
      } else {
        macCalendarsLoad = 'unavailable';
      }
    } catch (_) {
      macCalendarsLoad = 'unavailable';
    }
    rerender();
  }

  const macOperationNames = {
    list_calendars: 'Listing calendars',
    list_events: 'Listing events'
  };

  function renderMacConfigureSection(container, resp) {
    if (
      !selectedCalendarIds.size &&
      resp.settings &&
      Array.isArray(resp.settings.selected_calendar_ids)
    ) {
      selectedCalendarIds = new Set(resp.settings.selected_calendar_ids);
    }
    container.appendChild(
      el('div', { text: 'Calendars on this Mac', style: 'font-weight:600;margin-top:8px;' })
    );
    if (!macCalendarsLoad) void loadMacCalendars();
    if (macCalendarsLoad === 'unavailable') {
      container.appendChild(
        el('div', { text: 'The calendars on this Mac are temporarily unavailable.' })
      );
      const row = el('div', { style: 'margin-top:6px;' });
      row.appendChild(button('Retry', { primary: true, onClick: () => loadMacCalendars() }));
      container.appendChild(row);
      return;
    }
    if (macCalendarsLoad !== 'loaded') {
      container.appendChild(
        el('div', { text: 'Reading the calendars on this Mac…', attrs: { role: 'status' } })
      );
      return;
    }
    if (!lastCalendars.length) {
      container.appendChild(
        el('div', { text: 'Access is on, but no calendars were found on this Mac.' })
      );
      const row = el('div', { style: 'margin-top:6px;' });
      row.appendChild(button('Check again', { onClick: () => loadMacCalendars() }));
      container.appendChild(row);
      return;
    }
    container.appendChild(
      el('div', {
        text: 'Tick the calendars Ori may read.',
        style: 'font-size:12px;opacity:0.85;margin-bottom:4px;'
      })
    );
    renderCalendarPicker(container, { mac: true, heading: false });

    const tzInput = renderTimeZoneInput(container, resp, { prefillBrowserZone: true });
    renderContextWorkspacePicker(container, resp);

    const results = el('div', {
      className: 'calendar-ops-mac-test',
      style: 'font-size:12px;margin-top:8px;'
    });
    if (macTestResults) {
      macTestResults.forEach(r =>
        results.appendChild(
          el('div', {
            text:
              (macOperationNames[r.operation] || r.operation) + ': ' + (r.success ? 'OK' : 'failed')
          })
        )
      );
    }
    const testRow = el('div', { style: 'margin-top:12px;' });
    testRow.appendChild(
      button('Run the connection test', {
        onClick: async () => {
          setBusy(true);
          try {
            const result = await apiPost('/api/calendar-ops/setup/validate', {
              workspace_id: wsId(),
              mapping: {}
            });
            macTestResults = result.validation_results || [];
            if (Array.isArray(result.calendars) && result.calendars.length)
              lastCalendars = result.calendars;
          } catch (err) {
            macTestResults = [{ operation: 'list_calendars', success: false }];
          } finally {
            setBusy(false);
          }
          rerender();
        }
      })
    );
    container.appendChild(testRow);
    container.appendChild(results);

    // The message lives in module state: saving redraws the step, and a line
    // written into the old one would vanish with it.
    const saveMsg = el('div', {
      className: 'calendar-ops-mac-save-msg',
      text: macSaveNotice,
      attrs: { role: 'status' },
      style: 'font-size:12px;margin-top:6px;'
    });
    const saveRow = el('div', { style: 'margin-top:8px;' });
    saveRow.appendChild(
      button('Save', {
        primary: true,
        onClick: async () => {
          if (!selectedCalendarIds.size) {
            macSaveNotice = 'Tick at least one calendar.';
            saveMsg.textContent = macSaveNotice;
            return;
          }
          setBusy(true);
          macSaveNotice = '';
          saveMsg.textContent = '';
          try {
            // Ori saves its own mapping for this connector; nothing to send.
            await apiPost('/api/calendar-ops/setup/save', {
              workspace_id: wsId(),
              mapping: {},
              selected_calendar_ids: Array.from(selectedCalendarIds),
              display_time_zone: tzInput.value.trim(),
              context_workspace_ids: Array.from(selectedContextIds)
            });
            macSaveNotice = 'Saved.';
            await refresh();
            rerender();
          } catch (err) {
            macSaveNotice = 'Could not save: ' + err.message;
            saveMsg.textContent = macSaveNotice;
          } finally {
            setBusy(false);
          }
        }
      })
    );
    container.appendChild(saveRow);
    container.appendChild(saveMsg);
  }

  function renderAuthSection(container, resp) {
    const status = (resp.connector && resp.connector.status) || '';
    container.appendChild(
      el('div', {
        text:
          status === 'auth_required'
            ? 'This connector needs authorization. Enter the OAuth client id/secret from your own Google Cloud project (see the preset prerequisites above), then authorize in the browser tab that opens.'
            : 'Waiting to connect…',
        style: 'margin-top:8px;'
      })
    );

    // FR 58: when a global Google account is connected, use it — the browser
    // account chooser is pre-selected (login_hint) and the grant binds to that
    // identity. The OAuth client below is still your own self-hosted Web client.
    const accountNote = el('div', {
      style: 'margin-top:6px;font-size:13px;color:var(--primary-color);'
    });
    container.appendChild(accountNote);
    fetch('/api/connections/google/status', { headers: { Accept: 'application/json' } })
      .then(r => (r.ok ? r.json() : null))
      .then(conn => {
        if (conn && conn.subject && conn.email) {
          accountNote.textContent =
            'Using your connected Google account: ' +
            conn.email +
            '. The OAuth client below is your own Google Cloud Web client (one-time, self-hosted).';
        }
      })
      .catch(() => {});

    const clientIdInput = el('input', {
      className: 'form-control',
      attrs: { type: 'text', placeholder: 'OAuth client id', autocomplete: 'off' },
      style: 'margin:6px 0;max-width:360px;'
    });
    const clientSecretInput = el('input', {
      className: 'form-control',
      attrs: { type: 'password', placeholder: 'OAuth client secret', autocomplete: 'off' },
      style: 'margin:6px 0;max-width:360px;'
    });
    container.appendChild(clientIdInput);
    container.appendChild(clientSecretInput);

    const authorizeMsg = el('div', { style: 'font-size:12px;margin-top:4px;' });
    container.appendChild(authorizeMsg);

    const connectRow = el('div', { style: 'margin-top:6px;' });
    connectRow.appendChild(
      button('Connect', {
        primary: true,
        onClick: async () => {
          if (!resp.binding) return;
          setBusy(true);
          try {
            const body =
              clientIdInput.value.trim() && clientSecretInput.value.trim()
                ? {
                    client_id: clientIdInput.value.trim(),
                    client_secret: clientSecretInput.value.trim()
                  }
                : {};
            const result = await apiPost(
              '/api/mcp/servers/' + encodeURIComponent(resp.binding.server_name) + '/connect',
              body
            );
            if (result.error === 'credentials_required') {
              authorizeMsg.textContent = 'Enter the client id and secret first.';
            } else if (result.authorize_url) {
              // Authorization happens with the calendar provider, in another
              // tab. Record where to come back to first, so returning to this
              // workspace resumes the same step rather than the top of setup.
              stepCtx?.rememberReturn?.();
              authorizeMsg.textContent = 'Opening the authorization page in a new tab…';
              window.open(result.authorize_url, '_blank', 'noopener');
            } else if (result.status === 'running') {
              authorizeMsg.textContent = 'Connected.';
            } else {
              authorizeMsg.textContent = 'Status: ' + (result.status || 'unknown');
            }
            await refresh();
            rerender();
          } catch (err) {
            authorizeMsg.textContent = 'Could not start the connection: ' + err.message;
          } finally {
            setBusy(false);
          }
        }
      })
    );
    container.appendChild(connectRow);
  }

  function renderMappingSection(container, resp) {
    container.appendChild(
      el('div', { text: 'Mapping', style: 'font-weight:600;margin-top:12px;' })
    );
    container.appendChild(
      el('div', {
        text: 'Suggested tool mappings prefill below — nothing activates until you run Validate and Save. Edit the JSON directly to correct any tool, argument, or field mapping.',
        style: 'font-size:12px;opacity:0.85;'
      })
    );

    const suggestRow = el('div', { style: 'margin:6px 0;' });
    suggestRow.appendChild(
      button('Discover tools & suggest mappings', {
        onClick: async () => {
          if (!resp.binding) return;
          setBusy(true);
          try {
            const result = await apiPost('/api/calendar-ops/setup/suggest-mappings', {
              server_name: resp.binding.server_name
            });
            const ops = {};
            (result.suggestions || []).forEach(s => {
              ops[s.operation] = { tool: s.tool };
              if (s.arguments) ops[s.operation].arguments = s.arguments;
            });
            if (!Object.keys(ops).length) {
              // A connector with no calendar-shaped tools is a real answer, and
              // a common one when the wrong server was picked. Saying so beats
              // replacing the editor with an empty mapping and no explanation.
              reportError(
                'This connector exposes no tools that look like listing calendars or events. Choose a different connector, or map the tools by hand below.'
              );
              return;
            }
            mappingText = JSON.stringify({ capability: 'calendar', operations: ops }, null, 2);
            rerender();
          } catch (err) {
            reportError('Could not discover tools: ' + err.message);
          } finally {
            setBusy(false);
          }
        }
      })
    );
    container.appendChild(suggestRow);

    if (!mappingText) {
      mappingText = JSON.stringify({ capability: 'calendar', operations: {} }, null, 2);
    }
    const textarea = el('textarea', {
      className: 'form-control',
      style: 'font-family:monospace;font-size:12px;min-height:220px;white-space:pre;',
      attrs: { spellcheck: 'false' }
    });
    textarea.value = mappingText;
    textarea.addEventListener('input', () => {
      mappingText = textarea.value;
    });
    container.appendChild(textarea);

    const resultsBox = el('div', { style: 'font-size:12px;margin-top:8px;' });
    container.appendChild(resultsBox);

    const validateRow = el('div', { style: 'margin-top:6px;' });
    validateRow.appendChild(
      button('Validate', {
        primary: true,
        onClick: async () => {
          setBusy(true);
          resultsBox.textContent = '';
          try {
            const mapping = JSON.parse(mappingText);
            const result = await apiPost('/api/calendar-ops/setup/validate', {
              workspace_id: wsId(),
              mapping
            });
            if (!result.mapping_valid) {
              resultsBox.appendChild(
                el('div', {
                  text: 'Mapping error: ' + result.mapping_error,
                  style: 'color:var(--danger,#c0392b);'
                })
              );
              return;
            }
            (result.validation_results || []).forEach(r => {
              const line = el('div', {
                text:
                  r.operation +
                  ': ' +
                  (r.success ? 'OK' : 'FAILED — ' + (r.error || 'unknown error')) +
                  (r.missing_fields && r.missing_fields.length
                    ? ' (missing: ' + r.missing_fields.join(', ') + ')'
                    : '')
              });
              resultsBox.appendChild(line);
            });
            if (result.calendars_error) {
              resultsBox.appendChild(
                el('div', { text: 'Could not list calendars: ' + result.calendars_error })
              );
            }
            lastCalendars = result.calendars || [];
            rerender();
          } catch (err) {
            resultsBox.appendChild(el('div', { text: 'Validation failed: ' + err.message }));
          } finally {
            setBusy(false);
          }
        }
      })
    );
    container.appendChild(validateRow);
  }

  // A colour is drawn only in the #RRGGBB form: it lands in a style, and a
  // connector's text is untrusted.
  const safeColor = /^#[0-9a-fA-F]{6}$/;

  function renderCalendarPicker(container, opts = {}) {
    if (!lastCalendars.length) return;
    if (opts.heading !== false) {
      container.appendChild(
        el('div', { text: 'Visible calendars', style: 'font-weight:600;margin-top:12px;' })
      );
    }
    // A connector that holds several accounts' calendars names each one's
    // account: one list, with the account as a heading over its calendars.
    const grouped = lastCalendars.some(cal => cal.account_name);
    const groups = new Map();
    lastCalendars.forEach(cal => {
      const key = grouped ? cal.account_name || 'Other' : '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(cal);
    });
    groups.forEach((cals, account) => {
      if (grouped) {
        container.appendChild(
          el('div', {
            className: 'calendar-ops-account',
            text: account,
            style: 'font-size:12px;font-weight:600;opacity:0.8;margin-top:8px;'
          })
        );
      }
      cals.forEach(cal => {
        const row = el('label', {
          className: 'calendar-ops-calendar',
          style: 'display:flex;align-items:center;gap:6px;font-size:13px;'
        });
        const checkbox = el('input', { attrs: { type: 'checkbox' } });
        checkbox.checked = selectedCalendarIds.has(cal.id);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selectedCalendarIds.add(cal.id);
          else selectedCalendarIds.delete(cal.id);
        });
        row.appendChild(checkbox);
        if (safeColor.test(cal.color || '')) {
          row.appendChild(
            el('span', {
              className: 'calendar-ops-swatch',
              attrs: { 'aria-hidden': 'true' },
              style:
                'display:inline-block;width:10px;height:10px;border-radius:50%;background:' +
                cal.color +
                ';'
            })
          );
        }
        let label = cal.name || (opts.mac ? 'Untitled calendar' : cal.id);
        if (cal.subscribed) label += ' · subscribed';
        if (cal.birthdays) label += ' · birthdays';
        row.appendChild(document.createTextNode(label));
        container.appendChild(row);
      });
    });
  }

  function renderTimeZoneInput(container, resp, opts = {}) {
    container.appendChild(
      el('div', { text: 'Display timezone', style: 'font-weight:600;margin-top:12px;' })
    );
    const tzInput = el('input', {
      className: 'form-control',
      attrs: { type: 'text', placeholder: 'e.g. America/New_York' },
      style: 'max-width:240px;'
    });
    let zone = (resp.settings && resp.settings.display_time_zone) || '';
    if (!zone && opts.prefillBrowserZone) {
      try {
        zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch (_) {
        zone = '';
      }
    }
    tzInput.value = zone;
    container.appendChild(tzInput);
    return tzInput;
  }

  function renderContextWorkspacePicker(container, resp) {
    const candidates = resp.context_workspace_candidates || [];
    if (!candidates.length) return;
    container.appendChild(
      el('div', {
        text: 'Ori workspaces Meeting Prep may read as context',
        style: 'font-weight:600;margin-top:12px;'
      })
    );
    candidates.forEach(ws => {
      const row = el('label', { style: 'display:flex;align-items:center;gap:6px;font-size:13px;' });
      const checkbox = el('input', { attrs: { type: 'checkbox' } });
      checkbox.checked = selectedContextIds.has(ws.id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedContextIds.add(ws.id);
        else selectedContextIds.delete(ws.id);
      });
      row.appendChild(checkbox);
      row.appendChild(document.createTextNode(ws.name || ws.id));
      container.appendChild(row);
    });
  }

  function renderSaveSection(container, resp) {
    const tzInput = renderTimeZoneInput(container, resp);

    renderCalendarPicker(container);
    renderContextWorkspacePicker(container, resp);

    const saveMsg = el('div', { style: 'font-size:12px;margin-top:6px;' });
    const saveRow = el('div', { style: 'margin-top:8px;' });
    saveRow.appendChild(
      button('Save', {
        primary: true,
        onClick: async () => {
          setBusy(true);
          saveMsg.textContent = '';
          try {
            const mapping = JSON.parse(mappingText);
            await apiPost('/api/calendar-ops/setup/save', {
              workspace_id: wsId(),
              mapping,
              selected_calendar_ids: Array.from(selectedCalendarIds),
              display_time_zone: tzInput.value.trim(),
              context_workspace_ids: Array.from(selectedContextIds)
            });
            saveMsg.textContent = 'Saved.';
            await refresh();
            rerender();
          } catch (err) {
            saveMsg.textContent = 'Could not save: ' + err.message;
          } finally {
            setBusy(false);
          }
        }
      })
    );
    container.appendChild(saveRow);
    container.appendChild(saveMsg);
  }

  async function selectConnector(payload) {
    setBusy(true);
    try {
      payload.workspace_id = wsId();
      await apiPost('/api/calendar-ops/setup/connector', payload);
      await refresh();
      rerender();
    } catch (err) {
      reportError('Could not select this connector: ' + err.message);
    } finally {
      setBusy(false);
    }
  }

  // --- top-level render -------------------------------------------------

  // setupWizardOwnsSetup reports whether this workspace's blueprint declares a
  // Setup Wizard. When it does, the wizard is the setup surface and this card
  // is only a status and a way in.
  function setupWizardOwnsSetup() {
    const status = window.SetupWizard?.getStatus?.();
    return Boolean(status && status.applicable);
  }

  function render(resp) {
    const { card, status, badge, body } = els();
    if (!card) return;
    // Only the legacy card renders the sections itself; when a wizard owns
    // setup this card is a status and a button. Clearing the step context here
    // unconditionally would strand the wizard's own controls the moment a
    // background refresh landed — their handlers would then act on a surface
    // the user is not looking at.
    if (!setupWizardOwnsSetup()) stepCtx = null;
    if (!resp || !resp.applicable) {
      card.hidden = true;
      return;
    }
    card.hidden = false;

    setBadge(badge, stateLabel(resp.state));
    if (status) {
      status.textContent =
        resp.binding && resp.binding.server_name
          ? 'Connector: ' + resp.binding.server_name
          : 'No connector selected yet';
    }

    if (!body) return;
    body.textContent = '';

    if (setupWizardOwnsSetup()) {
      renderWizardEntry(body, resp);
      return;
    }

    if (resp.state === 'connector_missing') {
      renderPresetSection(body, resp);
      return;
    }

    if (isMac(resp)) {
      renderMacAccessSection(body, resp);
      if (macAccess(resp) === 'allowed' && resp.state !== 'degraded')
        renderMacConfigureSection(body, resp);
      if (resp.state === 'ready') {
        body.insertBefore(
          el('div', {
            text: 'Calendar Ops is ready.',
            style: 'font-weight:600;color:var(--success,#2e7d32);'
          }),
          body.firstChild
        );
      }
      return;
    }

    if (resp.state === 'auth_required' || resp.state === 'degraded') {
      renderAuthSection(body, resp);
    }
    renderMappingSection(body, resp);
    renderSaveSection(body, resp);

    if (resp.state === 'ready') {
      body.insertBefore(
        el('div', {
          text: 'Calendar Ops is ready.',
          style: 'font-weight:600;color:var(--success,#2e7d32);'
        }),
        body.firstChild
      );
    }
  }

  // renderWizardEntry is the compact stand-in for the full card: it says where
  // setup stands and opens the wizard. It keeps no progress of its own, so
  // there is one place a user can be part-way through setup.
  function renderWizardEntry(body, resp) {
    const setup = window.SetupWizard?.getStatus?.() || {};
    const ready = setup.state === 'ready';
    const needsAttention = setup.state === 'needs_attention' || resp.state === 'degraded';
    const mac = isMac(resp);
    body.appendChild(
      el('div', {
        text: ready
          ? mac
            ? 'Calendar Ops reads the calendars on this Mac, and the connection test passed.'
            : 'Calendar Ops is connected, mapped, and tested.'
          : needsAttention
            ? 'The calendar connection stopped working. Setup can walk you through reconnecting it.'
            : mac
              ? 'Setup walks you through allowing access to the calendars on this Mac, choosing which ones Ori reads, and testing them.'
              : 'Setup walks you through choosing a connector, signing in, mapping the operations Ori needs, and testing them.',
        style: 'margin-bottom:8px;'
      })
    );
    const row = el('div', { id: 'calendarOpsSetupOpenRow' });
    row.appendChild(
      button(ready ? 'View setup' : needsAttention ? 'Repair setup' : 'Continue setup', {
        primary: !ready,
        onClick: () => window.SetupWizard?.open?.()
      })
    );
    body.appendChild(row);
  }

  // --- setup wizard steps ---------------------------------------------------
  //
  // The wizard's Calendar steps render the same sections this card used to,
  // through the same endpoints. What changes hands is ownership: the shell asks
  // the server where the workspace stands and decides when a step passes, and
  // these renderers only supply the controls for the state it is in.

  function ownsStep(step) {
    return String(step?.adapter || '') === 'calendar_ops';
  }

  // renderWhenLoaded covers the first paint: the wizard can ask for a step
  // before this module's own state has arrived. Fetching and then asking the
  // shell to redraw is what keeps that from leaving an empty step on screen
  // forever — the failure is silent, because every request involved succeeded.
  function renderWhenLoaded(ctx) {
    void refresh().then(() => {
      if (lastState) void ctx.refresh();
    });
  }

  const connectStepRenderer = {
    render(container, ctx) {
      if (!ownsStep(ctx.step)) return;
      stepCtx = ctx;
      if (!lastState) {
        renderWhenLoaded(ctx);
        return;
      }
      if (lastState.state === 'connector_missing') {
        // Existing connectors are offered alongside the shipped preset, so a
        // workspace can reuse one that is already authorized rather than
        // creating a duplicate.
        renderPresetSection(container, lastState);
        return;
      }
      if (isMac(lastState)) {
        // No sign-in for this connector: its step is the macOS permission.
        renderMacAccessSection(container, lastState);
        return;
      }
      renderAuthSection(container, lastState);
    },
    primaryLabel(ctx) {
      if (!ownsStep(ctx.step)) return '';
      return lastState && lastState.state === 'connector_missing'
        ? 'Choose a connector to continue'
        : 'Check again';
    },
    disablePrimary(ctx) {
      // Until a connector is chosen, this step's own buttons are the action.
      return ownsStep(ctx.step) && Boolean(lastState) && lastState.state === 'connector_missing';
    }
  };

  const configureStepRenderer = {
    render(container, ctx) {
      if (!ownsStep(ctx.step)) return;
      stepCtx = ctx;
      if (!lastState) {
        renderWhenLoaded(ctx);
        return;
      }
      if (isMac(lastState)) {
        if (macAccess(lastState) !== 'allowed' || lastState.state === 'degraded') {
          // Access off, or the helper not answering: the connect step's
          // controls say what to do, and the same ones work from here.
          renderMacAccessSection(container, lastState);
          return;
        }
        renderMacConfigureSection(container, lastState);
        return;
      }
      if (lastState.state === 'connector_missing' || lastState.state === 'auth_required') {
        container.appendChild(
          el('div', {
            text: 'Connect a calendar first — this step maps what Ori may read from it.'
          })
        );
        return;
      }
      renderMappingSection(container, lastState);
      renderSaveSection(container, lastState);
    },
    primaryLabel(ctx) {
      return ownsStep(ctx.step) ? 'Check again' : '';
    }
  };

  function registerSetupSteps() {
    const wizard = window.SetupWizard;
    if (!wizard || typeof wizard.registerStepRenderer !== 'function') return;
    wizard.registerStepRenderer('capability_connect', connectStepRenderer);
    wizard.registerStepRenderer('capability_configure', configureStepRenderer);
  }

  async function refresh() {
    const id = wsId();
    if (!id) return;
    try {
      const resp = await apiGet('/api/calendar-ops/setup?workspace_id=' + encodeURIComponent(id));
      lastState = resp;
      if (isMac(resp) && macAccess(resp) !== 'allowed') {
        // Access went away (or never came): the calendars read before it are
        // read again once it is back.
        macCalendarsLoad = '';
        macTestResults = null;
      }
      render(resp);
    } catch (_) {
      // Silent: most workspaces are not Calendar Ops, and a transient fetch
      // failure shouldn't surface an error on every workspace-detail page.
    }
  }

  // waitForWorkspaceId polls briefly for window.currentWorkspaceId, then calls
  // onReady. This module loads as a plain deferred script, while
  // workspace-detail.tmpl's own bootstrap (which sets currentWorkspaceId) runs
  // from an inline `type="module"` script -- module scripts are also deferred,
  // so their relative DOMContentLoaded-listener registration order against a
  // plain defer script isn't guaranteed. A one-shot DOMContentLoaded call here
  // can fire before that global exists, silently no-op (refresh() bails on an
  // empty id), and never retry. Polling avoids depending on that ordering.
  function waitForWorkspaceId(onReady) {
    const started = Date.now();
    const attempt = () => {
      const id = (typeof window !== 'undefined' && window.currentWorkspaceId) || '';
      if (id) {
        onReady(id);
        return;
      }
      if (Date.now() - started > 5000) return; // give up quietly; not every page has a workspace
      setTimeout(attempt, 100);
    };
    attempt();
  }

  function init(id) {
    if (id) {
      workspaceId = id;
      void refresh();
      return;
    }
    waitForWorkspaceId(resolvedId => {
      workspaceId = resolvedId;
      void refresh();
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => init(), { once: true });
    } else {
      init();
    }
  }

  registerSetupSteps();

  // stateSignature is what "the Calendar picture changed" means: the derived
  // state and which connector it is about. It is compared rather than trusted
  // blindly so a redraw can be triggered exactly when the content would differ.
  function stateSignature(state) {
    if (!state) return '';
    return [
      state.state || '',
      state.binding?.server_name || '',
      state.settings?.validated ? 'v' : '',
      // The macOS permission can change outside Ori (System Settings).
      state.connector?.access || ''
    ].join('|');
  }

  // The card and the wizard show the same workspace: when setup changes, this
  // module re-reads rather than showing what was true before.
  //
  // The redraw is conditional on purpose. Asking the shell to refresh makes it
  // publish this same event again, so an unconditional redraw here would be an
  // endless loop between the two; redrawing only when the Calendar picture
  // actually changed converges after one round.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('ori:setup-status', () => {
      if (!wsId()) return;
      const before = stateSignature(lastState);
      void refresh().then(() => {
        if (stepCtx && stateSignature(lastState) !== before) void stepCtx.refresh();
      });
    });
  }

  window.CalendarOpsSetup = {
    init,
    refresh,
    render,
    _els: els,
    // The wizard step renderers, exposed so their content can be asserted
    // without standing up the dialog.
    _setupSteps: { connect: connectStepRenderer, configure: configureStepRenderer },
    _setState: state => {
      lastState = state;
    }
  };
})();

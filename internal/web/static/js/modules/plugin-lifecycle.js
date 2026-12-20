/**
 * Plugin lifecycle — the shared half of install / enable / update.
 *
 * The Plugins page and the Create Workspace wizard both put a user through the
 * same sequence: preview what a plugin will register, show that disclosure in
 * full, wait for an explicit confirmation, apply it, and report what actually
 * happened. Only the surrounding DOM differs.
 *
 * This module owns the parts that must not differ — request and error parsing,
 * the trust disclosure, and the confirm/cancel state machine — and owns no
 * page-specific markup at all. Callers supply the element the disclosure goes
 * into and the functions that talk to whichever endpoint they use.
 *
 * The state machine matters more than it looks. Two properties depend on it:
 * a confirmation can never be applied twice, and a confirmation that was
 * pending when the user navigated away can never be applied at all.
 */

const PL_STATES = {
  IDLE: 'idle',
  PREVIEWING: 'previewing',
  AWAITING_CONFIRMATION: 'awaiting_confirmation',
  APPLYING: 'applying',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
};

/**
 * request performs one lifecycle call and returns a structured result rather
 * than throwing.
 *
 * Every caller needs the same three things — did it work, what came back, and
 * what to tell the user — and a rejected promise makes each of them re-derive
 * the third from an exception message. A non-JSON body (a proxy error page, a
 * truncated response) is reported as a failure with usable text instead of
 * surfacing a parse error the user cannot act on.
 */
async function plRequest(method, url, body) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      data: {},
      error: 'Ori could not reach the server. Check your connection and try again.',
      offline: true,
      cause: error
    };
  }

  const text = await response.text().catch(() => '');
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = {};
    }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      data,
      error: plErrorText(data, response.status)
    };
  }
  return { ok: true, status: response.status, data, error: '' };
}

function plErrorText(data, status) {
  const candidates = [data && data.error, data && data.message];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  if (status === 409) return 'This changed while you were working. Review it and try again.';
  return `The request failed (${status}).`;
}

/**
 * trustModel normalizes a trust report into the four things it can disclose.
 *
 * The server's report uses Go field names; nothing downstream should have to
 * know that. Missing sections come back as empty arrays so a renderer can ask
 * about any of them without guarding first.
 */
function plTrustModel(report) {
  const list = value => (Array.isArray(value) ? value.filter(item => item != null) : []);
  const raw = report && typeof report === 'object' ? report : {};
  const field = (entry, ...names) => {
    for (const name of names) {
      if (entry && entry[name] != null) return String(entry[name]);
    }
    return '';
  };
  return {
    name: String(raw.Name || raw.name || ''),
    mcpCommands: list(raw.MCPCommands || raw.mcp_commands).map(String),
    skills: list(raw.Skills || raw.skills).map(String),
    // A workspace-surface plugin adds far more than MCP servers and skills:
    // long-lived background services, browser UI mounted inside Ori,
    // downloadable executables, and named permission scopes. Every one of
    // those is something the plugin gains and the user is agreeing to.
    services: list(raw.Services || raw.services).map(entry => ({
      id: field(entry, 'ID', 'id'),
      transport: field(entry, 'Transport', 'transport'),
      executable: field(entry, 'Executable', 'executable')
    })),
    surfaces: list(raw.Surfaces || raw.surfaces).map(entry => ({
      label: field(entry, 'Label', 'label') || field(entry, 'ID', 'id'),
      capability: field(entry, 'Capability', 'capability'),
      browserUI: Boolean(entry && (entry.BrowserUI ?? entry.browser_ui))
    })),
    capabilities: list(raw.SurfaceCapabilities || raw.surface_capabilities).map(String),
    // Scopes are permission grants. They are listed on their own, not folded
    // into a count, because "which permissions" is the question.
    scopes: list(raw.SymbolicScopes || raw.symbolic_scopes).map(String),
    artifacts: list(raw.Artifacts || raw.artifacts).map(entry => ({
      id: field(entry, 'ID', 'id'),
      platform: field(entry, 'Platform', 'platform'),
      sha256: field(entry, 'SHA256', 'sha256')
    })),
    blueprints: list(raw.Blueprints || raw.blueprints).map(String),
    homes: list(raw.AssistantProgramHomes || raw.assistant_program_homes).map(String),
    // A plugin dashboard: a full-page tab and the workspace data it reads.
    dashboard: plDashboardModel(raw.Dashboard || raw.dashboard),
    unsupported: list(raw.Unsupported || raw.unsupported).map(entry => ({
      kind: field(entry, 'kind', 'Kind'),
      detail: field(entry, 'detail', 'Detail')
    })),
    warnings: list(raw.Warnings || raw.warnings).map(String)
  };
}

/**
 * dashboardModel normalizes a plugin dashboard disclosure (the install
 * prompt's and the installed plugin's are the same shape, both built by the
 * server from the one `dashboard` declaration the broker enforces).
 */
function plDashboardModel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = (entry, ...names) => {
    for (const name of names) {
      if (entry && entry[name] != null) return String(entry[name]);
    }
    return '';
  };
  // A declared file tree: the column headings Ori adds to the Files tab on the
  // plugin's own Home. Alone it has nothing of a page; a plugin may also
  // declare a page beside it, and then the model carries both.
  const tree = raw.FileTree || raw.file_tree;
  let fileTree = null;
  if (tree && typeof tree === 'object') {
    const columns = (
      Array.isArray(tree.Columns || tree.columns) ? tree.Columns || tree.columns : []
    )
      .map(String)
      .filter(Boolean);
    if (columns.length) fileTree = { columns };
  }
  const label = text(raw, 'Label', 'label');
  if (!label) return fileTree ? { fileTree } : null;
  const reads = (Array.isArray(raw.Reads || raw.reads) ? raw.Reads || raw.reads : [])
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => ({
      id: text(entry, 'ID', 'id'),
      label: text(entry, 'Label', 'label') || text(entry, 'ID', 'id'),
      detail: text(entry, 'Detail', 'detail')
    }));
  // The screens of Ori's own the page may ask Ori to show, in Ori's words.
  const screens = (Array.isArray(raw.Screens || raw.screens) ? raw.Screens || raw.screens : [])
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => ({
      id: text(entry, 'ID', 'id'),
      label: text(entry, 'Label', 'label') || text(entry, 'ID', 'id'),
      detail: text(entry, 'Detail', 'detail')
    }))
    .filter(entry => entry.label);
  const operations = (
    Array.isArray(raw.Operations || raw.operations) ? raw.Operations || raw.operations : []
  ).map(String);
  const hosts = (Array.isArray(raw.Hosts || raw.hosts) ? raw.Hosts || raw.hosts : [])
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => ({ host: text(entry, 'Host', 'host'), reason: text(entry, 'Reason', 'reason') }))
    .filter(entry => entry.host);
  // The server sets this when the page both reads workspace data and contacts
  // outside hosts; it is recomputed here so an older payload cannot hide it.
  const sendsReads =
    Boolean(raw.SendsReads || raw.sends_reads) || (reads.length > 0 && hosts.length > 0);
  // Keys the user is asked to give Ori, each with the one host it is sent to.
  const keys = (Array.isArray(raw.Keys || raw.keys) ? raw.Keys || raw.keys : [])
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => ({
      id: text(entry, 'ID', 'id'),
      label: text(entry, 'Label', 'label') || text(entry, 'ID', 'id'),
      host: text(entry, 'Host', 'host'),
      header: text(entry, 'Header', 'header')
    }))
    .filter(entry => entry.id && entry.host);
  const page = { label, reads, screens, operations, hosts, sendsReads, keys };
  return fileTree ? { ...page, fileTree } : page;
}

const PL_SENDS_READS_NOTICE = 'This plugin can send what it reads to these services.';
// The same words as the server's plugin.DashboardScreensHeading and
// plugin.DashboardScreensNotice.
const PL_SCREENS_HEADING = 'Can ask Ori to show';
const PL_SCREENS_NOTICE = 'Ori draws that screen. The page changes nothing through it.';
// The same sentence as the server's plugin.FileTreeDisclosureSummary.
const PL_FILE_TREE_SUMMARY =
  'The Base opens on that tab. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin.';

/**
 * renderDashboardDisclosure lists a plugin dashboard in plain words: that it
 * adds a full-page tab, the tab's name, and each kind of workspace data it
 * reads; for a declared file tree, the columns it adds to the Files tab on
 * its Home; and for a plugin that declares both, the columns and then the
 * tab, each in the words it has alone. The install prompt and the plugin's
 * details page both call it.
 */
function plRenderDashboardDisclosure(dashboard) {
  const section = plCreate('div', 'plugin-trust-dashboard');
  if (dashboard.fileTree) {
    section.setAttribute('data-plugin-trust-file-tree', '');
    const treeTitle = plCreate('p', 'plugin-trust-dashboard-title');
    treeTitle.textContent = `Adds columns to the Files tab on its Base: ${dashboard.fileTree.columns.join(', ')}`;
    section.appendChild(treeTitle);
    const treeNotice = plCreate('p', 'plugin-trust-dashboard-notice');
    treeNotice.textContent = PL_FILE_TREE_SUMMARY;
    section.appendChild(treeNotice);
    if (!dashboard.label) return section;
  }
  const title = plCreate('p', 'plugin-trust-dashboard-title');
  title.textContent = `Adds a full-page tab: “${dashboard.label}”`;
  section.appendChild(title);
  const heading = plCreate('p', 'plugin-trust-dashboard-heading');
  heading.textContent = dashboard.reads.length
    ? 'Reads from the workspace it is opened in'
    : 'Reads nothing from the workspace it is opened in';
  section.appendChild(heading);
  if (dashboard.reads.length) {
    const list = plCreate('ul', 'plugin-trust-list');
    dashboard.reads.forEach(group => {
      const item = plCreate('li', '');
      const name = plCreate('strong', '');
      name.textContent = group.label;
      item.appendChild(name);
      if (group.detail) {
        const detail = plCreate('span', 'plugin-trust-dashboard-detail');
        detail.textContent = ` — ${group.detail}`;
        item.appendChild(detail);
      }
      list.appendChild(item);
    });
    section.appendChild(list);
  }
  const screens = Array.isArray(dashboard.screens) ? dashboard.screens : [];
  if (screens.length) {
    const screensHeading = plCreate('p', 'plugin-trust-dashboard-heading');
    screensHeading.textContent = PL_SCREENS_HEADING;
    section.appendChild(screensHeading);
    const screenList = plCreate('ul', 'plugin-trust-list');
    screenList.setAttribute('data-plugin-trust-screens', '');
    screens.forEach(screen => {
      const item = plCreate('li', '');
      const name = plCreate('strong', '');
      name.textContent = screen.label;
      item.appendChild(name);
      if (screen.detail) {
        const detail = plCreate('span', 'plugin-trust-dashboard-detail');
        detail.textContent = ` — ${screen.detail}`;
        item.appendChild(detail);
      }
      screenList.appendChild(item);
    });
    section.appendChild(screenList);
    const screensNotice = plCreate('p', 'plugin-trust-dashboard-notice');
    screensNotice.textContent = PL_SCREENS_NOTICE;
    section.appendChild(screensNotice);
  }
  const hosts = Array.isArray(dashboard.hosts) ? dashboard.hosts : [];
  if (hosts.length) {
    const hostsHeading = plCreate('p', 'plugin-trust-dashboard-heading');
    hostsHeading.textContent = 'Contacts these outside services';
    section.appendChild(hostsHeading);
    const hostList = plCreate('ul', 'plugin-trust-list');
    hostList.setAttribute('data-plugin-trust-hosts', '');
    hosts.forEach(entry => {
      const item = plCreate('li', '');
      const name = plCreate('strong', '');
      name.textContent = entry.host;
      item.appendChild(name);
      if (entry.reason) {
        const reason = plCreate('span', 'plugin-trust-dashboard-detail');
        reason.textContent = ` — ${entry.reason}`;
        item.appendChild(reason);
      }
      hostList.appendChild(item);
    });
    section.appendChild(hostList);
    if (dashboard.sendsReads) {
      const notice = plCreate('p', 'plugin-trust-dashboard-notice');
      notice.setAttribute('data-plugin-trust-sends-reads', '');
      notice.textContent = PL_SENDS_READS_NOTICE;
      section.appendChild(notice);
    }
  }
  const keys = Array.isArray(dashboard.keys) ? dashboard.keys : [];
  if (keys.length) {
    const keysHeading = plCreate('p', 'plugin-trust-dashboard-heading');
    keysHeading.textContent = 'Asks for these keys';
    section.appendChild(keysHeading);
    const keyList = plCreate('ul', 'plugin-trust-list');
    keyList.setAttribute('data-plugin-trust-keys', '');
    keys.forEach(entry => {
      const item = plCreate('li', '');
      const name = plCreate('strong', '');
      name.textContent = entry.label;
      item.appendChild(name);
      const where = plCreate('span', 'plugin-trust-dashboard-detail');
      where.textContent = ` — sent to ${entry.host}`;
      item.appendChild(where);
      keyList.appendChild(item);
    });
    section.appendChild(keyList);
    const keyNotice = plCreate('p', 'plugin-trust-dashboard-notice');
    keyNotice.textContent =
      'You give each key to Ori, not to the plugin. Ori keeps it in your vault and the page never sees it.';
    section.appendChild(keyNotice);
  }
  if (dashboard.operations.length) {
    const calls = plCreate('p', 'plugin-trust-value');
    calls.textContent = `Runs its own operations from the page: ${dashboard.operations.join(', ')}`;
    section.appendChild(calls);
  }
  return section;
}

function plIsEmptyTrust(model) {
  return (
    !model.dashboard &&
    model.mcpCommands.length === 0 &&
    model.skills.length === 0 &&
    model.services.length === 0 &&
    model.surfaces.length === 0 &&
    model.capabilities.length === 0 &&
    model.scopes.length === 0 &&
    model.artifacts.length === 0 &&
    model.blueprints.length === 0 &&
    model.homes.length === 0 &&
    model.unsupported.length === 0 &&
    model.warnings.length === 0
  );
}

function plCreate(tag, className) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

// A decorative snapshot, never a plugin URL. The fallback is the Plugins
// glyph from Settings, including when the browser cannot decode a snapshot.
function plIcon(record) {
  const slot = plCreate('span', 'plugin-identity-icon');
  slot.setAttribute('aria-hidden', 'true');
  const fallback = () => {
    slot.innerHTML =
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M10,2V4H8A2,2 0 0,0 6,6V8H4V10H6V14H4V16H6V18A2,2 0 0,0 8,20H10V22H12V20H16V22H18V20A2,2 0 0,0 20,18V6A2,2 0 0,0 18,4H16V2H14V4H12V2H10M8,6H18V18H8V6Z"/></svg>';
  };
  const png = record?.IconPNG ?? record?.icon_png;
  if (typeof png === 'string' && png.length <= 24576 && /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png)) {
    const image = plCreate('img', '');
    image.alt = '';
    image.addEventListener('error', fallback, { once: true });
    image.src = 'data:image/png;base64,' + png;
    slot.appendChild(image);
  } else {
    fallback();
  }
  return slot;
}

// Each section is a disclosure. `open` says whether it starts expanded.
function plSection(title, className, open = false) {
  const wrapper = plCreate('details', className);
  wrapper.open = open;
  const heading = plCreate('summary', 'ui-disclosure-title plugin-trust-section-title');
  heading.textContent = title;
  wrapper.appendChild(heading);
  return wrapper;
}

function plCount(items, label) {
  const plural = label === 'capability' ? 'capabilities' : `${label}s`;
  return `${items.length} ${items.length === 1 ? label : plural}`;
}

/**
 * trustSummary counts a trust model in one line, what can act on the machine
 * first. It is a signpost to the full report, never a replacement for it.
 */
function plTrustSummary(model) {
  const counts = [
    [model.mcpCommands, 'command'],
    [model.scopes, 'permission'],
    [model.services, 'background service'],
    [model.artifacts, 'download'],
    [model.surfaces, 'screen'],
    [model.capabilities, 'capability'],
    [model.blueprints, 'blueprint'],
    [model.homes, 'Base'],
    [model.skills, 'skill'],
    [model.unsupported, 'skipped item'],
    [model.warnings, 'warning']
  ];
  const parts = counts
    .filter(([items]) => items.length > 0)
    .map(([items, label]) => plCount(items, label));
  if (model.dashboard?.fileTree) parts.push('columns on Files');
  if (model.dashboard?.label) parts.push('1 full-page tab');
  return parts.length ? parts.join(' · ') : 'Nothing disclosed';
}

// The digest is what makes a download verifiable, so it can be taken away and
// compared. Clipboard access is optional; the digest stays readable either way.
function plCopyButton(value) {
  const button = plCreate(
    'button',
    'modern-btn modern-btn-secondary modern-btn-sm plugin-trust-copy'
  );
  button.type = 'button';
  button.textContent = 'Copy';
  button.setAttribute('aria-label', 'Copy sha256');
  button.addEventListener('click', () => {
    const written = globalThis.navigator?.clipboard?.writeText?.(value);
    if (!written) return;
    written.then(
      () => {
        button.textContent = 'Copied';
      },
      () => {
        button.textContent = 'Copy failed';
      }
    );
  });
  return button;
}

/**
 * renderTrustReport builds the complete disclosure as DOM.
 *
 * Complete is the point. This is the last thing a user sees before a plugin
 * gains the ability to run commands on their machine, so nothing here is
 * truncated: the MCP commands are the actual command lines, and the warnings
 * are shown even when they make the plugin look worse. Sections are collapsible
 * so the report can be read in a small space, but anything that runs on the
 * machine, grants a permission, was skipped or warns starts open. Only what a
 * plugin adds inside Ori starts collapsed, with its count in the summary line.
 *
 * Text goes in as textContent. A plugin manifest is third-party input, and a
 * command line rendered as markup is a command line that can carry script.
 *
 * options.summary: false leaves out the summary line, for a surface that has
 * already shown it above its decision.
 * Base setup supplies a dashboardPreview with the page's reads and screens,
 * and uses groupAdditions for one expandable inventory of passive additions.
 */
function plRenderTrustReport(report, options) {
  const model = plTrustModel(report);
  const root = plCreate('div', 'plugin-trust-report');

  if (options?.summary !== false && model.name) {
    const identity = plCreate('div', 'plugin-identity');
    identity.appendChild(plIcon(report));
    const label = plCreate('strong', '');
    label.textContent = [model.name, report.Version || report.version].filter(Boolean).join(' · ');
    identity.appendChild(label);
    const author = report.Author || report.author;
    if (author) {
      const byline = plCreate('span', 'text-muted small');
      byline.textContent = 'Manifest author: ' + author;
      identity.appendChild(byline);
    }
    root.appendChild(identity);
  }

  if (plIsEmptyTrust(model)) {
    const empty = plCreate('p', 'plugin-trust-empty');
    empty.textContent = 'This plugin registers nothing.';
    root.appendChild(empty);
    return root;
  }

  if (options?.summary !== false) {
    const summary = plCreate('p', 'plugin-trust-summary');
    summary.textContent = plTrustSummary(model);
    root.appendChild(summary);
  }

  if (model.mcpCommands.length > 0) {
    const section = plSection('Runs these commands on your computer', 'plugin-trust-section', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.mcpCommands.forEach(command => {
      const item = plCreate('li', '');
      const code = plCreate('code', '');
      code.textContent = command;
      item.appendChild(code);
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.services.length > 0) {
    const section = plSection('Runs these background services', 'plugin-trust-section', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.services.forEach(service => {
      const item = plCreate('li', '');
      const label = service.executable || service.id;
      item.textContent = service.transport ? `${label} (${service.transport})` : label;
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.artifacts.length > 0) {
    const section = plSection('Downloads and runs these files', 'plugin-trust-section', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.artifacts.forEach(artifact => {
      const item = plCreate('li', '');
      const parts = [artifact.id || 'artifact'];
      if (artifact.platform) parts.push(artifact.platform);
      // The digest is what makes the download verifiable, so it is shown
      // rather than summarized away.
      if (artifact.sha256) parts.push(`sha256 ${artifact.sha256}`);
      const label = plCreate('span', '');
      label.textContent = parts.join(' · ');
      item.appendChild(label);
      if (artifact.sha256) item.appendChild(plCopyButton(artifact.sha256));
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.scopes.length > 0) {
    // Permission grants, listed individually. Folding these into a count would
    // be the single most misleading thing this panel could do.
    const section = plSection('Grants these permissions', 'plugin-trust-section is-warning', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.scopes.forEach(scope => {
      const item = plCreate('li', '');
      item.textContent = scope;
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.dashboard) {
    // Base setup can show the same reads and screens visually. Only the
    // duplicate prose folds, never outside contact, keys or service calls.
    const { hosts, sendsReads, keys, operations } = model.dashboard;
    const preview =
      !hosts?.length && !sendsReads && !keys?.length && !operations?.length
        ? options?.dashboardPreview
        : null;
    if (preview) root.appendChild(preview);
    const { fileTree, label } = model.dashboard;
    // The page is named by its own label ("the Songs page"), one name for it.
    let title = label ? `Adds the ${label} page` : 'Adds a full-page tab';
    if (fileTree)
      title = label ? `Adds columns to Files and the ${label} page` : 'Adds columns to Files';
    const section = plSection(
      preview ? 'Full tab details' : title,
      'plugin-trust-section',
      !preview
    );
    section.appendChild(plRenderDashboardDisclosure(model.dashboard));
    root.appendChild(section);
  }

  if (model.surfaces.length > 0) {
    const section = plSection('Adds these screens inside Ori', 'plugin-trust-section');
    const list = plCreate('ul', 'plugin-trust-list');
    model.surfaces.forEach(surface => {
      const item = plCreate('li', '');
      item.textContent = surface.browserUI
        ? `${surface.label} (runs its own web page inside Ori)`
        : surface.label;
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.capabilities.length > 0) {
    const section = plSection('Adds these workspace capabilities', 'plugin-trust-section');
    const value = plCreate('p', 'plugin-trust-value');
    value.textContent = model.capabilities.join(', ');
    section.appendChild(value);
    root.appendChild(section);
  }

  const additions = [
    [model.blueprints, 'blueprint', 'Adds these blueprints'],
    [model.homes, 'Base', model.homes.length === 1 ? 'Adds this Base' : 'Adds these Bases'],
    [model.skills, 'skill', model.skills.length === 1 ? 'Adds this skill' : 'Adds these skills']
  ].filter(([items]) => items.length);
  let grouped;
  if (options?.groupAdditions && additions.length > 1) {
    const counts = additions.map(([items, name]) => plCount(items, name));
    grouped = plSection(`Adds ${counts.join(' · ')}`, 'plugin-trust-section');
    root.appendChild(grouped);
  }
  for (const [items, , title] of additions) {
    const section = grouped || plSection(title, 'plugin-trust-section');
    const value = plCreate('p', 'plugin-trust-value');
    if (grouped) {
      const heading = plCreate('strong', '');
      heading.textContent = title + ' — ';
      value.appendChild(heading);
    }
    const names = plCreate('span', '');
    names.textContent = items.join(', ');
    value.appendChild(names);
    section.appendChild(value);
    if (!grouped) root.appendChild(section);
  }

  if (model.unsupported.length > 0) {
    const section = plSection('Skipped — not supported yet', 'plugin-trust-section', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.unsupported.forEach(entry => {
      const item = plCreate('li', '');
      item.textContent = entry.detail ? `${entry.kind}: ${entry.detail}` : entry.kind;
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  if (model.warnings.length > 0) {
    const section = plSection('Warnings', 'plugin-trust-section is-warning', true);
    const list = plCreate('ul', 'plugin-trust-list');
    model.warnings.forEach(warning => {
      const item = plCreate('li', 'plugin-trust-warning');
      item.textContent = warning;
      list.appendChild(item);
    });
    section.appendChild(list);
    root.appendChild(section);
  }

  return root;
}

/**
 * createFlow builds the confirm-gated state machine for one lifecycle action.
 *
 * options.preview() and options.apply() are the caller's two calls; both
 * return a plRequest-shaped result. onState(state, payload) is invoked on
 * every transition so a surface can re-render without tracking state itself.
 *
 * The invariants this exists to hold:
 *
 *   - apply() runs at most once per confirmation. A double-click, a repeated
 *     Enter, or an impatient second press cannot install a plugin twice.
 *   - apply() never runs without preview() having returned first, so the user
 *     has always been shown what they are agreeing to.
 *   - cancel() and invalidate() make a pending confirmation unusable. The
 *     difference is intent: cancel is the user's, invalidate is the
 *     surface's (the modal closed, the selection changed), and an invalidated
 *     flow reports nothing back because nobody is there to read it.
 */
function plCreateFlow(options) {
  const settings = options || {};
  let state = PL_STATES.IDLE;
  let previewData = null;
  let generation = 0;

  const setState = (next, payload) => {
    state = next;
    if (typeof settings.onState === 'function') settings.onState(next, payload || null);
  };

  const flow = {
    get state() {
      return state;
    },
    get preview() {
      return previewData;
    },

    async start() {
      if (state === PL_STATES.PREVIEWING || state === PL_STATES.APPLYING) return null;
      const token = ++generation;
      setState(PL_STATES.PREVIEWING);
      const result = await settings.preview();
      // A response that arrived after the flow was cancelled, restarted, or
      // invalidated belongs to a question nobody is asking any more.
      if (token !== generation) return null;
      if (!result || !result.ok) {
        setState(PL_STATES.FAILED, result || null);
        return result || null;
      }
      previewData = result.data || {};
      setState(PL_STATES.AWAITING_CONFIRMATION, previewData);
      return result;
    },

    async confirm() {
      if (state !== PL_STATES.AWAITING_CONFIRMATION) return null;
      const token = ++generation;
      setState(PL_STATES.APPLYING);
      const result = await settings.apply(previewData);
      if (token !== generation) return null;
      if (!result || !result.ok) {
        setState(PL_STATES.FAILED, result || null);
        return result || null;
      }
      previewData = null;
      setState(PL_STATES.DONE, result.data || {});
      return result;
    },

    cancel() {
      generation++;
      previewData = null;
      setState(PL_STATES.CANCELLED);
    },

    // invalidate drops a pending confirmation without announcing anything.
    // Used when the surface itself goes away: the user did not decide, so
    // there is no decision to report.
    invalidate() {
      generation++;
      previewData = null;
      state = PL_STATES.IDLE;
    }
  };
  return flow;
}

// The lifecycle-position phrases every surface reports, lower-case so a
// caller can drop them into a sentence or capitalize them at the start of
// one. The Plugins page and the wizard's readiness/recovery panels all read
// from here, so "installed but disabled" cannot drift into two different
// wordings on two different screens — a real risk this shared module exists
// to remove, not just an inconvenience if it happened.
//
// Deliberately narrow: these three describe where the plugin's OWN lifecycle
// stands (on the machine, switched on or not). None of them claims anything
// about the live external application or service the plugin talks to —
// installing and enabling are prerequisites this build satisfied, not a
// verification that anything downstream works.
const PL_LIFECYCLE_LABELS = {
  NOT_INSTALLED: 'not installed',
  DISABLED: 'installed, still disabled',
  ENABLED: 'installed and enabled'
};

function plCapitalize(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * reviewedFingerprint reads the candidate identity from a preview response,
 * for the confirm request to echo. The server then installs exactly the
 * candidate that was reviewed, or refuses with plugin_changed_since_review.
 */
function plReviewedFingerprint(previewData) {
  const trust = previewData && typeof previewData === 'object' ? previewData.trust : null;
  const fingerprint = trust && (trust.Fingerprint ?? trust.fingerprint);
  return typeof fingerprint === 'string' ? fingerprint : '';
}

// Workspace pages in other tabs listen on this channel and re-read their
// surface catalog, so a disabled or removed plugin's tab and open page close
// at once rather than at the next poll.
const PL_CHANGE_CHANNEL = 'ori-plugins';

function plAnnounceChanged(name) {
  const Channel = globalThis.BroadcastChannel;
  if (typeof Channel !== 'function') return;
  try {
    const channel = new Channel(PL_CHANGE_CHANNEL);
    channel.postMessage({ type: 'plugins-changed', name: String(name || '') });
    channel.close();
  } catch (_err) {
    // A page without the channel still converges on its next catalog poll.
  }
}

window.PluginLifecycle = {
  STATES: PL_STATES,
  LIFECYCLE_LABELS: PL_LIFECYCLE_LABELS,
  CHANGE_CHANNEL: PL_CHANGE_CHANNEL,
  capitalize: plCapitalize,
  request: plRequest,
  errorText: plErrorText,
  trustModel: plTrustModel,
  isEmptyTrust: plIsEmptyTrust,
  trustSummary: plTrustSummary,
  renderTrustReport: plRenderTrustReport,
  icon: plIcon,
  dashboardModel: plDashboardModel,
  FILE_TREE_SUMMARY: PL_FILE_TREE_SUMMARY,
  SCREENS_HEADING: PL_SCREENS_HEADING,
  SCREENS_NOTICE: PL_SCREENS_NOTICE,
  renderDashboardDisclosure: plRenderDashboardDisclosure,
  reviewedFingerprint: plReviewedFingerprint,
  announceChanged: plAnnounceChanged,
  createFlow: plCreateFlow
};

// Tests for plugin-lifecycle.js — the shared confirm-gated lifecycle client.
// Inline DOM stub, no jsdom.
//
// Run with: node --test internal/web/static/js/modules/plugin-lifecycle.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.className = '';
    this.children = [];
    this.attributes = {};
    this._text = '';
  }
  get textContent() {
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(type, handler) {
    this.listeners = { ...this.listeners, [type]: handler };
  }
  descendants() {
    return this.children.flatMap(c => [c, ...c.descendants()]);
  }
  hasClass(name) {
    return String(this.className).split(/\s+/).includes(name);
  }
}

const SOURCE = readFileSync(new URL('./plugin-lifecycle.js', import.meta.url), 'utf8');

function load(fetchImpl) {
  const sandbox = {
    window: {},
    document: { createElement: tag => new FakeElement(tag) },
    console,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Promise,
    JSON,
    Error,
    fetch: fetchImpl
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'plugin-lifecycle.js' });
  return sandbox.window.PluginLifecycle;
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

// --- request parsing -------------------------------------------------------

test('a successful response comes back structured, not thrown', async () => {
  const PL = load(async () => jsonResponse(200, { installed: true }));
  const result = await PL.request('POST', '/x', { a: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { installed: true });
  assert.equal(result.error, '');
});

test('a failure reports the server message rather than an HTTP code', async () => {
  const PL = load(async () => jsonResponse(409, { error: 'required plugins are not ready' }));
  const result = await PL.request('POST', '/x');
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, 'required plugins are not ready');
});

test('a failure with no usable body still explains itself', async () => {
  const PL = load(async () => ({ ok: false, status: 502, text: async () => '<html>bad gateway' }));
  const result = await PL.request('POST', '/x');
  assert.equal(result.ok, false);
  // A proxy error page must not surface as a JSON parse error the user cannot
  // act on.
  assert.match(result.error, /failed \(502\)/);
});

test('a 409 with no message says what a conflict means', async () => {
  const PL = load(async () => jsonResponse(409, {}));
  const result = await PL.request('POST', '/x');
  assert.match(result.error, /changed while you were working/);
});

test('a network failure is reported as offline, not as a crash', async () => {
  const PL = load(async () => {
    throw new TypeError('Failed to fetch');
  });
  const result = await PL.request('POST', '/x');
  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.match(result.error, /could not reach the server/);
});

// --- trust disclosure ------------------------------------------------------

const TRUST = {
  MCPCommands: ['/usr/local/bin/thing --serve'],
  Skills: ['session-setup'],
  Unsupported: [{ kind: 'hook', detail: 'deferred' }],
  Warnings: ['the binary is missing']
};

test('the trust model normalizes both key styles and fills gaps', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const model = PL.trustModel(TRUST);
  assert.deepEqual(model.mcpCommands, ['/usr/local/bin/thing --serve']);
  assert.deepEqual(model.skills, ['session-setup']);
  // Field-by-field: the module is loaded in its own vm context, so an object
  // it built has that realm's prototype and deepEqual compares those.
  assert.equal(model.unsupported.length, 1);
  assert.equal(model.unsupported[0].kind, 'hook');
  assert.equal(model.unsupported[0].detail, 'deferred');
  assert.deepEqual(model.warnings, ['the binary is missing']);

  const empty = PL.trustModel(undefined);
  assert.equal(empty.mcpCommands.length, 0);
  assert.equal(empty.skills.length, 0);
  assert.equal(empty.unsupported.length, 0);
  assert.equal(empty.warnings.length, 0);
  assert.equal(PL.isEmptyTrust(empty), true);
});

test('review identity keeps manifest text and warnings beside a silent local icon', () => {
  const PL = load();
  const IconPNG = 'iVBORw0KGgoAAA==';
  const report = PL.renderTrustReport({
    ...TRUST,
    Name: '<track>',
    Version: '1.2',
    Author: 'DJ',
    IconPNG
  });
  const identity = report.children[0];
  assert.match(identity.textContent, /<track> · 1.2/);
  assert.match(identity.textContent, /Manifest author: DJ/);
  assert.match(report.textContent, /the binary is missing/);
  const slot = identity.children[0];
  assert.equal(slot.attributes['aria-hidden'], 'true');
  const image = slot.children[0];
  assert.equal(image.alt, '');
  assert.equal(image.src, 'data:image/png;base64,' + IconPNG);
  image.listeners.error();
  assert.match(slot.innerHTML, /<svg/);
  for (const icon_png of [
    undefined,
    'https://example.org/a.png',
    'iVBORw0KGgo" onerror=',
    'A'.repeat(25000)
  ]) {
    const root = PL.renderTrustReport({ name: 'legacy', icon_png });
    assert.match(root.textContent, /legacy.*registers nothing/);
    assert.match(root.children[0].children[0].innerHTML, /<svg/);
    assert.equal(
      root.descendants().some(node => node.tagName === 'IMG'),
      false
    );
  }
});

test('the disclosure shows every section, including the warnings', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = PL.renderTrustReport(TRUST);
  const text = report.textContent;
  // Nothing is summarized or hidden: this is the last thing a user reads
  // before a plugin can run commands on their machine.
  assert.match(text, /Runs these commands on your computer/);
  assert.match(text, /\/usr\/local\/bin\/thing --serve/);
  assert.match(text, /Adds this skill/);
  assert.match(text, /session-setup/);
  assert.match(text, /Skipped/);
  assert.match(text, /hook: deferred/);
  assert.match(text, /Warnings/);
  assert.match(text, /the binary is missing/);
});

// A workspace-surface plugin adds background services, downloadable
// executables, browser UI, and named permission scopes. The disclosure that
// omitted them was showing the user a fraction of what they were agreeing to.
test('the disclosure covers services, artifacts, permissions, and surfaces', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = PL.renderTrustReport({
    Services: [{ ID: 'demo', Transport: 'mcp_stdio', Executable: 'demo-service' }],
    Artifacts: [{ ID: 'svc', Platform: 'darwin/arm64', SHA256: 'abc123' }],
    SymbolicScopes: ['workspace.files.read', 'network.outbound'],
    Surfaces: [{ Label: 'Demo Console', Capability: 'demo-tools', BrowserUI: true }],
    SurfaceCapabilities: ['demo-tools'],
    Blueprints: ['demo-workspace']
  });
  const text = report.textContent;

  assert.match(text, /Runs these background services/);
  assert.match(text, /demo-service \(mcp_stdio\)/);
  assert.match(text, /Downloads and runs these files/);
  assert.match(text, /darwin\/arm64/);
  // The digest is what makes the download verifiable.
  assert.match(text, /sha256 abc123/);
  // Permissions are listed one by one, never folded into a count.
  assert.match(text, /Grants these permissions/);
  assert.match(text, /workspace\.files\.read/);
  assert.match(text, /network\.outbound/);
  assert.match(text, /Adds these screens inside Ori/);
  assert.match(text, /Demo Console \(runs its own web page inside Ori\)/);
  assert.match(text, /Adds these workspace capabilities/);
  assert.match(text, /Adds these blueprints/);
  assert.match(text, /demo-workspace/);
});

const FULL_REPORT = {
  MCPCommands: ['/bin/thing'],
  Services: [{ ID: 'demo', Executable: 'demo-service' }],
  Artifacts: [{ ID: 'svc', Platform: 'darwin/arm64', SHA256: 'abc123' }],
  SymbolicScopes: ['network.outbound', 'workspace.files.read'],
  Surfaces: [{ Label: 'Console' }, { Label: 'Mixer' }],
  Blueprints: ['one', 'two'],
  Skills: ['a', 'b', 'c', 'd'],
  Warnings: ['careful']
};

test('the summary line counts what is disclosed, omits zero counts and leads with risk', () => {
  const PL = load(async () => jsonResponse(200, {}));
  assert.equal(
    PL.trustSummary(PL.trustModel(FULL_REPORT)),
    '1 command · 2 permissions · 1 background service · 1 download · 2 screens · 2 blueprints · 4 skills · 1 warning'
  );
  assert.equal(PL.trustSummary(PL.trustModel({})), 'Nothing disclosed');
});

test('a tab preview keeps full wording available and never folds services, permissions or warnings', () => {
  const PL = load();
  const preview = new FakeElement('div');
  preview.textContent = 'Visible access summary';
  const render = changes =>
    PL.renderTrustReport(
      {
        ...FULL_REPORT,
        Dashboard: {
          Label: 'Songs',
          Reads: [{ ID: 'home.sheet', Label: 'Sheet rows', Detail: 'Saved numbers' }],
          ...changes
        }
      },
      { summary: false, dashboardPreview: preview }
    );
  const report = render({});
  assert.ok(report.children.includes(preview));
  const details = report.children.find(section =>
    section.textContent.startsWith('Full tab details')
  );
  assert.equal(details.open, false);
  assert.match(details.textContent, /Sheet rows — Saved numbers/);
  for (const title of [
    'Runs these background services',
    'Downloads and runs these files',
    'Grants these permissions',
    'Warnings'
  ]) {
    assert.equal(report.children.find(section => section.textContent.startsWith(title)).open, true);
  }
  for (const extra of [
    { Hosts: [{ Host: 'music.example' }] },
    { Keys: [{ ID: 'api', Host: 'music.example', Label: 'Key' }] },
    { Operations: ['read.metadata'] },
    { SendsReads: true }
  ]) {
    const full = render(extra);
    assert.ok(!full.children.includes(preview));
    assert.equal(
      full.children.find(section => section.textContent.includes('Sheet rows')).open,
      true
    );
  }
});

test('grouping passive additions keeps every name and leaves skipped items outside', () => {
  const PL = load();
  const report = PL.renderTrustReport(
    {
      Blueprints: ['Studio', 'Song'],
      AssistantProgramHomes: ['My Base'],
      Skills: ['<b>skill</b>'],
      Unsupported: [{ Kind: 'hook', Detail: 'Not supported' }]
    },
    { summary: false, groupAdditions: true }
  );
  const [inventory, skipped] = report.children;
  assert.equal(inventory.children[0].textContent, 'Adds 2 blueprints · 1 Base · 1 skill');
  assert.equal(inventory.open, false);
  assert.match(inventory.textContent, /Studio, Song.*My Base.*<b>skill<\/b>/);
  assert.equal(skipped.open, true);
  assert.match(skipped.textContent, /Not supported/);
});

test('the report leads with the summary unless a surface already showed it', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const first = PL.renderTrustReport(FULL_REPORT).children[0];
  assert.equal(first.className, 'plugin-trust-summary');
  const without = PL.renderTrustReport(FULL_REPORT, { summary: false }).children[0];
  assert.notEqual(without.className, 'plugin-trust-summary');
});

test('anything that acts on the machine starts open; what is added inside Ori starts closed', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = PL.renderTrustReport(FULL_REPORT, { summary: false });
  const sections = Object.fromEntries(
    report.children.map(section => [section.children[0].textContent, section.open])
  );
  assert.deepEqual(sections, {
    'Runs these commands on your computer': true,
    'Runs these background services': true,
    'Downloads and runs these files': true,
    'Grants these permissions': true,
    'Adds these screens inside Ori': false,
    'Adds these blueprints': false,
    'Adds these skills': false,
    Warnings: true
  });
  for (const section of report.children) {
    assert.equal(section.tagName, 'DETAILS');
    assert.equal(section.children[0].tagName, 'SUMMARY');
  }
});

test('a download row carries its digest and a button that copies it', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = PL.renderTrustReport({ Artifacts: [{ ID: 'svc', SHA256: 'abc123' }] });
  const copy = report.descendants().find(node => node.hasClass('plugin-trust-copy'));
  assert.equal(copy.tagName, 'BUTTON');
  assert.equal(copy.type, 'button');
  assert.equal(copy.attributes['aria-label'], 'Copy sha256');
  // No clipboard here: the click does nothing and the digest stays readable.
  copy.listeners.click();
  assert.equal(copy.textContent, 'Copy');
  assert.match(report.textContent, /sha256 abc123/);
  const plain = PL.renderTrustReport({ Artifacts: [{ ID: 'svc' }] });
  assert.equal(plain.descendants().filter(node => node.hasClass('plugin-trust-copy')).length, 0);
});

// A content-only Home provider adds a Home and a skill. The Home is the thing
// the user is installing it for, so it is disclosed rather than dropped.
test('the disclosure names the Bases a plugin adds', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    AssistantProgramHomes: ['music-home — Studio Base'],
    Skills: ['music-home-skill']
  };
  const text = PL.renderTrustReport(report).textContent;
  assert.match(text, /Adds this Base/);
  assert.match(text, /music-home — Studio Base/);
  assert.match(
    PL.renderTrustReport({ AssistantProgramHomes: ['a', 'b'] }).textContent,
    /Adds these Bases/
  );
  assert.equal(PL.isEmptyTrust(PL.trustModel({ AssistantProgramHomes: ['home'] })), false);
});

// home-song-tree R6: a declared file tree is said as columns on the Files tab
// of the plugin's Home, with their headings, that the Home opens on that tab
// and that Ori draws it; nothing of a page (tab, reads, hosts) is listed.
test('the disclosure words a declared file tree as columns on Files', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = { Dashboard: { FileTree: { Columns: ['Last saved', '<i>Tempo</i>'] } } };
  const model = PL.trustModel(report);
  assert.equal(PL.isEmptyTrust(model), false);
  assert.equal(PL.trustSummary(model), 'columns on Files');
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  assert.match(text, /Adds columns to the Files tab on its Base: Last saved, <i>Tempo<\/i>/);
  assert.match(
    text,
    /The Base opens on that tab\. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin\./
  );
  assert.doesNotMatch(text, /full-page tab|Reads (nothing )?from the workspace/);
  assert.ok(
    !root.descendants().some(node => node.tagName === 'I'),
    'headings are text, not markup'
  );
  assert.equal(
    root
      .descendants()
      .find(node => node.tagName === 'DETAILS' && /columns to Files/.test(node.textContent)).open,
    true
  );
  // The installed record's lower-case shape normalizes the same way; a tree
  // with no columns is nothing to describe.
  assert.equal(
    JSON.stringify(PL.dashboardModel({ file_tree: { columns: ['Tempo'] } })),
    JSON.stringify({ fileTree: { columns: ['Tempo'] } })
  );
  assert.equal(PL.dashboardModel({ FileTree: { Columns: [] } }), null);
});

// A plugin may declare a page beside its file tree. The disclosure says both,
// each in the words it has alone: the columns Ori draws first, then the tab
// and everything it reads.
test('the disclosure words a tab beside a file tree as both', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    Dashboard: {
      FileTree: { Columns: ['Last saved', 'Tempo'] },
      Label: '<b>Songs</b>',
      Reads: [{ ID: 'home.projects', Label: 'Projects', Detail: "each project's name and stage" }]
    }
  };
  const model = PL.trustModel(report);
  assert.equal(PL.isEmptyTrust(model), false);
  assert.equal(PL.trustSummary(model), 'columns on Files · 1 full-page tab');
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  const columns = text.indexOf('Adds columns to the Files tab on its Base: Last saved, Tempo');
  const tab = text.indexOf('Adds a full-page tab: “<b>Songs</b>”');
  assert.ok(columns >= 0 && tab > columns, 'the columns come before the tab');
  assert.match(text, /The Base opens on that tab\. Ori draws it/);
  assert.match(text, /Reads from the workspace it is opened in/);
  assert.match(text, /Projects — each project's name and stage/);
  assert.ok(!root.descendants().some(node => node.tagName === 'B'));
  const section = root
    .descendants()
    .find(
      node =>
        node.tagName === 'DETAILS' &&
        /columns to Files and the <b>Songs<\/b> page/.test(node.textContent)
    );
  assert.equal(section.open, true, 'what the page reads starts open');
  // The installed record's lower-case shape carries both too.
  assert.equal(
    JSON.stringify(
      PL.dashboardModel({ label: 'Songs', reads: [], file_tree: { columns: ['Tempo'] } })
    ),
    JSON.stringify({
      label: 'Songs',
      reads: [],
      screens: [],
      operations: [],
      hosts: [],
      sendsReads: false,
      keys: [],
      fileTree: { columns: ['Tempo'] }
    })
  );
  // A tree with no columns beside a page is just the page.
  assert.equal(
    PL.dashboardModel({ Label: 'Songs', FileTree: { Columns: [] } }).fileTree,
    undefined
  );
});

// Plugin dashboards PRD 14: the prompt says the plugin adds a full-page tab,
// names it, and lists each data group in plain words; the section starts open
// because what a page reads is access being granted.
test('the disclosure lists a dashboard tab and each group it reads in plain words', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    Dashboard: {
      Label: '<b>Releases</b>',
      Reads: [
        { ID: 'home.projects', Label: 'Projects', Detail: "each project's name and stage" },
        { ID: 'workspace.tickets', Label: 'Tickets', Detail: 'titles and status' }
      ]
    }
  };
  const model = PL.trustModel(report);
  assert.equal(PL.isEmptyTrust(model), false);
  assert.match(PL.trustSummary(model), /1 full-page tab/);
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  assert.match(text, /Adds a full-page tab: “<b>Releases<\/b>”/);
  assert.match(text, /Reads from the workspace it is opened in/);
  assert.match(text, /Projects — each project's name and stage/);
  assert.match(text, /Tickets — titles and status/);
  const section = root
    .descendants()
    .find(node => node.tagName === 'DETAILS' && /full-page tab/.test(node.textContent));
  assert.equal(section.open, true, 'the dashboard section must start open');
  // The label is text, not markup.
  assert.ok(!root.descendants().some(node => node.tagName === 'B'));

  const readsNothing = PL.renderTrustReport({ Dashboard: { Label: 'Board', Reads: [] } });
  assert.match(readsNothing.textContent, /Reads nothing from the workspace/);
  // The installed record's lower-case shape normalizes the same way.
  assert.equal(
    JSON.stringify(
      PL.dashboardModel({ label: 'Releases', reads: [{ id: 'workspace.files', label: 'Files' }] })
    ),
    JSON.stringify({
      label: 'Releases',
      reads: [{ id: 'workspace.files', label: 'Files', detail: '' }],
      screens: [],
      operations: [],
      hosts: [],
      sendsReads: false,
      keys: []
    })
  );
  assert.equal(PL.dashboardModel({ Label: '' }), null);
});

// A page that may ask Ori to show a screen of Ori's own: the prompt names each
// screen in Ori's words, after what the page reads, and says the page changes
// nothing through it. A page that declares none says nothing about screens.
test("the disclosure lists the screens of Ori's own a page may ask for", () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    Dashboard: {
      Label: 'Songs',
      Reads: [{ ID: 'home.projects', Label: 'Projects', Detail: "each project's name and stage" }],
      Screens: [
        {
          ID: 'home.project',
          Label: '<i>A project</i>',
          Detail: "on a Home: Ori's own screen for the project you pick on the page"
        }
      ]
    }
  };
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  const reads = text.indexOf('Reads from the workspace it is opened in');
  const heading = text.indexOf('Can ask Ori to show');
  assert.ok(reads >= 0 && heading > reads, 'the screens come after what the page reads');
  assert.match(
    text,
    /<i>A project<\/i> — on a Home: Ori's own screen for the project you pick on the page/
  );
  assert.match(text, /Ori draws that screen\. The page changes nothing through it\./);
  assert.ok(!root.descendants().some(node => node.tagName === 'I'), 'a label is text, not markup');
  assert.equal(PL.SCREENS_HEADING, 'Can ask Ori to show');
  assert.equal(PL.SCREENS_NOTICE, 'Ori draws that screen. The page changes nothing through it.');
  // The installed record's lower-case shape normalizes the same way.
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        PL.dashboardModel({
          label: 'Songs',
          screens: [{ id: 'home.project', label: 'A project', detail: 'on a Home' }, null, {}]
        }).screens
      )
    ),
    [{ id: 'home.project', label: 'A project', detail: 'on a Home' }]
  );
  const none = PL.renderTrustReport({ Dashboard: { Label: 'Board', Reads: [] } });
  assert.doesNotMatch(none.textContent, /Can ask Ori to show/);
});

// Plugin dashboards PRD 28 and 29: every outside host is listed with its
// reason under its own heading, and a page that also reads workspace data is
// said plainly to be able to send what it reads there.
test('the disclosure lists each outside host and says reads can be sent there', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    Dashboard: {
      Label: 'Releases',
      Reads: [{ ID: 'home.projects', Label: 'Projects', Detail: "each project's name and stage" }],
      Hosts: [
        { Host: 'date.nager.at', Reason: 'upcoming public holidays' },
        { Host: 'api.example.com', Reason: '<i>numbers</i>' }
      ],
      SendsReads: true
    }
  };
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  assert.match(text, /Contacts these outside services/);
  assert.match(text, /date\.nager\.at — upcoming public holidays/);
  assert.match(text, /api\.example\.com — <i>numbers<\/i>/);
  assert.match(text, /This plugin can send what it reads to these services\./);
  assert.ok(!root.descendants().some(node => node.tagName === 'I'), 'a reason is text, not markup');

  // Hosts with nothing read: listed, but no warning about sending reads.
  const quiet = PL.renderTrustReport({
    Dashboard: { Label: 'Weather', Reads: [], Hosts: [{ Host: 'api.example.com', Reason: 'r' }] }
  }).textContent;
  assert.match(quiet, /Contacts these outside services/);
  assert.doesNotMatch(quiet, /can send what it reads/);

  // An older payload without SendsReads still gets the warning.
  const model = PL.dashboardModel({ ...report.Dashboard, SendsReads: undefined });
  assert.equal(model.sendsReads, true);

  // No hosts: no heading at all.
  assert.doesNotMatch(
    PL.renderTrustReport({ Dashboard: { Label: 'Board', Reads: report.Dashboard.Reads } })
      .textContent,
    /outside services/
  );
});

// Plugin dashboards PRD 36: the install prompt lists each key and the one
// host it is sent to, and a plugin with no keys says nothing about keys.
test('the disclosure lists each key with the host it is sent to', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const report = {
    Dashboard: {
      Label: 'Holidays',
      Hosts: [{ Host: 'api.example.com', Reason: 'numbers' }],
      Keys: [
        {
          ID: 'example',
          Label: 'Example <b>API</b> key',
          Host: 'api.example.com',
          Header: 'Authorization'
        }
      ]
    }
  };
  const root = PL.renderTrustReport(report);
  const text = root.textContent;
  assert.match(text, /Asks for these keys/);
  assert.match(text, /Example <b>API<\/b> key — sent to api\.example\.com/);
  assert.match(text, /Ori keeps it in your vault and the page never sees it/);
  assert.ok(!root.descendants().some(node => node.tagName === 'B'), 'a label is text, not markup');
  assert.equal(
    JSON.stringify(PL.dashboardModel(report.Dashboard).keys),
    JSON.stringify([
      {
        id: 'example',
        label: 'Example <b>API</b> key',
        host: 'api.example.com',
        header: 'Authorization'
      }
    ])
  );
  assert.doesNotMatch(
    PL.renderTrustReport({ Dashboard: { Label: 'Board', Hosts: report.Dashboard.Hosts } })
      .textContent,
    /keys/
  );
});

// PRD 40: the confirm echoes exactly the reviewed candidate's fingerprint.
test('the reviewed fingerprint is read from a preview response', () => {
  const PL = load(async () => jsonResponse(200, {}));
  assert.equal(PL.reviewedFingerprint({ trust: { Fingerprint: 'abc' } }), 'abc');
  assert.equal(PL.reviewedFingerprint({ trust: {} }), '');
  assert.equal(PL.reviewedFingerprint(null), '');
});

// PRD 16: a change on the Plugins page is announced so open workspace pages
// re-read their tabs at once.
test('a plugin change is announced on the shared channel', () => {
  const posted = [];
  const sandbox = {
    window: {},
    document: { createElement: tag => new FakeElement(tag) },
    console,
    BroadcastChannel: class {
      constructor(name) {
        this.name = name;
      }
      postMessage(message) {
        posted.push({ name: this.name, message });
      }
      close() {
        this.closed = true;
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'plugin-lifecycle.js' });
  sandbox.window.PluginLifecycle.announceChanged('dashboard-demo');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].name, sandbox.window.PluginLifecycle.CHANGE_CHANNEL);
  assert.equal(posted[0].message.type, 'plugins-changed');
  assert.equal(posted[0].message.name, 'dashboard-demo');
  // Without the channel nothing throws.
  load(async () => jsonResponse(200, {})).announceChanged('x');
});

test('a report carrying only surfaces is not treated as empty', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const model = PL.trustModel({ SymbolicScopes: ['network.outbound'] });
  assert.equal(PL.isEmptyTrust(model), false);
  assert.doesNotMatch(
    PL.renderTrustReport({ SymbolicScopes: ['x'] }).textContent,
    /registers nothing/
  );
});

test('a plugin that registers nothing says so', () => {
  const PL = load(async () => jsonResponse(200, {}));
  assert.match(PL.renderTrustReport({}).textContent, /registers nothing/);
});

test('command lines are rendered as text, never as markup', () => {
  const PL = load(async () => jsonResponse(200, {}));
  const hostile = '<img src=x onerror="alert(1)">';
  const report = PL.renderTrustReport({ MCPCommands: [hostile] });
  const code = report.descendants().find(node => node.tagName === 'CODE');
  assert.equal(code._text, hostile);
});

// --- the confirm gate ------------------------------------------------------

function flowHarness(overrides = {}) {
  const PL = load(async () => jsonResponse(200, {}));
  const calls = { preview: 0, apply: 0 };
  const states = [];
  const flow = PL.createFlow({
    preview: async () => {
      calls.preview++;
      return overrides.preview ? overrides.preview() : { ok: true, data: { trust: TRUST } };
    },
    apply: async () => {
      calls.apply++;
      return overrides.apply
        ? overrides.apply()
        : { ok: true, data: { outcome: { completed: true } } };
    },
    onState: state => states.push(state)
  });
  return { PL, flow, calls, states };
}

test('apply never runs before a preview has returned', async () => {
  const { flow, calls } = flowHarness();
  // Confirming from idle is refused: the user has been shown nothing.
  assert.equal(await flow.confirm(), null);
  assert.equal(calls.apply, 0);

  await flow.start();
  await flow.confirm();
  assert.equal(calls.apply, 1);
});

test('a second confirmation cannot apply the action twice', async () => {
  const { flow, calls } = flowHarness();
  await flow.start();
  const [first, second] = await Promise.all([flow.confirm(), flow.confirm()]);
  assert.equal(calls.apply, 1, 'apply ran more than once');
  assert.ok(first);
  assert.equal(second, null);
});

test('cancelling makes a pending confirmation unusable', async () => {
  const { flow, calls, PL } = flowHarness();
  await flow.start();
  flow.cancel();
  assert.equal(flow.state, PL.STATES.CANCELLED);
  assert.equal(await flow.confirm(), null);
  assert.equal(calls.apply, 0);
});

test('invalidating drops a pending confirmation without announcing anything', async () => {
  const { flow, calls, states, PL } = flowHarness();
  await flow.start();
  const before = states.length;
  flow.invalidate();
  // The user made no decision, so nothing is reported.
  assert.equal(states.length, before, 'invalidate emitted a state change');
  assert.equal(flow.state, PL.STATES.IDLE);
  assert.equal(await flow.confirm(), null);
  assert.equal(calls.apply, 0);
});

test('a preview that resolves after a cancel is discarded', async () => {
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  const { flow, states, PL } = flowHarness({ preview: () => pending });

  const started = flow.start();
  flow.cancel();
  release({ ok: true, data: { trust: TRUST } });
  assert.equal(await started, null, 'a stale preview was accepted');
  // The last state is the cancel, not a confirmation prompt for a question
  // nobody is asking any more.
  assert.equal(states[states.length - 1], PL.STATES.CANCELLED);
});

test('a failed preview reports the failure and offers nothing to confirm', async () => {
  const { flow, calls, PL } = flowHarness({
    preview: () => ({ ok: false, error: 'could not read the plugin' })
  });
  const result = await flow.start();
  assert.equal(result.ok, false);
  assert.equal(flow.state, PL.STATES.FAILED);
  assert.equal(await flow.confirm(), null);
  assert.equal(calls.apply, 0);
});

test('a failed apply leaves the flow failed rather than done', async () => {
  const { flow, PL } = flowHarness({ apply: () => ({ ok: false, error: 'enable failed' }) });
  await flow.start();
  const result = await flow.confirm();
  assert.equal(result.ok, false);
  assert.equal(flow.state, PL.STATES.FAILED);
});

test('the full happy path walks preview → confirm → done', async () => {
  const { flow, states, PL } = flowHarness();
  await flow.start();
  await flow.confirm();
  assert.deepEqual(states, [
    PL.STATES.PREVIEWING,
    PL.STATES.AWAITING_CONFIRMATION,
    PL.STATES.APPLYING,
    PL.STATES.DONE
  ]);
});

test('restarting while a preview is in flight does not stack flows', async () => {
  const { flow, calls } = flowHarness();
  const [first, second] = await Promise.all([flow.start(), flow.start()]);
  assert.equal(calls.preview, 1, 'preview ran twice');
  assert.ok(first);
  assert.equal(second, null);
});

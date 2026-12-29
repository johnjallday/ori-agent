import assert from 'node:assert/strict';
import test from 'node:test';
import {
  offersReportTags,
  hasDocumentsReview,
  renderDocumentsLook
} from './workspace-folder-first-look.js';

function fixture(t, draft = {}) {
  const elements = new Map();
  const get = name => {
    if (!elements.has(name))
      elements.set(name, {
        focus() {
          this.focused = true;
        }
      });
    return elements.get(name);
  };
  const values = new Map(),
    calls = [];
  let reloads = 0,
    reply = null;
  for (const [name, value] of Object.entries({
    localStorage: {
      getItem: key => values.get(key),
      setItem: (key, v) => values.set(key, v),
      removeItem: key => values.delete(key)
    },
    location: {
      reload() {
        reloads++;
      }
    },
    fetch: async (path, opts) => {
      calls.push([path, opts]);
      if (opts.method === 'POST') throw Error('lost reply');
      return { status: reply ? 200 : 204, json: async () => reply };
    }
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  const d = {
    workspace_id: 'ws',
    owner: 'me',
    manager: { name: 'Renamed manager' },
    brief: 'Metadata only',
    look_link: 'verified',
    ...draft
  };
  const host = {
    querySelector: get,
    close() {
      this.open = false;
    },
    showModal() {
      this.open = true;
    }
  };
  const paint = (changes = {}) => renderDocumentsLook(host, {}, { ...d, ...changes }, () => true);
  paint();
  return {
    get: k => get(`[data-documents-${k}]`),
    calls,
    paint,
    reloadCount: () => reloads,
    setReply: r => (reply = r)
  };
}

test('Documents links can open progress and recovery even without an offer or report', t => {
  const f = fixture(t);
  for (const [state, action] of [
    [{ look_link: 'new' }, 'Start first look'],
    [{ look_state: 'looking' }, 'View progress'],
    [{ look_state: 'failed', look_ticket: 'a' }, 'Open saved ticket'],
    [{ look_state: 'failed', look_failure: 'Ticket unavailable' }, 'Reload status']
  ]) {
    const draft = { everyday_documents: true, look_link: undefined, ...state };
    assert.equal(hasDocumentsReview(draft), true);
    f.paint(draft).openFirstLook(true);
    assert.equal(f.get('action').textContent, action);
  }
  assert.equal(f.paint({ look_state: 'looking' }).openFirstLook, null);
  assert.equal(hasDocumentsReview({ look_state: 'looking' }), false);
  assert.equal(hasDocumentsReview({ everyday_documents: true }), false);
  assert.equal(hasDocumentsReview({ first_look: {} }), true);
  assert.equal(f.calls.length, 0);
});

test('dismissal is scoped by owner and workspace, never hides a saved look, and does not send a request', t => {
  const f = fixture(t);
  f.paint().cue().activate();
  assert.equal(f.get('action').textContent, 'Start first look');
  f.get('dismiss').onclick();
  assert.equal(f.paint().cue(), null);
  assert.equal(f.get('action').textContent, 'Documents first look…');
  assert.equal(f.paint({ owner: 'other' }).cue().line, 'Want me to look around Documents?');
  f.paint({ look_state: 'looking' });
  assert.equal(f.get('action').textContent, 'View progress');
  assert.equal(f.get('manager').textContent, 'Renamed manager');
  assert.equal(f.calls.length, 0);
});
test('a look that waits for others is not described as running', t => {
  const f = fixture(t, { everyday_documents: true });
  const said = more => {
    const view = f.paint({ look_state: 'looking', look_ticket: 'ticket', ...more });
    return [view.cue().line, f.get('status').textContent].join(' ');
  };
  const waits = said({ look_waiting: true });
  assert.match(waits, /^Waiting to look around Documents Waiting to look\./);
  assert.doesNotMatch(waits, /Checking|Looking around/);
  assert.match(said({}), /^Looking around Documents… Checking top-level names/);
});
test('a premature Review keeps this ticket’s cue; a failed look navigates only to its saved ticket', t => {
  const f = fixture(t);
  const ready = f.paint({ look_state: 'reported', look_ticket: 'ticket' });
  ready.cue().activate();
  assert.match(f.get('status').textContent, /loading/);
  assert.match(ready.cue().line, /is ready/);
  assert.equal(
    ready.ownsReport({ workspaceID: 'ws', ticketID: 'other', state: 'reported' }),
    false
  );
  assert.equal(ready.ownsReport({ workspaceID: 'ws', ticketID: 'ticket', state: 'set_up' }), false);
  const opened = [];
  globalThis.workspaceCommand = { openTicketsView: id => opened.push(id) };
  t.after(() => delete globalThis.workspaceCommand);
  const failed = f.paint({ look_state: 'failed', look_ticket: 'ticket' });
  assert.doesNotMatch(failed.cue().line, /ready/i);
  failed.cue().activate();
  assert.deepEqual(opened, ['ticket']);
  assert.equal(f.calls.length, 0);
});

test('legacy verification sends only the reviewed token and recovers a lost reply by reading', async t => {
  const f = fixture(t, { verify_folder: 'token', look_link: undefined });
  f.paint().cue().activate();
  assert.equal(f.get('action').textContent, 'Verify Documents folder');
  f.setReply({ workspace_id: 'ws', look_link: 'verified' });
  await f.get('action').onclick();
  assert.deepEqual(
    f.calls.map(([path]) => path.split('/').at(-1)),
    ['verify-documents-folder', 'folder-manager-draft']
  );
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { verification: 'token' });
  assert.equal(f.reloadCount(), 1);
});
test('an uncertain start never resubmits and leaves a status action', async t => {
  const f = fixture(t);
  f.paint().cue().activate();
  await f.get('action').onclick();
  assert.equal(f.get('action').textContent, 'Reload status');
  await f.get('action').onclick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.reloadCount(), 1);
});

test('verified guided and hired reports offer tags without a duplicate Quick setup introduction', () => {
  const report = { look_ticket: 'ticket', look_state: 'reported' };
  assert.equal(offersReportTags(report), true);
  assert.equal(offersReportTags({ ...report, existing_report: true }), true);
  for (const extra of [
    { first_look: {} },
    { everyday_documents: true },
    { verify_folder: 'verify' },
    { look_state: 'looking' },
    { library_unavailable: true }
  ])
    assert.equal(offersReportTags({ ...report, ...extra }), false);
});

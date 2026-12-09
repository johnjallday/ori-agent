import test from 'node:test';
import assert from 'node:assert/strict';

import { attachFolderProposalCards, groupsOf, proposalStatus } from './folder-proposal-chat.js';
import {
  FOLDER_PROPOSAL_EVENT,
  countsText,
  editNewFolder,
  editProposal,
  getProposal,
  isLive,
  proposalCounts,
  proposalsFor,
  publishProposal,
  resetFolderProposals,
  reviseProposal
} from './folder-proposal-store.js';

// A DOM just big enough for the card: a tree with siblings, dataset,
// attributes, compound selectors ([attr], [attr="v"], .class, tag), events.
function fakeDoc() {
  const camel = name => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const attrOf = (node, attr) =>
    attr.startsWith('data-') ? node.dataset[camel(attr)] : node.attributes[attr];
  const matches = (node, selector) => {
    const tag = selector.match(/^[a-z]+/)?.[0];
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    for (const [, cls] of selector.matchAll(/\.([a-z-]+)/g))
      if (!node.className.split(/\s+/).includes(cls)) return false;
    return [...selector.matchAll(/\[([a-z-]+)(?:="([^"]*)")?\]/g)].every(([, attr, value]) => {
      const have = attrOf(node, attr);
      return value === undefined ? have !== undefined : have === value;
    });
  };
  const walk = (node, out) => {
    for (const kid of node.children) {
      out.push(kid);
      walk(kid, out);
    }
    return out;
  };
  const make = tag => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      dataset: {},
      attributes: {},
      children: [],
      parent: null,
      listeners: {},
      setAttribute(k, v) {
        if (k.startsWith('data-')) this.dataset[camel(k)] = String(v);
        else this.attributes[k] = String(v);
      },
      append(...kids) {
        for (const kid of kids) {
          kid.parent?.children.splice(kid.parent.children.indexOf(kid), 1);
          kid.parent = this;
          this.children.push(kid);
        }
      },
      replaceChildren() {
        for (const kid of this.children) kid.parent = null;
        this.children = [];
      },
      after(other) {
        other.parent?.children.splice(other.parent.children.indexOf(other), 1);
        other.parent = this.parent;
        this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, other);
      },
      remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      },
      get nextElementSibling() {
        const kids = this.parent?.children || [];
        return kids[kids.indexOf(this) + 1] || null;
      },
      get previousElementSibling() {
        const kids = this.parent?.children || [];
        return kids[kids.indexOf(this) - 1] || null;
      },
      querySelectorAll(selector) {
        return walk(this, []).filter(n => matches(n, selector));
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      },
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      fire(type) {
        for (const fn of this.listeners[type] || []) fn({ preventDefault() {} });
      },
      text() {
        return [this.textContent, ...this.children.map(k => k.text())].join(' ');
      }
    };
    return node;
  };
  return { createElement: make };
}

function fakeWin() {
  const events = [];
  return {
    events,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    dispatchEvent(event) {
      events.push(event);
    }
  };
}

const base = {
  id: 'p-1',
  workspace_id: 'ws',
  dir_id: 'downloads',
  source: 'Downloads',
  lead: 'Avery',
  session_id: 's-1',
  message_id: 'm-1',
  state: 'ready',
  revision: 0,
  advice: 'move',
  files: ['acme-0412.pdf', 'acme-0519.pdf', 'kyoto-hotel.pdf', 'kyoto-flights.pdf', 'scan-008.pdf'],
  paths: ['acme-0412.pdf', 'acme-0519.pdf', 'kyoto-hotel.pdf', 'kyoto-flights.pdf', 'scan-008.pdf'],
  folders: [
    { name: 'Invoices', existing: true },
    { name: 'Kyoto Trip', existing: false }
  ],
  choices: ['Invoices', 'Invoices', 'Kyoto Trip', 'Kyoto Trip', ''],
  reasons: { Invoices: 'Both are Acme invoices.', '': 'The name gives nothing to go on.' },
  expires_at: '2026-12-08T00:00:00Z'
};
const ticked = {
  ...base,
  folders: [
    { name: 'Invoices', existing: true },
    { name: 'Kyoto Trip', existing: false, ticked: true }
  ]
};

function thread(doc, ids) {
  const transcript = doc.createElement('div');
  for (const id of ids) {
    const row = doc.createElement('div');
    row.dataset.leadMessageId = id;
    row.dataset.leadSessionId = 's-1';
    transcript.append(row);
  }
  return transcript;
}

test('the card says where the proposal stands, keeping stay advice apart from no answer', () => {
  assert.equal(proposalStatus({ ...base, state: 'asking' }), 'Asking Avery…');
  assert.equal(proposalStatus(base), 'Ready to review');
  assert.equal(
    proposalStatus({ ...base, advice: 'stay', choices: ['', '', '', '', ''] }),
    'Avery recommends leaving all 5 files where they are'
  );
  assert.match(
    proposalStatus({
      ...base,
      state: 'unavailable',
      advice: '',
      notice:
        'Codex would add your global AGENTS.md instructions to the request, so nothing was sent.'
    }),
    /^No proposal\. Codex would add/
  );
  assert.equal(
    proposalStatus({ ...base, state: 'completed', outcome: { moved: 1, stayed: 4, files: [] } }),
    'Files moved 1 file · 4 stayed'
  );
  assert.equal(
    proposalStatus({ ...base, state: 'cancelled' }),
    'Cancelled in Files. Nothing moved.'
  );
  assert.match(proposalStatus({ ...base, state: 'expired' }), /^Expired/);
  // A new folder's files move only once it is ticked.
  assert.deepEqual(proposalCounts(base), { moves: 2, stays: 3, unticked: 1 });
  assert.equal(countsText(base), '2 will move · 3 will stay · 1 new folder is not ticked');
  assert.deepEqual(proposalCounts(ticked), { moves: 4, stays: 1, unticked: 0 });
  assert.equal(countsText(ticked), '4 will move · 1 will stay');
  assert.equal(
    countsText({
      ...base,
      folders: [...base.folders, { name: 'Scans', existing: false }],
      choices: ['Invoices', 'Invoices', 'Kyoto Trip', 'Kyoto Trip', 'Scans']
    }),
    '2 will move · 3 will stay · 2 new folders are not ticked'
  );
  assert.deepEqual(
    groupsOf({ ...base, choices: ['', 'Invoices', 'Kyoto Trip', 'Kyoto Trip', 'Invoices'] }).map(
      g => [g.label, g.kind, g.ticked, g.files.length, g.reason]
    ),
    [
      ['Downloads › Invoices', 'existing', false, 2, 'Both are Acme invoices.'],
      ['Downloads › Kyoto Trip', 'new', false, 2, ''],
      ['Leave in Downloads', 'stay', false, 1, 'The name gives nothing to go on.']
    ],
    'the place’s folders first, then what stays'
  );
  assert.equal(
    groupsOf({
      ...base,
      place: 'Documents',
      folders: [{ name: 'Music/Demos', existing: true }],
      choices: ['Music/Demos', '', '', '', '']
    })[0].label,
    'Documents › Music › Demos'
  );
  assert.equal(isLive('completed'), false);
  assert.equal(isLive('revising'), true);
});

test('the card hangs under the newest message, moves with it, and keeps a typed reply', () => {
  resetFolderProposals();
  const doc = fakeDoc();
  const win = fakeWin();
  const transcript = thread(doc, ['m-0', 'm-1']);
  publishProposal(base, { win });
  const row = attachFolderProposalCards(transcript, 'ws', 's-1', { doc, win });
  assert.equal(row?.dataset.leadMessageId, 'm-1');
  const card = transcript.querySelector('[data-folder-proposal-card]');
  assert.equal(row.nextElementSibling, card);
  assert.match(card.text(), /Requested from Files · 5 files selected/);
  assert.match(card.text(), /2 will move · 3 will stay · 1 new folder is not ticked/);
  assert.match(card.text(), /Downloads › Invoices\s+· 2 files/);
  assert.match(card.text(), /New folder\. Not ticked in Files yet\./);
  assert.doesNotMatch(card.text(), /Ticked in Files\./);
  assert.equal(
    card.querySelectorAll('input').length,
    1,
    'only the reply: the tick is given in Files'
  );
  assert.match(card.text(), /Review in Files/);
  assert.match(card.text(), /Both are Acme invoices./);
  assert.match(card.text(), /The name gives nothing to go on./);
  assert.doesNotMatch(card.text(), /Move \d/, 'the card has no move control');
  card.querySelector('input').value = 'Only use exi';

  // The reply came back as a newer message, not yet in the thread: the card
  // stays where it was and redraws.
  publishProposal(
    { ...base, message_id: 'm-3', revision: 1, choices: ['Invoices', 'Invoices', '', '', ''] },
    { win }
  );
  attachFolderProposalCards(transcript, 'ws', 's-1', { doc, win });
  assert.equal(transcript.querySelectorAll('[data-folder-proposal-card]').length, 1);
  assert.match(card.text(), /2 will move · 3 will stay/);
  assert.equal(card.querySelector('input').value, 'Only use exi', 'a redraw keeps the typed reply');

  // A tick given in Files shows on the card.
  publishProposal({ ...ticked, message_id: 'm-3', revision: 2 }, { win });
  attachFolderProposalCards(transcript, 'ws', 's-1', { doc, win });
  assert.match(card.text(), /4 will move · 1 will stay/);
  assert.match(card.text(), /New folder\. Ticked in Files\./);

  // Once the thread holds it, the card moves under it.
  const newest = doc.createElement('div');
  newest.dataset.leadMessageId = 'm-3';
  newest.dataset.leadSessionId = 's-1';
  transcript.append(newest);
  attachFolderProposalCards(transcript, 'ws', 's-1', { doc, win });
  assert.equal(newest.nextElementSibling, card);

  // History: no reply, no review button, the outcome as it happened.
  publishProposal(
    {
      ...base,
      message_id: 'm-3',
      revision: 2,
      state: 'completed',
      outcome: {
        moved: 1,
        stayed: 4,
        files: [{ name: 'acme-0412.pdf', result: 'moved', message: 'Moved to “Invoices”.' }],
        made: ['Downloads › Kyoto Trip']
      }
    },
    { win }
  );
  attachFolderProposalCards(transcript, 'ws', 's-1', { doc, win });
  assert.equal(card.querySelector('input'), null);
  assert.doesNotMatch(card.text(), /Review in Files/);
  assert.match(card.text(), /acme-0412\.pdf: Moved to “Invoices”\./);
  assert.match(card.text(), /Made the folder Downloads › Kyoto Trip\./);

  // Another conversation shows none of it.
  const other = thread(doc, ['m-3']);
  assert.equal(attachFolderProposalCards(other, 'ws', 's-2', { doc, win }), null);
  assert.equal(other.querySelectorAll('[data-folder-proposal-card]').length, 0);
});

function fakeFetch(responses, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body } = responses.shift();
    return { ok: status < 400, status, json: async () => body };
  };
}

test('both views publish the server’s draft, and an older read never undoes an edit', async () => {
  resetFolderProposals();
  const win = fakeWin();
  publishProposal({ ...base, revision: 2 }, { win });
  publishProposal({ ...base, revision: 1, choices: ['', '', '', '', ''] }, { win });
  assert.equal(getProposal('p-1').revision, 2, 'an older revision is ignored');
  assert.equal(win.events.at(-1).type, FOLDER_PROPOSAL_EVENT);
  assert.deepEqual(
    proposalsFor('ws', 's-1').map(p => p.id),
    ['p-1']
  );
  assert.deepEqual(proposalsFor('ws', 's-2'), []);

  // An edit posts the revision it was made on; a refusal publishes the
  // server's current draft instead.
  const calls = [];
  const fetchImpl = fakeFetch(
    [
      { body: { ...base, revision: 3, choices: ['Invoices', '', 'Kyoto Trip', 'Kyoto Trip', ''] } },
      {
        status: 409,
        body: {
          error: 'The proposal changed. Review it again.',
          proposal: { ...base, revision: 4 }
        }
      }
    ],
    calls
  );
  await editProposal(getProposal('p-1'), ['Invoices', '', 'Kyoto Trip', 'Kyoto Trip', ''], {
    win,
    fetchImpl
  });
  assert.equal(
    calls[0].url,
    '/api/workspaces/ws/directories/downloads/folder-proposals/p-1/choices'
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    revision: 2,
    choices: ['Invoices', '', 'Kyoto Trip', 'Kyoto Trip', '']
  });
  assert.equal(getProposal('p-1').revision, 3);
  await assert.rejects(
    reviseProposal(getProposal('p-1'), 'Only use existing folders', { win, fetchImpl }),
    /The proposal changed/
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    revision: 3,
    instruction: 'Only use existing folders'
  });
  assert.equal(getProposal('p-1').revision, 4, 'the refusal’s draft is shown');
  resetFolderProposals();
});

test('a new folder’s tick and name are edits of the server’s draft', async () => {
  resetFolderProposals();
  const win = fakeWin();
  publishProposal({ ...base, revision: 5 }, { win });
  const calls = [];
  const fetchImpl = fakeFetch(
    [
      { body: { ...ticked, revision: 6 } },
      {
        status: 422,
        body: {
          error: 'Downloads already has a folder called “Invoices”. Pick it with Change folder….',
          code: 'name_refused',
          proposal: { ...ticked, revision: 6 }
        }
      }
    ],
    calls
  );
  await editNewFolder(getProposal('p-1'), 'Kyoto Trip', { ticked: true }, { win, fetchImpl });
  assert.equal(
    calls[0].url,
    '/api/workspaces/ws/directories/downloads/folder-proposals/p-1/new-folder'
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    revision: 5,
    name: 'Kyoto Trip',
    ticked: true
  });
  assert.equal(getProposal('p-1').folders[1].ticked, true);
  await assert.rejects(
    editNewFolder(getProposal('p-1'), 'Kyoto Trip', { rename: 'invoices' }, { win, fetchImpl }),
    err => err.code === 'name_refused' && /already has a folder called/.test(err.message)
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    revision: 6,
    name: 'Kyoto Trip',
    rename: 'invoices'
  });
  assert.equal(getProposal('p-1').folders[1].name, 'Kyoto Trip', 'a refused name keeps the old');
  resetFolderProposals();
});

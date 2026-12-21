import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLibrarySheet,
  openLibrarySheet,
  songToolsPrerequisite
} from './map-library-sheet.js';

const offer = { key: 'ori_reaper', quest_id: 'install_ori_reaper', display_name: 'REAPER' };
const missing = { kind: 'dashboard', state: 'project_provider_unavailable', integration: offer };

test('only a live offer for a blocked song can interrupt the chooser', () => {
  for (const row of [
    { ...missing, integration: null },
    { ...missing, state: 'revoked_source' },
    { ...missing, state: 'connected' },
    { format: 'reaper' }
  ]) {
    assert.equal(songToolsPrerequisite([row], {}), null);
  }
  assert.equal(songToolsPrerequisite([missing], { readOnly: true }), null);
  assert.equal(songToolsPrerequisite([missing], {}, new Set([offer.quest_id])), null);
  assert.deepEqual(songToolsPrerequisite([missing], {}), { offer, canSkip: false });
  assert.deepEqual(songToolsPrerequisite([missing, { kind: 'setup' }], {}), {
    offer,
    canSkip: true
  });
  assert.deepEqual(songToolsPrerequisite([missing], { nextCursor: 'another-page' }), {
    offer,
    canSkip: true
  });
});

function element(tag = 'div') {
  return {
    tag,
    children: [],
    style: {},
    dataset: {},
    attrs: {},
    classList: { add() {} },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    getAttribute(name) {
      return this.attrs[name];
    },
    events: {},
    addEventListener(type, fn) {
      this.events[type] = fn;
    },
    find(predicate) {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const found = child.find(predicate);
        if (found) return found;
      }
    },
    contains(node) {
      return Boolean(this.find(child => child === node));
    },
    querySelector: () => null,
    focus() {},
    append(...nodes) {
      for (const n of nodes) {
        n.parent = this;
        this.children.push(n);
      }
    },
    prepend(...nodes) {
      for (const n of nodes) n.parent = this;
      this.children.unshift(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    },
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this);
    },
    text() {
      return [this.textContent, ...this.children.map(c => c.text())].join(' ');
    }
  };
}
const turn = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 6; i++) await turn();
};
const fakeDoc = () => ({
  body: element(),
  createElement: element,
  addEventListener() {},
  removeEventListener() {}
});
const clicker = doc => async text => {
  const node = doc.body.find(el => el.textContent === text && el.events.click);
  assert.ok(node, `missing ${text}: ${doc.body.text()}`);
  node.events.click();
  await settle();
};

// A Base of 8 songs in two folders (Albums 5, one of them Logic; Picker Songs 2,
// and one more Album) as the demo music lays them out.
function musicBase({ plan = 'join', sharing = 'on', ids = null, grant = 'ok', message = '' } = {}) {
  const digest = 'd'.repeat(64);
  // A Base never asked: the plan offers its first approval and names the hire;
  // the sharing commit turns it into "create" under that same name.
  const base = { plan, sharing };
  const albums = { key: 'newAlbums', label: 'Albums', section: 'albums', match: true, new: true };
  const picker = {
    key: 'newPicker',
    label: 'Picker Songs',
    section: 'picker',
    match: true,
    new: true
  };
  const songs = [
    ...['Album-1', 'Album-2', 'Album-3', 'Album-4', 'Album-5'].map(name => ({
      name,
      group: albums
    })),
    ...['Track-1', 'Track-2'].map(name => ({ name, group: picker })),
    { name: 'Logic Sketch', group: albums, logic: true }
  ].map((song, i) => ({ ...song, id: `e${i + 1}` }));
  const writes = [];
  const reads = [];
  const client = {
    async request(path) {
      reads.push(path);
      if (path === '/staffing')
        return {
          plan: base.plan,
          can_review_sharing: base.plan === 'none' && base.sharing === 'none',
          agent_name: ['join', 'create', 'none'].includes(base.plan) ? 'REAPER Assistant' : '',
          role_label: 'REAPER Assistant',
          message,
          sharing: { state: base.sharing, team_digest: digest }
        };
      if (path === '/summary')
        return { words: { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' } };
      if (path.startsWith('/projects?'))
        return {
          revision: 4,
          total: songs.length,
          provider_read_only: false,
          rows: songs.map(s => ({ id: s.id, name: s.name, connection: 'catalog_only' }))
        };
      const detail = path.match(/^\/projects\/(e\d+)$/);
      if (detail) {
        const song = songs.find(s => s.id === detail[1]);
        return {
          revision: 4,
          provider_read_only: false,
          row: { id: song.id, name: song.name, connection: 'catalog_only' }
        };
      }
      const activation = path.match(/^\/projects\/(e\d+)\/activation$/);
      if (activation) {
        const song = songs.find(s => s.id === activation[1]);
        return song.logic
          ? { state: 'unsupported_format' }
          : {
              state: 'review_available',
              project_files: [`${song.name}.rpp`],
              map_groups: [song.group]
            };
      }
      throw Error(path);
    },
    async post(path, body) {
      writes.push([path, body]);
      if (path === '/sharing') {
        assert.ok(body.enabled && body.first_approval && !body.hire);
        assert.equal(body.team_digest, digest);
        if (grant !== 'ok') throw new Error('Assistant sharing changed.');
        Object.assign(base, { plan: 'create', sharing: 'on' });
        return { sharing: { state: 'on', team_digest: digest } };
      }
      if (path.endsWith('/activation/review'))
        return { token: 't', project_file: body.project_file, map_choice: body.map_choice };
      if (path.endsWith('/activation/commit')) return { workspace_id: `ws-${path.split('/')[2]}` };
      if (path.endsWith('/staffing'))
        return {
          workspace_id: 'ws',
          staffing: { state: 'joined', agent_name: 'REAPER Assistant' }
        };
      throw Error(path);
    }
  };
  return { client, writes, reads, songs, digest, ids };
}

test('the review takes every song not on the map, draws two groups, and names what it leaves out', async () => {
  const doc = fakeDoc();
  const base = musicBase();
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home', homeName: 'music production' });
    await settle();
    const text = doc.body.text();
    assert.match(text, /Put 7 songs on the map/);
    assert.match(text, /Albums and Picker Songs become groups, named after their folders\./);
    assert.match(text, /Not included: Logic Sketch \(no app on this Base opens it\)/);
    assert.match(text, /REAPER Assistant joins these 7/);
    assert.ok(
      base.reads.some(
        path => path.startsWith('/projects?') && path.includes('connection=catalog_only')
      ),
      'every song not on the map yet is read'
    );
    // Flip to all directly and back: nothing is written.
    await clicker(doc)('All directly in music production');
    assert.match(doc.body.text(), /All 7 sit directly in music production\./);
    await clicker(doc)('Grouped by folder');
    assert.match(doc.body.text(), /become groups/);
    assert.deepEqual(base.writes, []);
    await clicker(doc)('Put 7 on the map');
    const reviews = base.writes.filter(([path]) => path.endsWith('/activation/review'));
    assert.equal(reviews.length, 7);
    assert.deepEqual([...new Set(reviews.map(([, body]) => body.map_choice))].sort(), [
      'newAlbums',
      'newPicker'
    ]);
    assert.equal(base.writes.filter(([path]) => path.endsWith('/staffing')).length, 7);
    assert.ok(
      base.writes.every(
        ([path]) => !path.includes('logic') && path !== '/projects/e8/activation/review'
      )
    );
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('ticked songs are the ones taken: two of one folder and one of the other make one group', async () => {
  const doc = fakeDoc();
  const base = musicBase();
  try {
    openLibrarySheet({
      doc,
      client: base.client,
      homeID: 'home',
      homeName: 'music production',
      take: { ids: ['e1', 'e2', 'e6'] }
    });
    await settle();
    const text = doc.body.text();
    assert.match(text, /Put 3 songs on the map/);
    assert.match(
      text,
      /Albums becomes a group, named after its folder\. The other 1 sits directly/
    );
    assert.ok(
      !base.reads.some(path => path.startsWith('/projects?')),
      'only the ticked songs are read'
    );
  } finally {
    currentLibrarySheet()?.close();
  }
});

// music-base-active-songs: "Add song" on a Base whose Overview asks opens the
// list with nothing ticked, so one press never puts every song on the Map.
test('choosing starts with nothing ticked and speaks of songs and the Map', async () => {
  const doc = fakeDoc();
  const base = musicBase();
  try {
    openLibrarySheet({
      doc,
      client: base.client,
      homeID: 'home',
      quiet: true,
      choose: true,
      noun: { one: 'song', many: 'songs' }
    });
    await settle();
    const text = doc.body.text();
    assert.doesNotMatch(text, /Put 7 songs on the map/);
    assert.match(text, /8 songs/);
    assert.doesNotMatch(text, /shelf/);
    const put = doc.body.find(n => n.tag === 'button' && /^Put \d+ on the map$/.test(n.text()));
    assert.ok(put, 'the list’s own button');
    assert.equal(put.text(), 'Put 0 on the map');
    assert.equal(put.disabled, true);
    assert.deepEqual(base.writes, []);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('Cancel and closing change nothing', async () => {
  const doc = fakeDoc();
  const base = musicBase();
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home' });
    await settle();
    await clicker(doc)('Cancel');
    assert.equal(currentLibrarySheet(), null);
    assert.deepEqual(base.writes, []);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('with the assistant switched off the songs go on the map with no assistant', async () => {
  const doc = fakeDoc();
  const base = musicBase();
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home', take: { ids: ['e1'] } });
    await settle();
    const toggle = doc.body.find(
      n => n.attrs?.['data-sheet-staff'] !== undefined && n.events.change
    );
    toggle.checked = false;
    toggle.events.change();
    await settle();
    assert.match(doc.body.text(), /No REAPER Assistant on this song/);
    await clicker(doc)('Put on the map');
    assert.ok(base.writes.every(([path]) => !path.endsWith('/staffing')));
    assert.equal(base.writes.length, 2);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('a Base never asked: the same press records its first approval and the first song hires the assistant', async () => {
  const doc = fakeDoc();
  const base = musicBase({ plan: 'none', sharing: 'none' });
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home', homeName: 'music production' });
    await settle();
    const text = doc.body.text();
    assert.match(text, /Hire REAPER Assistant for these 7/);
    assert.match(text, /One REAPER Assistant is made with the first song/);
    assert.match(
      text,
      /It also joins songs you put on the map from this Base later\. Turn that off in Team and settings\./
    );
    assert.doesNotMatch(text, /Review assistant sharing|Allow sharing/);
    // Opening the review granted nothing.
    assert.deepEqual(base.writes, []);
    await clicker(doc)('Put 7 on the map');
    const paths = base.writes.map(([path]) => path);
    assert.equal(paths[0], '/sharing', 'the approval comes first, once');
    assert.equal(paths.filter(path => path === '/sharing').length, 1);
    const staffed = base.writes.filter(([path]) => path.endsWith('/staffing'));
    assert.equal(staffed.length, 7);
    assert.ok(staffed.every(([, body]) => body.team_digest === base.digest));
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('a Base never asked with the switch off is granted nothing and gets no assistant', async () => {
  const doc = fakeDoc();
  const base = musicBase({ plan: 'none', sharing: 'none' });
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home', take: { ids: ['e1', 'e2'] } });
    await settle();
    const toggle = doc.body.find(n => n.attrs?.['data-sheet-staff'] === 'first' && n.events.change);
    toggle.checked = false;
    toggle.events.change();
    await settle();
    assert.match(doc.body.text(), /Nothing is approved and nobody is hired/);
    await clicker(doc)('Put 2 on the map');
    const paths = base.writes.map(([path]) => path);
    assert.ok(!paths.includes('/sharing'));
    assert.ok(paths.every(path => !path.endsWith('/staffing')));
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('sharing switched off keeps its reason and way out, offers no hire, and the songs still go on the map', async () => {
  const doc = fakeDoc();
  const base = musicBase({
    plan: 'off',
    sharing: 'off',
    message: 'Adding the shared assistant is switched off on this Base.'
  });
  try {
    openLibrarySheet({
      doc,
      client: base.client,
      homeID: 'home',
      shelfRoute: '/workspaces/base/assistant#projectLibraryProposals',
      take: { ids: ['e1'] }
    });
    await settle();
    const text = doc.body.text();
    assert.match(text, /No REAPER Assistant on this song/);
    assert.match(text, /switched off on this Base/);
    assert.match(text, /Review sharing on the Base/);
    assert.ok(!doc.body.find(n => n.attrs?.['data-sheet-staff'] !== undefined));
    await clicker(doc)('Put on the map');
    const paths = base.writes.map(([path]) => path);
    assert.ok(!paths.includes('/sharing'), 'never an inline re-grant');
    assert.ok(paths.every(path => !path.endsWith('/staffing')));
    assert.ok(paths.some(path => path.endsWith('/activation/commit')));
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('a refused first approval runs nothing and shows what changed', async () => {
  const doc = fakeDoc();
  const base = musicBase({ plan: 'none', sharing: 'none', grant: 'refused' });
  try {
    openLibrarySheet({ doc, client: base.client, homeID: 'home', take: { ids: ['e1'] } });
    await settle();
    await clicker(doc)('Put on the map');
    assert.deepEqual(
      base.writes.map(([path]) => path),
      ['/sharing']
    );
    assert.match(
      doc.body.text(),
      /What happens to the assistant changed\. Review it and press again\./
    );
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('songs already on the map of a Base never asked get the assistant with the same folded approval', async () => {
  const doc = fakeDoc();
  const digest = 'f'.repeat(64);
  const writes = [];
  let approved = false;
  const client = {
    async request(path) {
      if (path.startsWith('/projects?'))
        return path.includes('connection=catalog_only')
          ? { provider_read_only: false, rows: [] }
          : {
              provider_read_only: false,
              rows: ['a', 'b'].map(id => ({ id, name: id, connection: 'connected' }))
            };
      if (path.endsWith('/activation'))
        return { state: 'connected', workspace_id: path.split('/')[2] };
      if (path === '/staffing')
        return {
          plan: approved ? 'create' : 'none',
          agent_name: 'Song assistant',
          role_label: 'Song assistant',
          can_review_sharing: !approved,
          sharing: { state: approved ? 'on' : 'none', team_digest: digest }
        };
      if (path === '/summary') return {};
      if (path.endsWith('/staffing'))
        return { filled: false, plan: approved ? 'create' : 'none', message: 'No approval' };
      if (/^\/projects\/[ab]$/.test(path))
        return { row: { id: path.slice(10), connection: 'connected' }, workspace_id: 'ws' };
      return {};
    },
    async post(path, body) {
      writes.push(path);
      if (path === '/sharing') {
        assert.ok(body.first_approval);
        approved = true;
        return { sharing: { state: 'on', team_digest: digest } };
      }
      return { workspace_id: 'ws', staffing: { state: 'added', agent_name: 'Song assistant' } };
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home', songSetup: true });
    await settle();
    assert.doesNotMatch(doc.body.text(), /Review assistant sharing/);
    const box = doc.body.find(n => n.attrs?.['data-sheet-repair'] === 'a');
    assert.ok(box, `a repairable row: ${doc.body.text()}`);
    box.checked = true;
    box.events.change();
    await settle();
    assert.deepEqual(writes, []);
    await clicker(doc)('Add the assistant to 1');
    assert.match(doc.body.text(), /Hire Song assistant for this project/);
    await clicker(doc)('Add the assistant');
    assert.deepEqual(writes, ['/sharing', '/projects/a/staffing']);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('more songs than one press takes: the review says how many it takes and how many are left', async () => {
  const doc = fakeDoc();
  const calls = [];
  const page = (start, count, next) => ({
    revision: 1,
    total: 140,
    provider_read_only: false,
    next_cursor: next,
    rows: Array.from({ length: count }, (_, i) => ({
      id: `s${start + i}`,
      name: `Song ${start + i}`,
      connection: 'catalog_only'
    }))
  });
  const client = {
    async request(path) {
      calls.push(path);
      if (path === '/staffing') return { plan: 'unavailable', message: 'No blueprint.' };
      if (path === '/summary') return {};
      if (path.startsWith('/projects?')) {
        if (path.includes('cursor=c2')) return page(100, 50, 'c3');
        if (path.includes('cursor=c1')) return page(50, 50, 'c2');
        return page(0, 50, 'c1');
      }
      if (path.endsWith('/activation'))
        return { state: 'review_available', project_files: ['x.rpp'] };
      throw Error(path);
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home' });
    await settle();
    const text = doc.body.text();
    assert.match(text, /Put 100 projects on the map/);
    assert.match(
      text,
      /This press takes 100 projects\. 40 more are left in your list for another press\./
    );
    assert.equal(calls.filter(path => path.startsWith('/projects?')).length, 2);
    assert.match(text, /No assistant on these 100/);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('one song from its row that needs a file chosen between apps is asked for it here', async () => {
  const doc = fakeDoc();
  const writes = [];
  const client = {
    async request(path) {
      if (path === '/staffing') return { plan: 'none' };
      if (path === '/summary') return {};
      if (path === '/projects/song')
        return {
          revision: 2,
          provider_read_only: false,
          row: { id: 'song', name: 'Mixed', connection: 'catalog_only' }
        };
      if (path === '/projects/song/activation')
        return { state: 'file_choice_required', project_files: ['Mixed.rpp', 'Mixed.logicx'] };
      throw Error(path);
    },
    async post(path, body) {
      writes.push(path);
      if (path.endsWith('/review')) return { token: 't', project_file: body.project_file };
      return { workspace_id: 'ws' };
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home', entryID: 'song' });
    await settle();
    assert.match(doc.body.text(), /Which project file is Mixed\?/);
    const put = doc.body.find(n => n.attrs?.['data-sheet-put'] !== undefined);
    assert.ok(!put, 'nothing to press before a file is chosen');
    const radio = doc.body.find(n => n.value === 'Mixed.rpp' && n.events.change);
    radio.events.change();
    await settle();
    await clicker(doc)('Put on the map');
    assert.deepEqual(writes, [
      '/projects/song/activation/review',
      '/projects/song/activation/commit'
    ]);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('with only songs no app opens left, the review gives way to the list that says why', async () => {
  const doc = fakeDoc();
  const client = {
    async request(path) {
      if (path.startsWith('/projects?'))
        return {
          provider_read_only: false,
          rows: path.includes('connection=catalog_only')
            ? [{ id: 'logic', name: 'Logic Sketch', connection: 'catalog_only' }]
            : [
                { id: 'logic', name: 'Logic Sketch', connection: 'catalog_only' },
                { id: 'a', name: 'Album-1', connection: 'connected' }
              ]
        };
      if (path === '/projects/logic/activation') return { state: 'unsupported_format' };
      if (path.endsWith('/activation')) return { state: 'connected', workspace_id: 'ws-a' };
      if (path === '/staffing') return { plan: 'join', role_label: 'Song assistant' };
      if (path === '/summary') return {};
      if (path.endsWith('/staffing'))
        return { filled: true, shared: true, agent_name: 'Song assistant' };
      return {};
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home' });
    await settle();
    const text = doc.body.text();
    assert.doesNotMatch(text, /Nothing to put on the map/);
    assert.match(text, /Choose projects to put on the map/);
    assert.match(text, /Logic Sketch/);
    assert.match(text, /format the installed tools can't open/);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('a Base whose songs are all on the map opens the list to review their assistants', async () => {
  const doc = fakeDoc();
  const client = {
    async request(path) {
      if (path.startsWith('/projects?'))
        return path.includes('connection=catalog_only')
          ? { provider_read_only: false, rows: [] }
          : {
              provider_read_only: false,
              rows: ['a', 'b'].map(id => ({ id, name: id, connection: 'connected' }))
            };
      if (path.endsWith('/activation'))
        return { state: 'connected', workspace_id: path.split('/')[2] };
      if (path === '/staffing')
        return {
          plan: 'join',
          role_label: 'Song assistant',
          sharing: { team_digest: 'f'.repeat(64) }
        };
      if (path === '/summary') return {};
      if (path.endsWith('/staffing')) return { filled: false, plan: 'join' };
      return {};
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home', songSetup: true });
    await settle();
    assert.match(doc.body.text(), /no assistant yet/);
    assert.match(doc.body.text(), /Choose projects to put on the map/);
  } finally {
    currentLibrarySheet()?.close();
  }
});

for (const outcome of ['cancel', 'continue', 'skip']) {
  test(`standalone tools step: ${outcome} never places a song or leaves a picker underneath`, async () => {
    const doc = fakeDoc();
    let installed = false,
      finishReview;
    const calls = [];
    const client = {
      request: async path => {
        calls.push(path);
        if (path.startsWith('/projects?'))
          return {
            provider_read_only: false,
            rows: [
              { id: 'one', name: 'Album-1' },
              ...(outcome === 'skip' ? [{ id: 'other', name: 'Other song' }] : [])
            ]
          };
        if (path.endsWith('/activation'))
          return installed || path.includes('/other/')
            ? { state: 'review_available', project_files: ['Song.rpp'] }
            : { state: missing.state, integration_offer: offer };
        return {};
      }
    };
    try {
      openLibrarySheet({
        doc,
        client,
        homeID: 'home',
        homeName: 'Music Base',
        songSetup: true,
        reviewTools(received, opts) {
          assert.deepEqual(received, offer);
          assert.equal(opts.canSkip, outcome === 'skip');
          return new Promise(resolve => {
            finishReview = resolve;
          });
        }
      });
      await settle();
      assert.equal(typeof finishReview, 'function');
      assert.equal(doc.body.children.length, 0, 'no project picker during the install decision');
      assert.ok(!calls.includes('/proposals'));
      installed = outcome === 'continue';
      finishReview(outcome);
      await settle();
      assert.equal(
        calls.filter(p => p === '/projects/one/activation').length,
        outcome === 'cancel' ? 1 : 2
      );
      if (outcome === 'cancel') assert.equal(currentLibrarySheet(), null);
      else {
        // The review comes back on the songs it takes; a skipped integration
        // leaves its song named as left out.
        if (outcome === 'continue') assert.match(doc.body.text(), /Put Album-1 on the map/);
        if (outcome === 'skip') {
          assert.match(doc.body.text(), /Put Other song on the map/);
          assert.match(doc.body.text(), /Album-1 \(it needs the REAPER integration\)/);
        }
        assert.doesNotMatch(doc.body.text(), /Review REAPER tools/);
      }
      assert.ok(calls.every(path => !path.includes('/commit') && !path.includes('/scans')));
    } finally {
      currentLibrarySheet()?.close();
    }
  });
}

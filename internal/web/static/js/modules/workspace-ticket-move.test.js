import test from 'node:test';
import assert from 'node:assert/strict';
import {
  moveTag,
  moveTags,
  movedText,
  readTicketMoveReview,
  ticketMoveHTML,
  ticketMoveTitle,
  ticketMoveURL
} from './workspace-ticket-move.js';
import { WorkspaceFilesView } from './workspace-files-view.js';

const ticket = { workspaceId: 'desk', ticketId: 't 1', number: '#12' };
const view = {
  runnable: true,
  review: 'TOKEN',
  total: '3 folders',
  folder: { workspace_id: 'desk', dir_id: 'songs', name: 'Songs' },
  lines: [
    { into: 'Fin<b>ished', what: '2 folders', new: true },
    { into: 'Albums', what: '1 folder' }
  ],
  items: [{ path: 'Song A', into: 'Albums' }],
  songs: { songs: [] }
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('the review is asked for by ticket, and an answer without one throws its reason', async () => {
  assert.equal(ticketMoveURL(ticket), '/api/workspaces/desk/tickets/t%201/move');
  let asked;
  const read = await readTicketMoveReview(ticket, async url => {
    asked = url;
    return reply(view);
  });
  assert.equal(asked, '/api/workspaces/desk/tickets/t%201/move?review=1');
  assert.equal(read.review, 'TOKEN');
  await assert.rejects(
    readTicketMoveReview(ticket, async () =>
      reply({ runnable: false, reason: '“A” is not there.' })
    ),
    /“A” is not there/
  );
  await assert.rejects(
    readTicketMoveReview(ticket, async () => reply({}, 404)),
    error => error.status === 404
  );
});

test('only the very item in that folder is tagged', () => {
  const tags = moveTags(view);
  assert.equal(moveTag(tags, { workspaceId: 'desk', dirId: 'songs', path: 'Song A' }), 'Albums');
  assert.equal(moveTag(tags, { workspaceId: 'other', dirId: 'songs', path: 'Song A' }), '');
  assert.equal(moveTag(tags, { workspaceId: 'desk', dirId: 'songs', path: 'Song B' }), '');
  assert.equal(moveTag(null, { path: 'Song A' }), '');
  assert.equal(moveTags(null).size, 0);
});

test('the pane says what goes where, as text', () => {
  const html = ticketMoveHTML({ ...ticket, stage: 'review', view, lines: ['Close “X” first.'] });
  assert.match(
    html,
    /<li>2 folders → <b>Fin&lt;b&gt;ished<\/b> <span>\(new folder\)<\/span><\/li>/
  );
  assert.match(html, /<li>1 folder → <b>Albums<\/b><\/li>/);
  assert.match(html, /Move 3 folders<\/button>/);
  assert.match(html, /Close “X” first\./);
  assert.doesNotMatch(html, /TOKEN|disabled/);
  assert.match(
    ticketMoveHTML({ ...ticket, stage: 'review', view, busy: true }),
    /data-ticket-move disabled/
  );
  const moved = { ...ticket, stage: 'moved', message: 'Moved 3 items to Albums.' };
  assert.match(
    ticketMoveHTML({ ...moved, inReview: true }),
    /Albums\. Ticket #12 is waiting for you in Review\..*Back to ticket #12/
  );
  assert.doesNotMatch(ticketMoveHTML(moved), /waiting/);
  assert.equal(ticketMoveTitle(moved), 'Moved');
  assert.equal(ticketMoveTitle({ stage: 'back', back: 3 }), 'Put back');
  assert.equal(ticketMoveTitle({ stage: 'back', back: 0 }), 'Nothing was put back');
  assert.equal(movedText({ message: 'Moved 3 items to Albums' }), 'Moved 3 items to Albums.');
});

// A Files view with only what the review touches.
function filesView(answers) {
  const calls = [];
  const doors = [];
  const files = new WorkspaceFilesView({}, { id: 'desk' }, null, {
    moveChanged: (...args) => doors.push(['moved', ...args]),
    ticketChanged: owner => doors.push(['ticket', owner]),
    openTicket: (...args) => doors.push(['open', ...args])
  });
  files.controller = new AbortController();
  files.setTicketMove = state => (files.ticketMove = state);
  files.say = () => {};
  files.showLearned = () => {};
  files.showMovePlace = () => {};
  files.paintUndoLine = () => {};
  files.afterMove = owner => doors.push(['relist', owner]);
  files.scopedFetch = () => async (url, init) => {
    calls.push({ url, body: init?.body && JSON.parse(init.body) });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { files, calls, doors };
}

test('Move names only the review, and says the ticket waits in Review', async () => {
  const undo = { text: 'Moved 3 items to Albums', ticket: { id: 't 1' } };
  const { files, calls, doors } = filesView([
    reply(view),
    reply({ moved: 3, move_id: 'm', message: 'Moved 3 items to Albums.', in_review: true, undo })
  ]);
  await files.reviewTicketMove(ticket);
  assert.equal(files.ticketMove.stage, 'review');
  await files.runTicketMove();
  assert.deepEqual(calls[1], {
    url: '/api/workspaces/desk/tickets/t%201/move',
    body: { review: 'TOKEN' }
  });
  assert.equal(files.ticketMove.stage, 'moved');
  assert.equal(files.ticketMove.inReview, true);
  assert.equal(files.ticketMove.tags, null);
  assert.deepEqual(files.lastMove, undo);
  assert.deepEqual(doors, [
    ['moved', 'desk', 'songs'],
    ['ticket', 'desk'],
    ['relist', 'desk']
  ]);
  files.backToTicket();
  assert.deepEqual(doors.at(-1), ['open', 'desk', 't 1']);
});

test('a press that moved nothing, a stale review and a lost answer keep the review', async () => {
  const { files, calls } = filesView([
    reply(view),
    reply({ moved: 0, message: 'Nothing was moved. “Song A” stayed where it is.' }),
    new TypeError('Failed to fetch'),
    reply({ message: 'Review this move again. Nothing was moved.', code: 'review_again' }, 409),
    reply({ ...view, review: 'SECOND' })
  ]);
  await files.reviewTicketMove(ticket);
  await files.runTicketMove();
  assert.equal(files.ticketMove.stage, 'review');
  assert.match(files.ticketMove.message, /“Song A” stayed/);
  assert.ok(!files.ticketMove.busy);
  await files.runTicketMove();
  assert.match(files.ticketMove.message, /Move not confirmed/);
  await files.runTicketMove();
  assert.equal(calls.at(-1).url, '/api/workspaces/desk/tickets/t%201/move?review=1');
  assert.equal(files.ticketMove.view.review, 'SECOND');
  assert.match(files.ticketMove.message, /Review this move again/);
});

test('an open Split view is finished first, and a file click does not drop a review', async () => {
  const { files, calls } = filesView([]);
  const said = [];
  files.say = words => said.push(words);
  files.split = {};
  await files.reviewTicketMove(ticket);
  assert.deepEqual(said, ['Finish the open Split view first.']);
  assert.equal(calls.length, 0);
  files.split = null;
  files.ticketMove = { ...ticket, stage: 'review', view };
  await files.select({ id: 'x', kind: 'file' });
  assert.equal(files.ticketMove.stage, 'review');
  assert.match(said.at(-1), /Move or Cancel/);
});

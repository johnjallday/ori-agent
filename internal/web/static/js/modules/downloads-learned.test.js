import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exampleLine,
  learnedRows,
  memoryHrefHere,
  middleName,
  ruleOfferRow,
  sharedLists,
  sharedText,
  tallyLines
} from './downloads-learned.js';

// A minimal element tree: enough for a row of text and buttons.
function stubDocument() {
  const make = tag => {
    const node = {
      tag,
      textContent: '',
      className: '',
      children: [],
      attributes: {},
      value: '',
      disabled: false,
      setAttribute(name, value) {
        node.attributes[name] = value;
      },
      append(...more) {
        node.children.push(...more);
      },
      replaceChildren(...more) {
        node.children = more;
      },
      focus() {},
      querySelectorAll(selector) {
        const found = [];
        const walk = n => {
          for (const child of n.children || []) {
            if (child.tag === selector) found.push(child);
            walk(child);
          }
        };
        walk(node);
        return found;
      }
    };
    return node;
  };
  return { createElement: make };
}
const texts = node => [node.textContent, ...(node.children || []).flatMap(texts)].filter(Boolean);
const press = (row, label) =>
  row
    .querySelectorAll('button')
    .find(b => b.textContent === label)
    .onclick();
import { reportShareText } from './downloads-report.js';

test('what an ask also sends is named, and nothing is named when nothing is sent', () => {
  assert.equal(sharedText(0, 0), '');
  assert.equal(sharedText(1, 0), 'Also sent: 1 earlier decision from this folder.');
  assert.equal(sharedText(0, 3), 'Also sent: 3 rules.');
  assert.equal(
    sharedText(12, 1, true),
    'Also sent: up to 12 earlier decisions from this folder and 1 rule.'
  );
});

test('the report names what the press sends, up to the most one ask carries', () => {
  const examples = Array.from({ length: 55 }, (_, i) => ({ id: String(i) }));
  assert.equal(
    reportShareText('Avery', null),
    'Avery is sent these names and the folder names of the place you choose. Nothing moves until you press Move.'
  );
  assert.equal(
    reportShareText('Avery', { on: true, examples, rules: ['One.', 'Two.'] }),
    'Avery is sent these names and the folder names of the place you choose. Also sent: up to 40 earlier decisions from this folder and 2 rules. Nothing moves until you press Move.'
  );
  // Learning off sends no example; rules still go with every ask.
  assert.equal(
    reportShareText('Avery', { on: false, examples, rules: ['One.'] }),
    'Avery is sent these names and the folder names of the place you choose. Also sent: 1 rule. Nothing moves until you press Move.'
  );
});

test('the Inbox lists exactly the decisions and rules it will send', () => {
  const node = (tag, text = '') => {
    const children = [];
    return { tag, text, children, append: (...more) => children.push(...more) };
  };
  assert.deepEqual(sharedLists(node, { examples: [], rules: [] }), []);
  const share = {
    examples: [
      {
        name: 'hotel-receipt.pdf',
        type: '.pdf',
        folder: 'Documents/Travel/Receipts',
        changed: true
      },
      { name: 'notes.txt', type: '.txt', folder: '', changed: false }
    ],
    rules: ['Only use existing folders.']
  };
  const [line, decisions, rules] = sharedLists(node, share);
  assert.equal(line.text, 'Also sent: 2 earlier decisions from this folder and 1 rule.');
  assert.equal(decisions.children[0].text, 'Earlier decisions to send · 2');
  assert.deepEqual(
    decisions.children[1].children.map(li => li.text),
    [
      'hotel-receipt.pdf → Documents/Travel/Receipts · you changed this',
      'notes.txt → kept where it was'
    ]
  );
  assert.equal(rules.children[0].text, 'Rules to send · 1');
  assert.equal(exampleLine(share.examples[1]), 'notes.txt → kept where it was');
});

test('Learned in Downloads is one list: the tally, the rules, then the earlier decisions', () => {
  assert.deepEqual(learnedRows({ on: true, tally: {}, rules: [], examples: [] }), []);
  const rows = learnedRows({
    on: true,
    tally: {
      line: 'Last 30 suggestions: 22 kept, 5 changed, 3 left in place.',
      before: 'Before that: 15 of 30 kept.'
    },
    rules: ['Only use existing folders.'],
    examples: [
      {
        id: 'e1',
        name: 'hotel-receipt.pdf',
        destination: 'Documents / Travel / Receipts',
        at: '2026-12-16T09:00:00Z',
        changed: true
      }
    ]
  });
  assert.deepEqual(
    rows.map(r => r.kind),
    ['tally', 'heading', 'rule', 'heading', 'example']
  );
  assert.equal(rows[1].text, 'Rules · 1');
  assert.equal(rows[1].memory, true);
  assert.equal(rows[3].text, 'Earlier decisions · 1');
  assert.equal(rows[4].destination, 'Documents / Travel / Receipts');
  assert.match(rows[4].meta, / · you changed this$/);
});

test('long names shorten in the middle so the type stays visible', () => {
  assert.equal(middleName('hotel-receipt.pdf'), 'hotel-receipt.pdf');
  const long = 'Quarterly statement for the joint savings account April 2026 final.pdf';
  const short = middleName(long);
  assert.ok(Array.from(short).length <= 44, short);
  assert.match(short, /…/);
  assert.match(short, /final\.pdf$/);
});

test('the tally shows from 5 outcomes, with the earlier window once there is one', () => {
  const node = (tag, text, cls) => ({ tag, text, cls });
  assert.deepEqual(tallyLines(node, {}), []);
  assert.deepEqual(
    tallyLines(node, { line: 'Last 5 suggestions: 3 kept, 2 changed, 0 left in place.' }).map(
      n => n.text
    ),
    ['Last 5 suggestions: 3 kept, 2 changed, 0 left in place.']
  );
  assert.equal(tallyLines(node, { line: 'x', before: 'Before that: 4 of 30 kept.' }).length, 2);
});

test('the rules link goes to the Memory station of the workspace on screen', () => {
  assert.equal(
    memoryHrefHere({ pathname: '/workspaces/downloads-desk' }),
    '/workspaces/downloads-desk?station=memory'
  );
  assert.equal(memoryHrefHere({ pathname: '/settings' }), '');
});

test('an offered rule is saved only by Save rule, through Memory, as written or edited', async () => {
  const offer = {
    id: 'p-1',
    text: 'Put files whose names start with “hotel receipt” in “Documents / Travel / Receipts”.',
    reason: 'You changed the lead’s answer to this destination twice for names like these.'
  };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body && JSON.parse(init.body) });
    return new Response(JSON.stringify({ revision: 'rev-1' }), { status: 200 });
  };
  const doc = stubDocument();
  let row = ruleOfferRow({ doc, workspaceId: 'w 1', offer, fetchImpl });
  assert.ok(texts(row).includes(`Save as a rule? “${offer.text}”`));
  press(row, 'Not now');
  assert.deepEqual(calls, []);
  assert.ok(texts(row).some(t => t.includes('waits under Suggested rules in Memory')));

  row = ruleOfferRow({ doc, workspaceId: 'w 1', offer, fetchImpl });
  await press(row, 'Save rule');
  assert.deepEqual(
    calls.map(c => [c.method, c.url, c.body]),
    [
      ['GET', '/api/workspaces/w%201/memory', undefined],
      ['POST', '/api/workspaces/w%201/memory/suggestions/p-1/accept', { revision: 'rev-1' }]
    ]
  );
  assert.ok(texts(row).some(t => t.startsWith('Saved as a rule')));

  calls.length = 0;
  row = ruleOfferRow({ doc, workspaceId: 'w', offer, fetchImpl });
  press(row, 'Edit');
  const input = row.children[0].children[0];
  input.value = '  Put hotel receipts in Travel / Receipts.  ';
  await press(row, 'Save rule');
  assert.deepEqual(calls[1].body, {
    revision: 'rev-1',
    text: 'Put hotel receipts in Travel / Receipts.'
  });
});

test('a refused save says why and keeps the offer', async () => {
  const offer = { id: 'p-1', text: 'Only use existing folders.', reason: 'r' };
  const fetchImpl = async url =>
    url.endsWith('/accept')
      ? new Response(
          JSON.stringify({
            error: {
              message: 'This workspace has 20 rules, the most it can hold. Remove one first.'
            }
          }),
          { status: 409 }
        )
      : new Response(JSON.stringify({ revision: 'rev-1' }), { status: 200 });
  const row = ruleOfferRow({ doc: stubDocument(), workspaceId: 'w', offer, fetchImpl });
  await press(row, 'Save rule');
  assert.ok(
    texts(row).includes('This workspace has 20 rules, the most it can hold. Remove one first.')
  );
  assert.ok(row.querySelectorAll('button').every(b => !b.disabled));
});

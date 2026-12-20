import test from 'node:test';
import assert from 'node:assert/strict';
import { adviceReview, catalogSummary, mountSharedAssistant } from './shared-assistant.js';

test('Studio offers a single hire, reuse or questions, never automatic approval', () => {
  const plan = { studio: 'My Studio', name: 'Guide', review: 'current' };
  assert.equal(adviceReview(plan).action, 'Hire Guide for this Base');
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Use Guide');
  assert.equal(
    adviceReview({ ...plan, hired: true, assigned: true }).action,
    'Ask about the catalog'
  );
});

test('a pending profile is a retry, not an offer to hire another agent', () => {
  const plan = { name: 'Guide', review: 'current', resume: true };
  assert.equal(adviceReview(plan).action, 'Finish hire');
  assert.equal(adviceReview({ ...plan, studio: 'Studio' }).action, 'Finish hire and assign');
});

test('refreshing a stale review preserves the draft without resending it', async t => {
  const elements = [];
  const originalDocument = globalThis.document;
  t.after(() => {
    if (originalDocument) globalThis.document = originalDocument;
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(tag) {
      const element = {
        tag,
        append() {},
        replaceChildren() {},
        setAttribute() {},
        focus() {},
        addEventListener(event, callback) {
          this[event] = callback;
        }
      };
      elements.push(element);
      return element;
    }
  };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = options.body && JSON.parse(options.body);
    requests.push(body?.review || 'get');
    const review = requests.length === 1 ? 'old' : 'new';
    return {
      ok: body?.review !== 'old',
      json: async () =>
        body ? { message: 'Changed', answer: 'Answer' } : { name: 'Guide', hired: true, review }
    };
  });
  const latest = tag => elements.findLast(el => el.tag === tag);
  await mountSharedAssistant('home', document.createElement('div'));
  latest('textarea').value = 'Buffer?';
  const submit = () => latest('form').submit({ preventDefault() {} });
  await submit();
  await elements.find(el => el.textContent === 'Review again').click();
  assert.equal(latest('textarea').value, 'Buffer?');
  assert.deepEqual(requests, ['get', 'old', 'get']);
  await submit();
  assert.deepEqual(requests, ['get', 'old', 'get', 'new']);
});

test('legacy review distinguishes switching to the hire from creating one', () => {
  const plan = { studio: 'Existing', previous: 'Keeper', name: 'Guide', review: 'prior' };
  assert.equal(adviceReview(plan).action, 'Hire Guide and switch');
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Switch to Guide');
  assert.equal(adviceReview({ ...plan, notice: 'Customized' }), null);
});

test('catalog reports absent, partial and stale coverage even when empty', () => {
  const text = catalogSummary({
    results: [],
    total: 0,
    coverage: [
      { label: 'Scripts', state: 'partial' },
      { label: 'Templates', state: 'not_inspected' }
    ]
  });
  assert.match(text, /No matches/);
  assert.match(text, /Scripts: Partial/);
  assert.match(text, /Templates: Not inspected/);
  assert.match(text, /out of date/);
});

test('the hire review names the agent and model and never promises to change sharing', () => {
  const plan = { name: 'Guide 2', provider: 'claude', model: 'example', review: 'current' };
  assert.equal(adviceReview({}), null);
  assert.equal(adviceReview({ ...plan, notice: 'Read only' }), null);
  assert.equal(adviceReview(plan).action, 'Hire Guide 2');
  assert.equal(adviceReview(plan).model, 'claude · example');
  assert.match(adviceReview(plan).scope, /stays off/);
  assert.match(adviceReview({ ...plan, sharing: true }).scope, /stays on/);
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Ask about setup');
});

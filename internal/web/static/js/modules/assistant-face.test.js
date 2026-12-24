import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TYPING_HOLD_MS,
  currentFace,
  dropHop,
  hireFormFace,
  holdFace,
  hopWaiting,
  markHop,
  modelFace,
  setFace
} from './assistant-face.js';
import { JUST_HIRED_FLAG, hireModelView } from './personal-assistant-hire.js';

function element() {
  const attributes = new Map();
  return {
    writes: 0,
    getAttribute: name => (attributes.has(name) ? attributes.get(name) : null),
    hasAttribute: name => attributes.has(name),
    setAttribute(name, value) {
      this.writes += 1;
      attributes.set(name, value);
    },
    removeAttribute(name) {
      this.writes += 1;
      attributes.delete(name);
    }
  };
}

function storage() {
  const values = new Map();
  return {
    values,
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
}

test('only an answer from the server puts the face in a state', () => {
  assert.equal(modelFace({ available: true }), 'awake');
  assert.equal(modelFace({ available: false, status: 'not_configured' }), 'asleep');
  assert.equal(modelFace({ available: false, status: 'unavailable' }), 'asleep');
  for (const model of [undefined, null, {}, { available: null }])
    assert.equal(modelFace(model), '');
});

test('the hire form shows no state while the picker first loads or could not load', () => {
  assert.equal(hireFormFace(hireModelView('Atlas', { state: 'loading' })), '');
  assert.equal(hireFormFace(hireModelView('Atlas', { state: 'failed' }), 'asleep'), '');
  assert.equal(hireFormFace(hireModelView('Atlas', null), 'awake'), '');
});

test('a refused key leaves the face asleep throughout, and a saved one wakes it', () => {
  const checking = hireModelView('Atlas', { state: 'loading' });
  assert.equal(hireFormFace(checking, 'asleep'), 'asleep');
  assert.equal(hireFormFace(hireModelView('Atlas', { state: 'none' }), 'asleep'), 'asleep');
  assert.equal(
    hireFormFace(hireModelView('Atlas', { state: 'ready', modelLabel: 'M' }), 'asleep'),
    'awake'
  );
  // An awake face claims a model, so it does not outlast one that is gone.
  assert.equal(hireFormFace(checking, 'awake'), '');
});

test('setting the same face again writes nothing, so the motion is not disturbed', () => {
  const el = element();
  setFace(el, 'awake');
  setFace(el, 'awake');
  assert.equal(el.writes, 1);
  assert.equal(currentFace(el), 'awake');
  setFace(el, '');
  assert.equal(el.hasAttribute('data-assistant-face'), false);
  setFace(null, 'awake');
});

test('typing holds the face until a moment after the last key', () => {
  const el = element();
  let next = 0;
  const pending = new Map();
  const timers = {
    setTimeout(fn, ms) {
      assert.equal(ms, TYPING_HOLD_MS);
      pending.set(++next, fn);
      return next;
    },
    clearTimeout: id => pending.delete(id)
  };
  holdFace(el, timers);
  holdFace(el, timers);
  assert.equal(pending.size, 1, 'only the last key counts');
  assert.equal(el.hasAttribute('data-assistant-face-held'), true);
  [...pending.values()][0]();
  assert.equal(el.hasAttribute('data-assistant-face-held'), false);
});

test('the hop is its own signal and survives storage that throws', () => {
  const store = storage();
  store.setItem(JUST_HIRED_FLAG, '1');
  assert.equal(hopWaiting(store), false, 'the hand-over flag is not a hop');
  markHop(store);
  assert.equal(hopWaiting(store), true);
  dropHop(store);
  assert.equal(hopWaiting(store), false);
  assert.equal(store.getItem(JUST_HIRED_FLAG), '1', 'the hand-over flag is left alone');

  const broken = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    }
  };
  markHop(broken);
  dropHop(broken);
  assert.equal(hopWaiting(broken), false);
  assert.equal(hopWaiting(null), false);
});

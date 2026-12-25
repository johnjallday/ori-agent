import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inviteToDiscover,
  readEverydayReport,
  visitedEverydayWorkspace,
  deferDiscovery
} from './project-discovery.js';

const places = [
  { id: 'd', everyday_folder: 'downloads', path: '/private/file' },
  { id: 'a', quick_setup_ready_folder: 'desktop' },
  { id: 'other', name: 'Documents' }
];

function storage(t) {
  for (const key of ['sessionStorage', 'localStorage']) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
    const values = new Map();
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: {
        getItem: k => values.get(k) || null,
        setItem: (k, v) => values.set(k, v),
        entries: () => [...values.entries()]
      }
    });
  }
}

test('only a verified visit to an everyday workspace that is still present counts', t => {
  storage(t);
  const show = () => inviteToDiscover('owner', places);
  assert.equal(show(), false);
  visitedEverydayWorkspace('other', { id: 'other' });
  visitedEverydayWorkspace('d', { id: 'a' });
  assert.equal(show(), false);
  visitedEverydayWorkspace('d', { id: 'd' });
  assert.equal(show(), true);
  assert.doesNotMatch(JSON.stringify(sessionStorage.entries()), /private|other|Documents/);
  assert.equal(inviteToDiscover('owner', places.slice(1)), false);
  assert.equal(show(), false);
  visitedEverydayWorkspace('a', { id: 'a' });
  assert.equal(show(), true);
  assert.equal(inviteToDiscover('another', places), false);
  assert.deepEqual(localStorage.entries(), []);
});

test('a completed everyday result in the current HQ qualifies when read', t => {
  storage(t);
  const show = () => inviteToDiscover('report', places);
  assert.equal(show(), false);
  const done = { state: 'done', workspace_id: 'd' };
  readEverydayReport('elsewhere', [done]);
  readEverydayReport('report', [
    { ...done, state: 'looking' },
    { ...done, workspace_id: 'other' }
  ]);
  assert.equal(show(), false);
  readEverydayReport('report', [done]);
  assert.equal(show(), true);
  deferDiscovery('report');
  assert.equal(show(), false);
  assert.deepEqual(localStorage.entries(), [['ori.projects.later.v1.report', '1']]);
  assert.equal(inviteToDiscover('next', places), false);
  readEverydayReport('next', [done]);
  assert.equal(inviteToDiscover('next', places), true);
});

test('an early report read waits for the correct HQ and real workspace list', t => {
  storage(t);
  readEverydayReport('slow', [{ state: 'done', workspace_id: 'd' }]);
  assert.equal(inviteToDiscover('different', places), false);
  assert.equal(inviteToDiscover('slow', places.slice(1)), false);
  assert.equal(inviteToDiscover('slow', places), true);
  assert.equal(inviteToDiscover('slow', places), true);
  assert.equal(inviteToDiscover('slow', places.slice(1)), false);
  assert.equal(inviteToDiscover('slow', places), false);
});

test('unavailable storage never prompts or stops a visit', t => {
  storage(t);
  sessionStorage.getItem = localStorage.setItem = () => {
    throw new Error('denied');
  };
  visitedEverydayWorkspace('d', { id: 'd' });
  readEverydayReport('private', [{ state: 'done', workspace_id: 'a' }]);
  assert.equal(inviteToDiscover('private', places), false);
  deferDiscovery('private');
  assert.equal(inviteToDiscover('private', places), false);
});

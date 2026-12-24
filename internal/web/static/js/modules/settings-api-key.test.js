// Tests for how Settings reports a saved API key (saveApiKey in settings-page.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./settings-page.js', import.meta.url), 'utf8');
const start = source.indexOf('async function saveApiKey(');
const saveSource = source.slice(start, source.indexOf('\n}\n', start) + 3);

async function save(ok, body) {
  const said = [];
  const input = { value: 'made-up' };
  const context = vm.createContext({
    console: { error() {} },
    fetch: async () => ({ ok, text: async () => body }),
    document: { getElementById: () => input },
    notify: (message, type) => said.push([type, message])
  });
  vm.runInContext(saveSource, context);
  await context.saveApiKey('OpenAI', 'openai', 'openai_api_key', 'openaiApiKeyInput', 'made-up');
  return { said, left: input.value };
}

test('Settings says in words what is wrong with a refused key', async () => {
  const sentence = 'OpenAI did not accept that key, so nothing was saved. Check it and try again.';
  const { said, left } = await save(
    false,
    JSON.stringify({ success: false, error: sentence, code: 'key_refused', provider: 'openai' })
  );
  assert.deepEqual(said, [['error', sentence]]);
  assert.equal(left, 'made-up');
  assert.deepEqual((await save(false, 'broken')).said, [
    ['error', 'Failed to save API key: broken']
  ]);
});

test('Settings says when a saved key could not be checked', async () => {
  const unchecked = await save(true, JSON.stringify({ success: true, unchecked: ['openai'] }));
  assert.deepEqual(unchecked.said, [
    ['warning', 'OpenAI API key saved. Ori could not check it with OpenAI right now.']
  ]);
  assert.equal(unchecked.left, '');
  const checked = await save(true, JSON.stringify({ success: true, unchecked: [] }));
  assert.deepEqual(checked.said, [['success', 'OpenAI API key saved successfully!']]);
});

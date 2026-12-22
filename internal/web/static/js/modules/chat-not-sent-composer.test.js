// The composer's half of "a refused message leaves nothing behind": app.js's own
// sendMessage, run against a page and a server made of plain objects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { chatResponseError, isPicture, restoredText, tooLargeToSend } from './chat-not-sent.js';

const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const photo = { name: 'IMG_1.heic', type: 'image/heic', content: 'AAAA', encoding: 'base64' };
const notes = { name: 'notes.txt', type: 'text/plain', content: 'Milk', encoding: 'text' };
const json = (status, body) => new Response(JSON.stringify(body), { status });
const refused = () => json(422, { message: 'Not sent. No pictures.', details: { not_sent: true } });

function makePage(files, chat) {
  const element = () => ({
    children: [],
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    value: '',
    textContent: '',
    append() {},
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
    },
    remove() {
      this.parent.children = this.parent.children.filter(child => child !== this);
    },
    replaceChildren() {},
    setAttribute() {},
    addEventListener() {},
    dispatchEvent() {},
    focus() {}
  });
  const elements = { input: element(), chatArea: element(), chatNotSent: element() };
  const storage = new Map();
  const calls = [];
  const log = { debug() {}, info() {}, warn() {}, error() {} };
  const page = { files, elements, calls };
  const window = {
    location: { pathname: '/', search: '' },
    addEventListener() {},
    getUploadedFiles: () => page.files,
    clearFilesAfterSend: () => (page.files = []),
    sessionManager: {
      getActiveSessionId: () => 's1',
      getActiveSession: () => ({ id: 's1', agent_name: 'A' })
    },
    OriChatNotSent: { isPicture, tooLargeToSend, responseError: chatResponseError, restoredText }
  };
  const context = vm.createContext({
    window,
    Logger: { withContext: () => log },
    EventBus: { on() {}, emit() {} },
    document: {
      addEventListener() {},
      createElement: element,
      getElementById: id => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => []
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    fetch: async url => {
      calls.push(url === '/api/chat' ? 'chat' : url.endsWith('/files/upload') ? 'save' : url);
      return url === '/api/chat' ? chat(page) : json(200, { file: { name: 'saved' } });
    },
    Event: class {},
    console,
    Blob,
    FormData,
    atob,
    URLSearchParams,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(source, context);
  page.send = async text => {
    await context.sendMessage(text);
    await new Promise(resolve => setImmediate(resolve));
  };
  page.kept = () => [...storage.values()].join('\n');
  return page;
}

test('a refused message leaves no row, no history and no saved file, and comes back', async () => {
  const page = makePage([photo, notes], () => refused());
  await page.send('What is this?');
  assert.deepEqual(page.calls, ['chat']);
  assert.equal(page.elements.chatArea.children.length, 0);
  assert.ok(!page.kept().includes('What is this?'));
  assert.equal(page.elements.input.value, 'What is this?');
  assert.deepEqual(page.files, [photo, notes]);
  assert.equal(page.elements.chatNotSent.textContent, 'Not sent. No pictures.');
});

test('text typed while a refusal was on its way is not lost', async () => {
  const page = makePage([photo], ({ elements }) => {
    elements.input.value = 'and this';
    return refused();
  });
  await page.send('What is this?');
  assert.equal(page.elements.input.value, 'What is this?\nand this');
});

test('an accepted picture is saved once, after the answer', async () => {
  const page = makePage([photo], () => json(200, { response: 'A cat' }));
  await page.send('What is this?');
  assert.deepEqual(page.calls, ['chat', 'save']);
  assert.deepEqual(page.files, []);
  assert.equal(page.elements.chatNotSent.textContent, '');
  assert.ok(page.kept().includes('What is this?'));
});

test('a stopped or lost picture message still saves its attachments', async () => {
  for (const name of ['AbortError', 'TypeError']) {
    const page = makePage([photo, notes], () => {
      throw Object.assign(new Error('gone'), { name });
    });
    await page.send('What is this?');
    assert.deepEqual(page.calls, ['chat', 'save', 'save'], name);
  }
});

test('without a picture the attachments are saved before the message goes, as before', async () => {
  const page = makePage([notes], () => json(200, { response: 'Milk' }));
  await page.send('What is on it?');
  assert.deepEqual(page.calls, ['save', 'chat']);
});

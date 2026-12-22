import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  CHAT_BODY_LIMIT,
  TOO_LARGE_LINE,
  chatResponseError,
  isPicture,
  restoredText,
  tooLargeToSend
} from './chat-not-sent.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const answer = (status, body) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    statusText: 'Status'
  });

test('a refused message is told in the server’s words', async () => {
  const error = await chatResponseError(
    answer(422, {
      code: 'validation_error',
      message: 'Not sent. This model cannot take pictures.',
      details: { not_sent: true }
    })
  );
  assert.equal(error.message, 'Not sent. This model cannot take pictures.');
  assert.equal(error.notSent, true);
});

test('any other failure keeps its words but not the promise that nothing was kept', async () => {
  const conflict = await chatResponseError(answer(409, { message: 'Reopen the conversation' }));
  assert.equal(conflict.message, 'Reopen the conversation');
  assert.equal(conflict.notSent, undefined);
  assert.equal((await chatResponseError(answer(502, '<html>'))).message, 'HTTP 502: Status');
});

test('the size check counts bytes and matches the server’s limit and line', () => {
  assert.equal(tooLargeToSend('{"question":"hi"}'), null);
  assert.equal(tooLargeToSend('é'.repeat(CHAT_BODY_LIMIT / 2)), null);
  const error = tooLargeToSend('é'.repeat(CHAT_BODY_LIMIT / 2 + 1));
  assert.equal(error.notSent, true);
  assert.equal(error.message, TOO_LARGE_LINE);

  const server = read('../../../../chathttp/chat_pictures.go');
  assert.match(server, new RegExp(`maxChatBodyBytes = ${CHAT_BODY_LIMIT / 1024 / 1024} << 20`));
  assert.ok(server.includes(TOO_LARGE_LINE));
});

test('a picture is known by its name or its type', () => {
  assert.ok(isPicture({ name: 'IMG_1.HEIC', type: '' }));
  assert.ok(isPicture({ name: 'paste', type: 'image/tiff' }));
  assert.ok(!isPicture({ name: 'logo.svg', type: 'image/svg+xml' }));
  assert.ok(!isPicture({ name: 'notes.txt', type: 'text/plain' }));
  assert.ok(!isPicture(null));
  // The server also knows a picture by its bytes, whatever its name.
  assert.ok(isPicture({ name: 'scan.pdf', content: '/9j/4AAQSkZJRgABAQ==' }));
  assert.ok(isPicture({ name: 'a.txt', content: '\0\0\0\x18ftypheic\0\0' }));
  assert.ok(!isPicture({ name: 'a.pdf', content: btoa('%PDF-1.7 and more') }));
});

test('text typed while the message was on its way is kept', () => {
  assert.equal(restoredText('first', ''), 'first');
  assert.equal(restoredText('first', '  '), 'first');
  assert.equal(restoredText('first', 'second'), 'first\nsecond');
});

test('the picker and the drop area take HEIC photos and read them as bytes', async () => {
  const accept = read('../../../templates/components/chat-area.tmpl').match(/accept="([^"]+)"/)[1];
  assert.ok(accept.split(',').includes('.heic') && accept.split(',').includes('.heif'));

  class FileReader {
    readAsDataURL(file) {
      this.onload({
        target: { result: `data:;base64,${Buffer.from(file.bytes).toString('base64')}` }
      });
    }
    readAsText() {
      throw new Error('read as text');
    }
  }
  const window = {};
  const context = vm.createContext({
    window,
    FileReader,
    console,
    document: { getElementById: () => null, addEventListener() {}, readyState: 'loading' }
  });
  vm.runInContext(read('./file-upload.js'), context);
  await context.processFiles([
    { name: 'IMG_1.HEIC', type: '', size: 3, bytes: 'abc' },
    { name: 'IMG_2.heif', type: '', size: 3, bytes: 'def' }
  ]);
  const files = JSON.parse(JSON.stringify(window.getUploadedFiles()));
  assert.deepEqual(
    files.map(f => [f.name, f.type, f.content, f.encoding]),
    [
      ['IMG_1.HEIC', 'image/heic', 'YWJj', 'base64'],
      ['IMG_2.heif', 'image/heif', 'ZGVm', 'base64']
    ]
  );
});

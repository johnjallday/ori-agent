import test from 'node:test';
import assert from 'node:assert/strict';
import { organizationDirections } from './personal-assistant-filing.js';

test('organization requests point to native experiences without starting work', () => {
  for (const [request, target] of [
    ['Help me organize incoming files here.', 'Files'],
    ['Can you sort new files in this workspace?', 'Files'],
    ['Organize my files', 'Files'],
    ['Please tidy my Downloads folder', 'Mailroom'],
    ['Clean up my desktop', 'Workbench'],
    ['Organize the files on my desktop', 'Workbench'],
    ['Please organize this folder', 'Files'],
    ['Could you please organize the files in this folder?', 'Files'],
    ['Help me sort the files in my Downloads folder', 'Mailroom'],
    ['Organize files in Documents', 'Library'],
    ['Add Filing here', 'Files']
  ]) {
    const reply = organizationDirections(request);
    assert.ok(reply.includes(target), request);
    assert.match(reply, /Nothing was started or moved/);
    assert.doesNotMatch(reply, /Filing|Curator/);
  }
});

test('ordinary questions, quoted or negative requests keep their own routes', () => {
  for (const text of [
    'Do not organize my files',
    'Find files',
    'Please add Filing to another workspace',
    'Explain “open Filing here”',
    'Sort the table',
    'Organize my calendar'
  ])
    assert.equal(organizationDirections(text), '');
});

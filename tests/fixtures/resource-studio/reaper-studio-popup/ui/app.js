// The spec copies Ori's own SDK beside this file, as a plugin author would.
import { createWorkspaceSurfaceSDK } from './workspace-surface-sdk.js';

const sdk = createWorkspaceSurfaceSDK();
const note = document.getElementById('note');
const status = document.getElementById('status');

async function run(operation, input, done) {
  try {
    const answer = await sdk.invoke(operation, input);
    note.value = answer.text ?? note.value;
    document.getElementById('project').textContent = answer.has_project
      ? 'A project is open here.'
      : 'No project belongs to this workspace.';
    status.textContent = done;
  } catch (error) {
    status.textContent = `Refused: ${error.code}`;
  }
}

sdk.on('ready', () => void run('studio.note.read', {}, 'Ready.'));
document
  .getElementById('save')
  .addEventListener('click', () => void run('studio.note.save', { text: note.value }, 'Saved.'));
// The catalog's own reads belong to Ori's review; this page did not declare them.
document
  .getElementById('undeclared')
  .addEventListener('click', () => void run('studio.sources.read', { schema_version: 1 }, 'Read.'));

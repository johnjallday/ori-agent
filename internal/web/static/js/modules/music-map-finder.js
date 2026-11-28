// Music's metadata and identity contract, shared by Find and map resume.
import { stageLabel } from './field-labels.js';
import { plainSetupReason } from './library-setup.js';
import { songCardURL, songCardView } from './song-card.js';

const changed = 'This project or its link changed. Search again to see the current projects.';

export function resultLabel(row) {
  return [
    row.connection === 'connected'
      ? 'On map'
      : row.connection === 'catalog_only'
        ? 'Library only'
        : 'Link needs review',
    row.folder_label,
    stageLabel(row.stage) || 'Stage unknown'
  ]
    .filter(Boolean)
    .join(' · ');
}
export async function readFinderSelection(home, row, client, signal, fetchImpl = fetch) {
  const detail = await client.request(`/projects/${encodeURIComponent(row.id)}`, {
    signal,
    cache: 'no-store'
  });
  if (
    detail?.row?.id !== row.id ||
    detail.row.connection !== row.connection ||
    (detail.workspace_id || '') !== (row.workspace_id || '')
  )
    throw new Error(changed);
  if (row.connection !== 'connected') return { detail };
  if (!row.workspace_id) throw new Error(changed);
  const response = await fetchImpl(songCardURL(row.workspace_id), { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('The song card could not be read. Try again.');
  const card = await response.json();
  if (!card.linked || card.home_id !== home || card.entry_id !== row.id) throw new Error(changed);
  const view = songCardView(card);
  if (!view) throw new Error(changed);
  return { detail, view };
}
// No activation request here: it inspects the source directory. Only the
// existing setup sheet (opened by a separate press) needs that live check.
export function previewBlocker({ row, provider_read_only }) {
  if (row.connection !== 'catalog_only') return plainSetupReason('link_needs_review');
  if (row.last_observed_availability === 'revoked_source')
    return plainSetupReason('revoked_source');
  if (row.last_observed_availability === 'unavailable') return plainSetupReason('unavailable');
  if (!['available', 'ambiguous'].includes(row.last_observed_availability))
    return 'No available source was recorded for this project.';
  if (provider_read_only !== false) return plainSetupReason('home_provider_unavailable');
  if (!row.can_open)
    return `No installed project tool can open the recorded format${row.format ? ` (${row.format})` : ''}.`;
  return '';
}
export function renderProjectPreview(preview, detail, setup) {
  const line = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  preview.replaceChildren(
    line('h3', detail.row.name),
    line('p', resultLabel({ ...detail.row, folder_label: detail.sources?.[0]?.relative_folder })),
    line(
      'p',
      detail.fields?.next_action
        ? `Current next action: ${detail.fields.next_action}`
        : 'No next action recorded.'
    )
  );
  const reason = previewBlocker(detail);
  if (reason) preview.append(line('p', reason));
  else {
    const b = line('button', 'Set up on map');
    b.type = 'button';
    b.onclick = setup;
    preview.append(b);
  }
  preview.hidden = false;
  preview.focus();
}

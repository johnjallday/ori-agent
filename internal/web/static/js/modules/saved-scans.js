import { button, node, post } from './away-file.js';
import { questionEditor } from './scan-question.js';
import { terms } from './scan-matches.js';
import { openCollections } from './smart-collections.js';

const names = {
  documents: 'Documents',
  downloads: 'Downloads',
  desktop: 'Desktop',
  chosen: 'One-time folder · choose each time'
};

export function scanRef({ id, version }) {
  return { id, version };
}

// A saved scan never checks a folder or changes the Away reading choice.
export function savedOverlap(scan, selected) {
  return selected.filter(f => scan.folders.includes(f.key) && f.key !== 'chosen' && !f.problem);
}

export function savedSummary(scan, selected) {
  const box = node('div');
  const overlap = savedOverlap(scan, selected);
  box.append(node('strong', scan.name), node('p', scan.question), node('p', terms(scan.criteria)));
  for (const key of scan.folders) {
    const f = overlap.find(folder => folder.key === key);
    const detail = f
      ? f.contents
        ? 'Local reading + metadata'
        : 'Metadata only'
      : key === 'chosen'
        ? 'Skipped · use Scan files to choose again'
        : 'Skipped · unavailable or not selected';
    box.append(node('p', `${names[key]} · ${detail}`));
  }
  box.append(
    node(
      'small',
      overlap.length
        ? 'Only for this review. The question and comparison stay private, even with AI categories on.'
        : 'No folders in common. Select an eligible folder or remove this scan.'
    )
  );
  return box;
}

export function savedChoice(scans, selected, activate, tickets) {
  const select = node('select');
  const preview = node('div');
  const current = () => scans?.find(scan => scan.id === select.value);
  const update = () => {
    const scan = current();
    const scope = [...selected.values()];
    activate.disabled = tickets?.checked
      ? Boolean(scan)
      : !scope.length || Boolean(scan && !savedOverlap(scan, scope).length);
    if (tickets) {
      tickets.disabled = Boolean(scan);
      select.disabled = tickets.checked;
    }
    preview.replaceChildren(...(scan ? [savedSummary(scan, scope)] : []));
  };
  if (!scans?.length) return { current, update };
  const row = node('fieldset');
  const label = node('label', 'Include a saved scan');
  label.className = 'away-history';
  select.add(new Option('None', ''));
  for (const scan of scans) select.add(new Option(scan.name, scan.id));
  select.onchange = update;
  label.append(select);
  row.append(label, preview);
  return { row, current, update };
}

export function editScan(host, view, request, draft) {
  const cancel = button('Cancel', () => request());
  const label = node('label', 'Scan name');
  const name = node('input');
  name.autocomplete = 'off';
  name.maxLength = 80;
  name.value = draft.name || '';
  label.append(name);
  label.className = 'scan-name';
  host.replaceChildren(node('h2', draft.id ? 'Edit saved scan' : 'Save a private scan'), label);
  const confirm = questionEditor(host, '', draft);
  const group = node('fieldset');
  group.append(node('legend', 'Folders to ask about'));
  const picks = new Map();
  for (const [key, title] of Object.entries(names)) {
    const row = node('label');
    row.className = 'scan-folder';
    const pick = node('input');
    pick.type = 'checkbox';
    pick.checked = draft.folders.includes(key);
    picks.set(key, pick);
    pick.onchange = () => {
      if (!pick.checked) return;
      for (const [other, control] of picks)
        if (other !== key && (other === 'chosen' || key === 'chosen')) control.checked = false;
    };
    row.append(pick, node('span', title));
    group.append(row);
  }
  const warning = node('p');
  warning.setAttribute('role', 'alert');
  let identity = scanRef(draft);
  let revision = view.revision;
  const save = button(
    'Save scan',
    () =>
      confirm(async (criteria, question) => {
        const folders = [...picks].filter(([, control]) => control.checked).map(([key]) => key);
        if (!name.value.trim() || !question || !folders.length) {
          warning.textContent = 'Enter a name and a question, then choose at least one folder.';
          return;
        }
        save.disabled = true;
        warning.textContent = '';
        try {
          await post({
            action: 'scan-save',
            revision,
            definition: { ...identity, name: name.value.trim(), question, criteria, folders }
          });
          if (save.isConnected) request();
        } catch (error) {
          warning.textContent =
            'Couldn’t save. Your edits are still here. Check local access and try again.';
          if (error.message === '409') {
            // Refresh only the form revision, never silently adopt an edit
            // or overwrite a definition changed in a different window.
            const fresh = await post({ action: 'scan-library' }).catch(() => null);
            if (fresh) {
              revision = fresh.revision;
              warning.textContent = 'The review changed. Check your choices and save again.';
              if (
                identity.id &&
                !fresh.saved_scans?.some(
                  d => d.id === identity.id && d.version === identity.version
                )
              ) {
                identity = {};
                save.textContent = 'Save as new scan';
                warning.textContent =
                  'This scan changed or was deleted. Your edits can be saved as a separate scan.';
              }
            }
          }
          save.disabled = false;
        }
      }),
    true
  );
  host.append(
    group,
    node(
      'p',
      'Save the original question, edited terms and folder choices on this Mac. No access or reading permissions are saved. Nothing runs until you confirm.'
    ),
    warning,
    save,
    cancel
  );
  name.focus();
}

export function savedShelf(host, view, request, review) {
  if (!view.saved_scans?.length) return;
  const shelf = node('section');
  shelf.className = 'saved-scans';
  shelf.append(node('strong', 'Saved scans'));
  for (const scan of view.saved_scans) {
    shelf.append(
      button(scan.name, () => {
        const cancel = button('Back', () => request());
        const remove = () =>
          host.replaceChildren(
            node('h2', `Delete “${scan.name}”?`),
            node(
              'p',
              'This also deletes its smart collections. Past reports stay in local history until you forget Away records.'
            ),
            button(
              'Delete scan',
              () =>
                request({
                  action: 'scan-delete',
                  revision: view.revision,
                  saved_scan: scanRef(scan)
                }),
              true
            ),
            cancel
          );
        host.replaceChildren(
          node('h2', scan.name),
          node('strong', scan.question),
          node('p', terms(scan.criteria)),
          node('p', scan.folders.map(k => names[k]).join(' · ')),
          button('New smart collection', () => openCollections(scan, view.revision)),
          button('Edit', () => editScan(host, view, request, scan)),
          button('Delete…', remove),
          cancel
        );
        review?.(scan);
        host.focus();
      })
    );
  }
  host.append(shelf);
}

import { button, node } from './away-file.js';
import { questionEditor } from './scan-question.js';
import { terms } from './scan-matches.js';

const names = {
  documents: 'Documents',
  downloads: 'Downloads',
  desktop: 'Desktop',
  chosen: 'One-time folder · choose each time'
};

export function scanRef({ id, version }) {
  return { id, version };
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
  const save = () =>
    confirm((criteria, question) => {
      const folders = [...picks].filter(([, control]) => control.checked).map(([key]) => key);
      if (!name.value.trim() || !question || !folders.length) {
        warning.textContent = 'Enter a name and a question, then choose at least one folder.';
        return;
      }
      request({
        action: 'scan-save',
        revision: view.revision,
        definition: { ...scanRef(draft), name: name.value.trim(), question, criteria, folders }
      });
    });
  host.append(
    group,
    node(
      'p',
      'Save the original question, edited terms and folder choices on this Mac. No access or reading permissions are saved. Nothing runs until you confirm.'
    ),
    warning,
    button('Save scan', save, true),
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
            node('p', 'Past reports stay in local history until you forget Away records.'),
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
          button('Edit', () => editScan(host, view, request, scan)),
          button('Delete…', remove),
          cancel
        );
        review(scan);
        host.focus();
      })
    );
  }
  host.append(shelf);
}

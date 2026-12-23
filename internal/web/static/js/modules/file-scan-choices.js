import { button, node } from './away-file.js';

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };

function checkbox(text, row) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  label.append(input, node('span', text));
  row.append(label);
  return input;
}

function scope(folder) {
  const excluded = folder.exclusions ? ` · ${folder.exclusions} excluded` : '';
  return `${names[folder.key]} · ${folder.manager}${excluded}`;
}

// `workspace` ticks the folder that workspace manages. Local reading stays a
// separate choice, so it is never ticked for the owner.
export function scanChoices(host, view, confirm, cancel, pick, save, workspace) {
  const selected = new Map();
  const next = button('Review scan', preview, true);
  next.disabled = true;
  const note = node(
    'p',
    'Includes subfolders. Ori skips protected items, other workspaces and exclusions from Library.'
  );
  host.replaceChildren(
    node('h2', 'Choose folders'),
    node(
      'p',
      'Metadata only by default. Choose local reading to find labeled references in supported files.'
    ),
    note
  );
  let choose;
  if (pick) {
    choose = button('Choose a folder…', pick);
    const custom = node('div');
    custom.className = 'scan-pick';
    custom.append(choose, node('small', 'One-time scan · No manager needed'));
    host.append(custom);
  }
  for (const folder of view.folders) {
    const { key, problem } = folder;
    const row = node('div');
    row.className = 'scan-folder';
    host.append(row);
    if (problem) {
      row.append(node('strong', names[key]), node('small', problem));
      continue;
    }
    const include = checkbox(scope(folder), row);
    const read = checkbox('Read contents locally', row);
    read.setAttribute('aria-label', `Read contents locally for ${names[key]}`);
    read.disabled = true;
    include.onchange = read.onchange = () => {
      read.disabled = !include.checked;
      if (include.checked) selected.set(key, { ...folder, contents: read.checked });
      else {
        read.checked = false;
        selected.delete(key);
      }
      next.disabled = !selected.size;
      if (choose) choose.disabled = selected.size > 0;
    };
    if (workspace && folder.workspace === workspace) {
      include.checked = true;
      include.onchange();
    }
  }
  host.append(next);
  if (save) host.append(button('Save scan…', () => save([...selected.keys()])));
  host.append(button('Cancel', cancel));

  function preview() {
    const folders = [...selected.values()];
    const start = button('Start scan', () => confirm(folders), true);
    host.replaceChildren(node('h2', 'Confirm this scan'), note);
    for (const folder of folders) {
      const row = node('div');
      row.className = 'scan-folder';
      row.append(
        node('strong', scope(folder)),
        node('span', folder.contents ? 'Metadata + local reading' : 'Metadata only')
      );
      host.append(row);
    }
    host.append(
      node(
        'p',
        'Read-only, at low priority while you use this Mac. No AI or automatic sharing. Ori keeps local findings, including short passages from approved text, until you forget them in Away history.'
      )
    );
    host.append(
      node(
        'p',
        'Starting removes prior sharing and related connection decisions for metadata-only folders or changed folder access, even if you stop immediately.'
      )
    );
    if (view.state === 'complete' && !view.scan)
      host.append(
        node(
          'p',
          'Starting ends the completed Away review. Its history stays, but session-only AI suggestions expire.'
        )
      );
    if (view.savedScan) {
      for (const key of view.savedScan.folders) {
        if (!selected.has(key))
          host.append(node('p', `${names[key]} skipped · unavailable or not selected.`));
      }
    }
    host.append(start, button('Cancel', cancel));
    start.focus();
  }
}

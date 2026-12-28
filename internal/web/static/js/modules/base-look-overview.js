import { node, button } from './personal-vault.js';

const count = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');

export function directCounts(folder) {
  const counts = [];
  if (folder.files) counts.push(count(folder.files, 'file'));
  if (folder.subfolders) counts.push(count(folder.subfolders, 'subfolder'));
  return counts.join(' · ') || 'No examples shown';
}

export function folderSignals(folder) {
  return [...(folder.markers || []), folder.readme && 'README'].filter(Boolean).join(' · ');
}

// Keep the choices disjoint. Selecting a collection root alongside its
// projects would include an unchecked sibling through that root.
export function folderOptions(result) {
  const containers = new Set();
  for (const folder of result.folders || []) {
    let row = result.labels[folder.id - 1];
    while (row.parent) {
      containers.add(row.parent);
      row = result.labels[row.parent - 1];
    }
  }
  const rows = (result.folders || []).filter(folder => !containers.has(folder.id));
  const rank = row => (row.markers?.length ? 0 : row.readme ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b));
}

function folderRow(result, brief, check) {
  const row = result.labels[brief.id - 1];
  const line = node(check ? 'label' : 'div', '', 'look-folder');
  const title = node('div');
  const facts = folderSignals(brief);
  title.append(node('strong', row.location.trail));
  if (facts) title.append(node('small', facts));
  if (check) line.append(check);
  line.append(title, node('small', directCounts(brief)));
  return line;
}

export function showFolders(body, result, options, select) {
  const projects = (result.folders || []).filter(folder => folder.markers?.length);
  const names = [...new Set(projects.flatMap(folder => folder.markers))];
  const markers = names.slice(0, 3).join(', ') + (names.length > 3 ? ' and more' : '');
  if (projects.length) {
    body.append(
      node(
        'p',
        count(projects.length, 'likely project') + ' found. Detected ' + markers + '.',
        'look-lead'
      )
    );
  }
  if (!options.length) return;
  if (options.length > 6)
    body.append(
      node(
        'small',
        'Your manager picks up to six highlights from the preview. Scroll for more folders or choose which ones to summarize.'
      )
    );
  const group = node('div', '', 'look-folders');
  const header = node('div', '', 'look-folder-header');
  header.append(node('strong', projects.length ? 'Projects and folders' : 'Folders'));
  if (options.length > 1 || options.some(row => result.labels[row.id - 1].parent))
    header.append(button(projects.length ? 'Choose projects' : 'Choose folders', select));
  group.append(header);
  for (const row of options.slice(0, 5)) group.append(folderRow(result, row));
  if (options.length > 5) {
    const rest = node('details');
    rest.append(node('summary', 'Show ' + (options.length - 5) + ' more'));
    for (const row of options.slice(5)) rest.append(folderRow(result, row));
    group.append(rest);
  }
  body.append(group);
}

export function chooseFolders(body, result, options, selection, next) {
  body.append(
    node(
      'p',
      'Choose up to six folders to summarize together. Only their names, counts and selected examples from inside them will appear in the preview.'
    )
  );
  const list = node('div', '', 'look-folders');
  const tally = node('small');
  const update = () => {
    tally.textContent = selection.size + ' of 6 selected';
    next.disabled = !selection.size;
    for (const field of list.querySelectorAll('input'))
      field.disabled = !field.checked && selection.size >= 6;
  };
  for (const row of options) {
    const field = node('input');
    field.type = 'checkbox';
    field.checked = selection.has(row.id);
    field.onchange = () => {
      if (field.checked) selection.add(row.id);
      else selection.delete(row.id);
      update();
    };
    list.append(folderRow(result, row, field));
  }
  update();
  body.append(tally, list);
}

export function showHighlights(body, result, plan, advice) {
  const { folders = [] } = JSON.parse(plan.payload);
  const summaries = new Map((advice.summaries || []).map(({ id, text }) => [id, text]));
  const list = node('div', '', 'look-highlights');
  for (const folder of folders) {
    if (!summaries.has(folder.id)) continue;
    const local = result.labels[plan.positions[folder.id - 1] - 1];
    const item = node('div');
    item.append(
      node('strong', local.location.trail),
      node('p', summaries.get(folder.id)),
      node('small', [folderSignals(folder), directCounts(folder)].filter(Boolean).join(' · '))
    );
    list.append(item);
  }
  if (list.childElementCount) body.append(list);
}

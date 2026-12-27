import { api, node, button, sheet } from './personal-vault.js';
import { overview } from './first-team-arrival.js';
import { everydayKeys, everydayRequest, nameOf, selectedReviews } from './everyday-folders.js';
import { roles, teamDraft, selectedHires } from './everyday-team.js';

// An unscanned choice is just an intention. Only a live review can turn
// this into a link, and even then only on the separate setup press.
export function folderIdeas(roots) {
  return everydayKeys.map(key => {
    const root = roots?.find(item => item.key === key);
    const unavailable = root?.linked
      ? 'Already on your map'
      : root?.problem || (roots && !root?.review ? 'Unavailable on this computer' : '');
    return {
      folder: key,
      name: nameOf({ key }),
      review: root?.review,
      unavailable,
      purpose: root?.note || roles[key].purpose
    };
  });
}

export async function reviewFolders(hq, ideas) {
  if (!ideas.length) return [];
  let rows;
  try {
    rows = await everydayRequest(hq, 'review', { first_steps: true });
  } catch {
    return ideas.map(idea => ({
      idea,
      problem: 'Couldn’t check this folder. Try again on the computer running Ori.'
    }));
  }
  return ideas.map(idea => {
    const folder = rows.find(row => row.key === idea.folder);
    if (folder?.problem) return { idea, problem: folder.problem };
    if (folder?.workspace_id && folder.path) return { idea, existing: folder };
    if (!folder?.review || !folder.path || (idea.review && folder.review !== idea.review))
      return { idea, problem: 'This folder changed. Go back and check its location again.' };
    return { idea, folder };
  });
}

export function links(rows, excluded) {
  return rows.filter(row => row.folder && !excluded.has(row.idea.name)).map(row => row.folder);
}

// Each setup response also lists unrelated workspaces. Only an exact
// confirmation of a selected addition can lead to a new hire.
export async function linkReviewed(hq, folders, record, linkRequest) {
  const selected = selectedReviews(folders, new Set(everydayKeys));
  const rows = await everydayRequest(hq, 'setup', { selected, link_request: linkRequest });
  const problems = [];
  for (const key of Object.keys(selected)) {
    const row = rows.find(item => item.key === key);
    const reviewed = folders.find(folder => folder.key === key);
    if (
      row?.added &&
      (!linkRequest || row.link_request === linkRequest) &&
      row.workspace_id &&
      (!reviewed.link_id || reviewed.link_id === row.workspace_id) &&
      !row.problem
    ) {
      record({ id: row.workspace_id, folder: key, vacancy: row.hire_review });
    } else
      problems.push(nameOf({ key }) + ' · ' + (row?.problem || 'Check this folder on the map.'));
  }
  return problems.join(' ');
}

export function verifiedFolders(hq, refs, list, roots) {
  const owner = list.find(ws => ws.id === hq)?.owner_user_id;
  if (!owner) return [];
  return refs.flatMap(ref => {
    if (!everydayKeys.includes(ref.folder)) return [];
    const ws = list.find(item => item.id === ref.id);
    const root = roots.find(row => row.key === ref.folder && row.workspace_id === ref.id);
    if (
      !ws ||
      !root ||
      root.problem ||
      ws.id === hq ||
      ws.owner_user_id !== owner ||
      ws.kind !== 'workspace' ||
      ws.shape !== 'anchored' ||
      !ws.folder_slug ||
      ['trashed', 'missing'].includes(ws.status) ||
      (!root.manager && (!ref.vacancy || root.hire_review !== ref.vacancy))
    )
      return [];
    return [{ ...ws, root, manager: root.manager }];
  });
}

export function folderRole(root) {
  const role = roles[root.key];
  return { name: role.name, role: role.title, character: root.character, pitch: role.intro };
}

export async function hireFolder(hq, root, name, model) {
  const [draft] = teamDraft([root]);
  if (!draft) throw Error('The role changed. Check your map.');
  Object.assign(draft.choice, { name, provider: model.provider, model: model.model });
  const { hires, errors } = selectedHires([draft]);
  if (errors[root.key]) throw Error(errors[root.key]);
  const rows = await everydayRequest(hq, 'hire', { first_steps: true, hires });
  const saved = rows.find(row => row.key === root.key && row.workspace_id === root.workspace_id);
  if (
    !saved?.hired ||
    saved.manager !== hires[root.key].name ||
    saved.hire_problem ||
    saved.problem
  )
    throw Error(saved?.hire_problem || saved?.problem || 'Check the saved manager and try again.');
  return { name: saved.manager };
}

// Only the workspace's own offer can start a single ticket. Leave any
// ongoing Quick setup queue alone, and never replay an uncertain press.
export function reviewFirstLook(hq, ws, previous, back) {
  const base = '/api/workspaces/' + encodeURIComponent(ws.id) + '/folder-manager-';
  const current = () => {
    const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
    return pa?.state === 'active' && pa.hq_workspace_id === hq;
  };
  const link = ws.root.look_review;
  if (!previous.open) return;
  if (!current()) return previous.close();
  if (!link?.startsWith('everyday:')) throw Error('The offer changed.');
  previous.close();
  const { body, dialog, actions, run, error } = sheet(
    'Let ' + ws.manager + ' look in ' + ws.name + '?',
    'First look'
  );
  body.classList.add('first-access');
  body.append(
    node('strong', ws.root.path),
    node(
      'p',
      'This gives ' + ws.manager + ' listing tools for this folder and opens one first-look ticket.'
    ),
    node(
      'p',
      ws.root.key === 'documents'
        ? 'Ori lists up to 500 top-level entries and sends up to 96 file and folder names (12 KiB) to the manager’s configured model.'
        : 'The manager’s configured model may receive names, folder structure, sizes and dates.'
    ),
    node('p', 'No file contents, thumbnails, indexing, monitoring or changes.')
  );
  const later = button('Maybe later', () => {
    dialog.close();
    if (current()) back();
  });
  const open = () => {
    if (current()) location.assign(overview(ws));
    else dialog.close();
  };
  const allow = button(
    'Allow and start first look',
    () =>
      run(async () => {
        if (!current()) return dialog.close();
        allow.disabled = true;
        try {
          const result = await api(base + 'look', { link, agent: ws.manager });
          if (result.workspace_id !== ws.id) throw Error();
          if (dialog.open) open();
        } catch {
          error.textContent =
            'Couldn’t confirm the first look. Check the workspace for a saved ticket.';
          actions.replaceChildren(later, button('Open workspace', open, true));
        }
      }),
    true
  );
  actions.append(later, allow);
}

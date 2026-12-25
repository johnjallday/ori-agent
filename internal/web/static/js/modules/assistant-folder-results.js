import { collectionEditor, documentsChoice, focusSuggestion } from './documents-library-folders.js';
import { deskSections } from './desktop-board.js';
import {
  captureDays,
  olderCaptures,
  openDesktopWorkbench,
  readDesktop,
  keepDesktopFile
} from './desktop-workbench.js';

function node(tag, text, cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}

// Only use the authorized first look. A saved name from a previous report
// cannot stand in for today's suggestion or grant a new listing.
export function pendingCollection(report) {
  if (!report?.revision) return null;
  const next = report.suggestions?.find(s => !s.group);
  if (report.suggestions?.length && !next) return null;
  const suggestion = next ? focusSuggestion(report, next) : report;
  if (suggestion.group || !suggestion.members?.length || !suggestion.folders?.length) return null;
  return suggestion;
}

export async function reviewCollection(ws, { button, show, current, workspace }) {
  const { folderStaffingDraft } = await import('./workspace-folder-first-look.js');
  if (!current()) return;
  const draft = await folderStaffingDraft(ws.id);
  if (!current()) return;
  const data = pendingCollection(draft?.first_look);
  // The full review knows how to ask for first-look consent or recover
  // an unavailable manager. Never start a new read from an old suggestion.
  if (
    !draft?.everyday_documents ||
    draft.workspace_id !== ws.id ||
    draft.manager?.name !== ws.entry_agent_name ||
    draft.library_unavailable ||
    !data
  )
    return workspace(ws);
  const done = button('Close review');
  async function choose(action, fields, revision) {
    try {
      const changed = await documentsChoice(ws.id, {
        revision,
        action,
        suggestion_id: data.suggestion?.id,
        ...fields
      });
      document.dispatchEvent(
        new CustomEvent('ori:documents-look-changed', { detail: { workspaceID: ws.id } })
      );
      if (action === 'undo_collection') {
        show(
          node('h4', 'Collection undone'),
          node('p', 'The original folders are still in Documents.'),
          done
        );
        return;
      }
      const undo = button('Undo', () => choose('undo_collection', {}, changed.revision));
      show(
        node('h4', fields.name + ' saved'),
        node(
          'p',
          'I linked ' + fields.folders.length + ' folders in Documents Library. Nothing moved.'
        ),
        undo,
        done
      );
    } catch {
      show(
        node('h4', 'Check Documents'),
        node(
          'p',
          'I couldn’t confirm that change. Check the current collection before trying again.'
        ),
        done
      );
    }
  }
  const editor = collectionEditor({
    node,
    button,
    data,
    choose: (action, fields) => choose(action, fields, data.revision)
  });
  show(
    node('h4', 'Suggested collection'),
    node('p', data.observation || 'From the last approved review.'),
    node(
      'p',
      'Edit the name or folders. Saving links them in Ori and leaves your folders in place.'
    ),
    editor,
    done
  );
}

const newest = (a, b) => Date.parse(b.modified) - Date.parse(a.modified);
const byDate = rows => [...rows].sort(newest);
export function recentWork(view) {
  const { active, loose } = deskSections(view);
  const groups = active.filter(g => g.rows.length).map(g => ({ ...g, rows: byDate(g.rows) }));
  groups.sort((a, b) => newest(a.rows[0], b.rows[0]));
  return { groups, loose: byDate(loose.filter(r => !r.capture)) };
}

export async function reviewDesktop(id, ws, { button, show, current }) {
  const link = ws.shared_data.anchor_directory_reference_id;
  const view = await readDesktop(ws.id, link);
  if (!current()) return;
  if (view.status === 'Unavailable' || !Array.isArray(view.rows))
    throw Error('Desktop unavailable');
  const done = button('Close review');
  const showDesk = (label, target) =>
    button(
      label,
      (now, opener) =>
        openDesktopWorkbench({
          workspace: now.id,
          dir: { id: link, overview_room: { manager: now.entry_agent_name } },
          initial: target,
          back: () => opener.focus({ preventScroll: true })
        }),
      true
    );
  const partial =
    view.status === 'Check incomplete' ? [node('p', 'Only part of Desktop could be checked.')] : [];
  const list = rows => {
    const ul = node('ul', '');
    for (const row of rows.slice(0, 5)) {
      const li = node('li', row.name);
      li.append(
        node(
          'small',
          new Date(row.modified).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short'
          })
        )
      );
      ul.append(li);
    }
    if (rows.length > 5) ul.append(node('li', 'And ' + (rows.length - 5) + ' more'));
    return ul;
  };
  if (id === 'shots') {
    if (view.preference?.unavailable)
      return show(node('h4', 'I couldn’t check your screenshot preferences.'), done);
    const days = captureDays(olderCaptures(view.rows));
    const summaries = [];
    for (const [date, rows] of [...days].slice(0, 6)) {
      const day = node('details', '');
      day.append(node('summary', date + ' · ' + rows.length), list(rows));
      summaries.push(day);
    }
    show(
      node('h4', days.size ? 'Older screenshots by day' : 'No older screenshots to review'),
      node(
        'p',
        'I checked ungrouped, unpinned screenshots last changed more than ' +
          (view.preference?.days || 7) +
          ' days ago. No images opened.'
      ),
      ...partial,
      ...(days.size
        ? [
            ...summaries,
            ...(days.size > summaries.length
              ? [node('p', 'See all ' + days.size + ' days in the review.')]
              : []),
            showDesk('Review captures', { older: true })
          ]
        : []),
      done
    );
    return;
  }
  const { groups, loose } = recentWork(view);
  if (id === 'resume') {
    const cards = [];
    for (const group of groups.slice(0, 3)) {
      cards.push(
        node('strong', group.title),
        list(group.rows),
        showDesk('Resume ' + group.title, { group: group.id })
      );
    }
    const match = view.insight;
    if (match?.members?.length) {
      cards.push(
        node('p', match.observation),
        list(loose.filter(r => match.members.includes(r.name))),
        showDesk('Review group', { members: match.members })
      );
    }
    if (!cards.length && loose.length) cards.push(list(loose));
    show(
      node(
        'h4',
        groups.length
          ? 'Recent projects'
          : cards.length
            ? 'Recently changed files'
            : 'No recent work to show'
      ),
      ...partial,
      ...cards,
      done
    );
    return;
  }
  const rows = byDate(deskSections(view).loose).filter(r => r.selection);
  const picks = rows.slice(0, 8).map(row => {
    const pick = button(row.name, () => {
      const pin = button(
        'Keep visible',
        async () => {
          try {
            await keepDesktopFile(ws.id, link, row);
            show(
              node('h4', 'Kept visible'),
              node(
                'p',
                row.name +
                  ' is in Keeping visible. To reverse this, choose Stop keeping on the workbench.'
              ),
              showDesk('Review pin', { kept: row.name }),
              done
            );
          } catch {
            show(
              node('h4', 'Check your workbench'),
              node('p', 'I couldn’t verify the pin. The file may have changed.'),
              done
            );
          }
        },
        true
      );
      show(
        node('h4', row.name),
        node(
          'p',
          'Keep this file visible on the Desktop workbench and out of cleanup suggestions. The original stays in place.'
        ),
        pin,
        done
      );
    });
    pick.append(node('small', new Date(row.modified).toLocaleDateString()));
    return pick;
  });
  show(
    node(
      'h4',
      !view.writable
        ? 'Desktop is read only'
        : picks.length
          ? 'Which file should stay visible?'
          : 'No ungrouped files to pin'
    ),
    ...partial,
    ...(view.writable ? picks : []),
    done
  );
}

import { fetchWorkspaceProtection, protectionFactView } from './workspace-protection.js';
import { libraryScope, passageLabel } from './documents-library-desk.js';

export function libraryProtection(fact) {
  const view = protectionFactView(fact);
  const date = new Date(fact?.last_completed_at);
  if (!view || !fact?.last_completed_at || !Number.isFinite(date.getTime()))
    return 'Backup coverage unknown. No dated backup evidence for this workspace.';
  return view.sentence + ' · Last completed ' + date.toLocaleString();
}

export function libraryBoard(ui, handoff) {
  const { node, body, button, run, show, load, page, id, status } = ui;
  function open(weekly) {
    run(
      'board',
      weekly ? 'Weekly review' : 'Notice board',
      () => Promise.all([load('board'), fetchWorkspaceProtection(id)]),
      ([result, protection]) => {
        const folders = result.folders || [];
        if (weekly) {
          body.append(
            node('h4', 'Modified in the last seven days'),
            node(
              'p',
              `From saved names and modification dates only. ${weekly.unlisted} folders not listed inside. This is not a new scan or a scheduled review.`
            )
          );
          if (weekly.partial)
            body.append(node('p', 'Some names were skipped or beyond the listing limit.'));
          for (const file of weekly.recent.slice(0, 20))
            body.append(
              node('p', `${file.name} · ${new Date(file.modified).toLocaleDateString()}`)
            );
          if (!weekly.recent.length)
            body.append(node('p', 'No recent dates in the available names.'));
          if (weekly.recent.length > 20)
            body.append(node('small', `Showing 20 of ${weekly.recent.length}.`));
          body.append(
            node('h4', 'Library evidence'),
            node(
              'p',
              'Dates below come only from checked passages in approved Library sources, not from filenames. Unindexed folders, exclusions and unreadable pages may be missing.'
            )
          );
        }
        body.append(node('p', libraryProtection(protection)));
        if (page.documentsManager?.savedAction)
          body.append(
            button(page.documentsManager.savedAction, () =>
              handoff(el => page.documentsManager.review(el))
            )
          );
        body.append(
          button('Workspace tickets', () =>
            handoff(() => window.workspaceCommand.openTicketsView())
          )
        );
        body.append(node('h3', 'Dates to review'));
        if (!result.deadlines?.length)
          body.append(
            node(
              'p',
              'No proposed dates in checked passages. Only explicit dates like “due 2027-02-14” are recognized.'
            )
          );
        for (const d of result.deadlines || []) {
          const folder = folders.find(f => f.id === d.source);
          const review = () => {
            show('board', 'Review follow-up');
            body.append(
              node('strong', d.title),
              node('blockquote', d.text),
              node('p', `${folder.label} / ${d.document.path} · ${passageLabel(d)}`),
              node('small', d.document.version)
            );
            if (result.hq) {
              body.append(
                node(
                  'p',
                  'Confirm to save the title and date in Personal HQ and create one backlog ticket. It remains there if you remove content access.'
                )
              );
              body.append(
                button('Confirm HQ ticket', () =>
                  run(
                    'board',
                    'Personal HQ',
                    () =>
                      load('confirm', {
                        ...libraryScope(folder, d.document),
                        decision: d.id,
                        hq: result.hq
                      }),
                    ({ ticket }) => {
                      body.append(
                        node('p', 'Saved in Personal HQ · ' + d.title),
                        node('small', 'Ticket ' + ticket),
                        button('Back to the board', () => open(weekly))
                      );
                    }
                  )
                )
              );
            } else body.append(node('p', 'Choose a Personal HQ before confirming this date.'));
            body.append(button('Not now', () => open(weekly)));
            body.querySelector('button')?.focus();
          };
          const row = node('article', '');
          row.append(
            node('strong', d.title),
            node('small', d.document.path + ' · ' + passageLabel(d)),
            button('Review date', review)
          );
          body.append(row);
        }
        body.append(node('h3', 'Changes and document health'));
        for (const f of folders) {
          const detail = node('details', '');
          detail.append(
            node(
              'summary',
              f.label +
                ' · ' +
                (f.checked ? new Date(f.checked * 1000).toLocaleString() : 'No completed check')
            )
          );
          for (const text of f.changes || []) detail.append(node('p', text));
          if (!f.changes?.length)
            detail.append(
              node(
                'p',
                'No differences recorded. Compare by checking the folder again at the reading desk.'
              )
            );
          body.append(detail);
        }
        for (const text of result.health || []) body.append(node('p', text));
        if (!folders.length || result.health?.length || weekly) {
          if (!folders.length)
            status.textContent = 'No indexed folders. Review access at the reading desk.';
          body.append(button('Review folder access', ui.access));
        }
      }
    );
  }
  return open;
}

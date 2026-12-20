import { workspaceRootURL } from './workspace-routes.js';

export function movedOne(result, row) {
  const outcome = result?.outcomes?.[0];
  return Boolean(
    result?.move_id &&
    result.moved === 1 &&
    result.total === 1 &&
    result.outcomes?.length === 1 &&
    outcome.name === row.label &&
    outcome.path === row.meta.path &&
    outcome.result === 'moved'
  );
}

// Mailroom owns linked-folder moves and tickets. A move receipt belongs to
// Files; a ticket is never a move or a grant. A review's `back` is where its
// Cancel goes; without one that is the Inbox.
export function downloadActions({
  base,
  node,
  button,
  view,
  request,
  complete,
  reload,
  reloadIfClosed,
  renew,
  ticketed
}) {
  const ticketPath = base + '/download-ticket';

  async function preview(row, place, back = () => reload(), from) {
    const { current, panel, status, footer, busy } = view('Review move', back, from);
    status.textContent = 'Checking the file and linked folder…';
    footer.prepend(button('Cancel', () => back()));
    const item = { path: row.meta.path, selection: row.meta.moveSelection, into: place.dir_id };
    try {
      const plan = await request(base + '/download-preview', item);
      if (!current()) return;
      if (
        !plan.confirmation ||
        plan.name !== row.label ||
        plan.into !== place.dir_id ||
        !plan.destination
      )
        throw new Error('The preview changed. Review again.');
      status.textContent = 'Move the original to “' + place.name + '”';
      panel.append(
        node('strong', plan.destination, 'dm-path'),
        node('p', 'Nothing will be overwritten. Any ticket needs separate approval.', 'dm-note')
      );
      const confirm = button(
        'Confirm move',
        async () => {
          confirm.disabled = true;
          busy(true);
          try {
            const result = await request(base + '/download-move', {
              ...item,
              confirmation: plan.confirmation
            });
            if (!movedOne(result, row))
              throw new Error('Move could not be confirmed. Check History.');
            if (current())
              await complete(
                row,
                'Moved to ' + plan.destination + (result.undo ? '' : ' · Undo unavailable.')
              );
            else await reloadIfClosed();
          } catch (error) {
            if (current())
              status.textContent = error.status
                ? error.message
                : 'Move unconfirmed. Check History before trying again.';
          } finally {
            busy(false);
          }
        },
        'dm-primary'
      );
      panel.append(confirm);
    } catch (error) {
      if (current()) status.textContent = error.message || 'The destination is unavailable.';
    }
  }

  async function ticket(row, { details = '', back, from } = {}) {
    const { panel, status, current, footer, busy } = view('Review ticket', back, from);
    status.textContent = 'Checking available workspaces…';
    footer.prepend(button('Cancel', () => (back || reload)()));
    try {
      const { destinations } = await request(ticketPath);
      if (!current()) return;
      if (!destinations?.length) {
        status.textContent = 'No active workspace is available for this ticket.';
        return;
      }
      status.textContent = 'Create a backlog ticket only. This won’t move or attach the file.';
      const form = node('form');
      const field = (label, el) => {
        const wrap = node('label', label);
        wrap.append(el);
        form.append(wrap);
        return el;
      };
      const target = field('Workspace', node('select'));
      for (const dest of destinations) {
        const option = node(
          'option',
          (dest.hq ? 'Personal HQ · ' : '') + dest.name + ' (' + dest.slug + ')'
        );
        option.value = dest.id;
        target.append(option);
      }
      const title = field('Title', node('input'));
      title.required = true;
      title.maxLength = 300;
      title.value =
        (/\b(vocals?|stems?|mix)\b/i.test(row.label) ? 'Mix ' : 'Review ') +
        row.label.replace(/\.[^.]+$/, '');
      const detail = field('Details', node('textarea'));
      detail.value = ['Follow up on ' + row.label, details].filter(Boolean).join('\n\n');
      const approve = node('button', 'Create ticket', 'dm-primary');
      approve.type = 'submit';
      form.append(approve);
      panel.append(form);
      let submitted;
      form.onsubmit = async e => {
        e.preventDefault();
        if (approve.disabled || !current()) return;
        submitted ||= {
          file: row.meta.ticket,
          workspace_id: target.value,
          title: title.value.trim(),
          description: detail.value.trim()
        };
        if (!submitted.title) {
          submitted = null;
          status.textContent = 'Enter a ticket title.';
          title.focus();
          return;
        }
        target.disabled = title.disabled = detail.disabled = approve.disabled = true;
        busy(true);
        status.textContent = 'Saving ticket…';
        try {
          const { ticket, created } = await request(ticketPath, submitted);
          if (!current()) return;
          if (
            !ticket?.id ||
            !ticket.owning_workspace_slug ||
            ticket.owning_workspace_id !== submitted.workspace_id
          )
            throw new Error();
          ticketed?.(row);
          const receipt = view(created ? 'Ticket created' : 'Ticket already saved');
          receipt.status.textContent = ticket.title;
          const link = node(
            'a',
            'Open ' + ticket.display_number + ' in ' + ticket.owning_workspace_name + ' ↗'
          );
          link.href = workspaceRootURL(ticket.owning_workspace_slug, {
            search: new URLSearchParams({ ticket: ticket.id })
          });
          receipt.panel.append(link);
          // One ticket for each file in a workspace: an earlier one is kept as
          // it is. Give back what was written for it just now.
          if (submitted.description && submitted.description !== (ticket.description || '').trim())
            receipt.panel.append(
              node(
                'p',
                'This file already had this ticket, so your details were not saved. Copy what you need into it:',
                'dm-note'
              ),
              node('div', submitted.description, 'dm-answer dm-shared')
            );
        } catch (error) {
          if (!current()) return;
          // The review outlived its listing while the person was writing. It
          // was refused unsaved: take a new one for the very same file.
          const renewed = error.status === 403 && (await renew?.(row, current));
          if (!current()) return;
          if (renewed) row = renewed;
          if (renewed || error.status === 409 || error.status === 400) {
            submitted = null;
            target.disabled = title.disabled = detail.disabled = false;
            status.textContent = renewed
              ? 'This review had expired, so nothing was saved. Press Create ticket again.'
              : error.message;
            approve.textContent = 'Create ticket';
          } else {
            status.textContent =
              'Ticket not confirmed. Retry these details or check the workspace.';
            approve.textContent = 'Retry ticket';
          }
          approve.disabled = false;
        } finally {
          busy(false);
        }
      };
    } catch {
      if (current())
        status.textContent = 'Ticket destinations are unavailable. You can still review the file.';
    }
  }

  // Opens the ticket's own review. Null where the listing grants none.
  function ticketAction(row, open = () => ticket(row)) {
    return row.meta.ticket ? button('Create ticket', open) : null;
  }
  function ticketButton(row, panel) {
    const action = ticketAction(row);
    if (action) panel.append(action);
  }

  // The folder whose name the file carries, offered before anything else.
  function suggested({ row, match, move = place => preview(row, place) }, panel) {
    if (match)
      panel.append(button('Review move to ' + match.name, () => move(match), 'dm-primary'));
  }
  function folders({ row, match, move = place => preview(row, place) }, panel, places) {
    const others = places.filter(p => p !== match);
    if (!others.length) return;
    const list = node('details');
    list.append(node('summary', match ? 'Choose another folder' : 'Choose a linked folder'));
    for (const place of others) list.append(button(place.name, () => move(place)));
    panel.append(list);
  }
  return { suggested, folders, ticket, preview, ticketAction, ticketButton };
}

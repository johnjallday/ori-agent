import { workspaceRootURL } from './workspace-routes.js';

// This is a display match only. Filing's single-send endpoint independently
// rechecks the live scan, connection and receiver against its plan digest.
export function filingMatch(row, batch, picture, draft) {
  if (
    !batch?.batch?.id ||
    !draft?.revision ||
    !draft.group_revision ||
    picture?.batch_id !== batch.batch.id ||
    draft.batch_id !== batch.batch.id ||
    picture.draft_revision !== draft.revision ||
    picture.revision !== draft.group_revision ||
    !['empty', 'saved', 'default'].includes(draft.state)
  )
    return null;
  const files = (batch.candidates || []).filter(
    file =>
      file.name === row.label &&
      file.size === row.meta.size &&
      Date.parse(file.modified_at) === Math.floor(Date.parse(row.meta.modified) / 1000) * 1000
  );
  if (files.length !== 1) return null;
  const file = files[0];
  if (
    !['pending', 'approved'].includes(file.state) ||
    file.decision === 'trash' ||
    draft.choices?.some(c => c.candidate_id === file.id && c.operation === 'trash') ||
    (file.needs_review && !file.decision_category)
  )
    return null;
  const routes = (picture.leaving || []).filter(route =>
    route.kinds?.includes(file.decision_category || file.category)
  );
  if (routes.length !== 1) return null;
  return {
    file,
    route: routes[0],
    binding: { revision: draft.revision, groupRevision: draft.group_revision }
  };
}

export function singleSend(record) {
  return Boolean(
    record?.filing_id &&
    record.state === 'done' &&
    record.sent === 1 &&
    record.filed === 1 &&
    record.trashed === 0
  );
}

export function sentOne(filing, file) {
  const outcome = filing?.outcomes?.[0];
  return Boolean(
    filing?.filing_id &&
    filing.sent === 1 &&
    filing.filed === 1 &&
    !filing.interrupted &&
    !filing.failed &&
    !filing.trashed &&
    !filing.stale &&
    !filing.not_attempted &&
    filing.outcomes?.length === 1 &&
    outcome.candidate_id === file.id &&
    outcome.name === file.name &&
    outcome.operation === 'send' &&
    outcome.result === 'applied'
  );
}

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

export function downloadActions({
  workspaceId,
  slug,
  anchored,
  base,
  node,
  button,
  view,
  request,
  complete,
  reload,
  reloadIfClosed
}) {
  const filingBase = `/api/workspaces/${encodeURIComponent(workspaceId)}/file-janitor`;
  const ticketPath = base + '/download-ticket';
  const filingLink = () => {
    const link = node('a', 'Open Filing ↗');
    link.href = workspaceRootURL(slug, { search: 'panel=file-janitor&review=downloads' });
    return link;
  };

  // Only a routed Downloads anchor can send. Read one bounded page of an
  // already-authorized scan, never install, grant, start a scan or edit a draft.
  async function filing(row, host, current) {
    if (!anchored || !slug) return;
    try {
      const { status } = await request(filingBase + '?review=downloads');
      if (!current() || !status?.downloads_review) return;
      host.append(filingLink());
      if (status.downloads_review !== 'ready' || !status.settings?.root_id) return;
      const batch = await request(filingBase + '/batches/latest?limit=200');
      if (!current() || !batch.batch?.id || batch.batch.root_id !== status.settings.root_id) return;
      if (batch.total > batch.candidates?.length)
        host.append(node('p', 'Partial Filing review. Open Filing for the full scan.'));
      const batchBase = filingBase + '/batches/' + encodeURIComponent(batch.batch.id);
      const [{ picture }, { draft }] = await Promise.all([
        request(batchBase + '/picture'),
        request(batchBase + '/draft')
      ]);
      const match = filingMatch(row, batch, picture, draft);
      if (!match || !current()) return;
      const { file, route, binding } = match;
      const { reviewSend } = await import('./downloads-destination-review.js');
      if (!current()) return;
      const send = button('Send to ' + route.receiver_name, () =>
        reviewSend(
          file,
          route,
          {
            base: batchBase,
            current,
            onFiled: async result => {
              if (!current()) return;
              if (!sentOne(result, file)) {
                await reload('Send could not be confirmed. Check Filing history.');
                return;
              }
              await complete(
                row,
                'Sent to the top level of ' + route.receiver_name + '.',
                result.filing_id
              );
            }
          },
          binding
        )
      );
      host.prepend(send);
    } catch {
      // A plain anchor can have no manager at all. Files is independent.
      if (current() && host.childElementCount)
        host.append(node('p', 'Check the saved review in Filing.'));
    }
  }

  async function preview(row, place) {
    const { current, panel, status, footer, busy } = view('Review move', () => reload());
    status.textContent = 'Checking the file and linked folder…';
    footer.prepend(button('Cancel', () => reload()));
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

  async function ticket(row) {
    const { panel, status, current, footer, busy } = view('Review ticket');
    status.textContent = 'Checking available workspaces…';
    footer.prepend(button('Cancel', () => reload()));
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
      detail.value = 'Follow up on ' + row.label;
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
        } catch (error) {
          if (!current()) return;
          if (error.status === 409 || error.status === 400) {
            submitted = null;
            target.disabled = title.disabled = detail.disabled = false;
            status.textContent = error.message;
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

  function ticketButton(row, panel) {
    if (row.meta.ticket) panel.append(button('Review ticket', () => ticket(row)));
  }

  function choices({ row, match }, panel, current, places) {
    if (match)
      panel.append(button('Review move to ' + match.name, () => preview(row, match), 'dm-primary'));
    const others = places.filter(p => p !== match);
    if (others.length) {
      const folders = node('details');
      folders.append(node('summary', match ? 'Choose another folder' : 'Choose a linked folder'));
      for (const place of others) folders.append(button(place.name, () => preview(row, place)));
      panel.append(folders);
    }
    if (anchored) {
      const host = node('div', '', 'dm-filing');
      panel.append(host);
      void filing(row, host, current);
    }
    ticketButton(row, panel);
  }

  async function filingHistory(id, panel, current, busy) {
    const note = node('p', 'Checking the Filing receipt…');
    try {
      const { status } = await request(filingBase + '?review=downloads');
      if (!current() || status?.downloads_review !== 'ready') return;
      panel.append(filingLink());
      // After a reopen only the latest completed, single-file send is
      // surfaced here. A bulk Undo belongs in Filing's own review.
      if (!id) {
        const { filings } = await request(filingBase + '/filings?limit=1');
        const latest = filings?.[0];
        if (!current() || !singleSend(latest) || latest.not_moved !== 0) return;
        id = latest.filing_id;
      }
      const path = filingBase + '/filings/' + encodeURIComponent(id);
      panel.append(note);
      const { receipt } = await request(path);
      if (!current()) return;
      if (
        !singleSend(receipt) ||
        receipt.filing_id !== id ||
        receipt.not_moved_total !== 0 ||
        receipt.not_attempted !== 0 ||
        receipt.history_trimmed ||
        receipt.sends?.length !== 1
      )
        throw new Error();
      note.textContent =
        receipt.undo?.back === 1
          ? 'Returned from ' + receipt.sends[0].receiver_name + '.'
          : 'Sent to ' + receipt.sends[0].receiver_name + ' · top level';
      if (!receipt.undo_available) return;
      const undo = button('Undo send', async () => {
        undo.disabled = true;
        busy(true);
        try {
          const response = await fetch(path + '/undo', { method: 'POST' });
          const data = await response.json();
          if (!response.ok || data.undo?.back !== 1) throw new Error();
          if (current()) await reload('Returned to Downloads.');
          else await reloadIfClosed();
        } catch {
          if (current()) note.textContent = 'Could not confirm Undo. Check Filing history.';
        } finally {
          busy(false);
        }
      });
      panel.append(undo);
    } catch {
      if (current()) note.textContent = 'Open Filing to check this send.';
    }
  }
  return { choices, ticketButton, filingHistory };
}

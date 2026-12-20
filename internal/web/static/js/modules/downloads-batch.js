import { downloadsAnswer } from './downloads-answer.js';
import { differences } from './downloads-chat.js';
import { ruleOfferRow, sharedLists, tallyLines } from './downloads-learned.js';

const labels = { later: 'Decide later', keep: 'Keep here', trash: 'Move to Trash…' };
const original = row => ({ path: row.meta.path, selection: row.meta.moveSelection });
export function destinationLabel(choice) {
  return typeof choice === 'string'
    ? labels[choice]
    : [choice.label, choice.folder, choice.new_folder].filter(Boolean).join(' / ');
}
export function batchItems(rows, choices, approved) {
  return rows.map(row => {
    const choice = choices.get(row) || 'later';
    if (typeof choice === 'string') return { ...original(row), decision: choice };
    if (choice.new_folder && !approved.has(choice)) return { ...original(row), decision: 'later' };
    return {
      ...original(row),
      decision: 'move',
      into: choice.into,
      folder: choice.folder,
      destination: choice.selection,
      ...(choice.new_folder ? { new_folder: choice.new_folder, create: true } : {})
    };
  });
}
export function receiptText(receipt) {
  const count = result =>
    receipt.outcomes.filter(o => o.result === result && o.undo !== 'back').length;
  return `${count('moved')} moved · ${count('kept')} kept · ${count('trashed')} trashed`;
}

export function inboxBatches({
  node,
  button,
  view,
  request,
  back,
  load,
  refresh,
  link,
  places,
  ticketButton,
  chat,
  hasLead = () => true,
  workspaceId
}) {
  const call = (action, body = {}) => request({ action, ...body });
  const links = [{ dir_id: link, name: 'Downloads' }, ...places];
  // With nobody leading the workspace there is no one to ask. On a file's card
  // the same reviews carry the card's own labels, with its ticket among them,
  // and its own requests to the agent in place of a conversation. `latest`
  // gives a review the file as it is when the review opens.
  function controls(
    host,
    rows,
    visible,
    hidden,
    { asks, organize = 'Move to…', between = [], latest = open => open(rows) } = {}
  ) {
    const staffed = hasLead();
    if ((rows.length || visible.length) > 200) {
      host.append(node('span', 'Filter or select up to 200 files per batch.'));
      return;
    }
    if (!rows.length) {
      if (visible.length && staffed)
        host.append(button(`Suggest folders for all ${visible.length}…`, () => ask(visible, 0)));
      return;
    }
    const wrap = node('div', '', 'dm-more');
    const menu = node('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'More actions');
    const more = button('More', () => {
      if (!menu.hidden) more.focus();
      toggle(menu.hidden);
    });
    more.setAttribute('aria-haspopup', 'menu');
    function toggle(open, last = false) {
      menu.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
      if (open) (last ? menu.lastChild : menu.firstChild).focus();
    }
    if (rows.length === 2) menu.append(button('Compare contents', () => compare(rows, hidden)));
    if (staffed) menu.append(button('Suggest folders', () => latest(rows => ask(rows, hidden))));
    menu.append(
      button('Keep here', () => latest(rows => edit(rows, hidden, 'keep'))),
      button(labels.trash, () => latest(rows => edit(rows, hidden, 'trash')), 'dm-trash')
    );
    const items = [...menu.children];
    for (const item of items) {
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
    }
    // A mouse press on a button can blur the focused item before click in
    // WebKit. Keep focus inside until the selected action has run.
    wrap.onmousedown = e => e.preventDefault();
    wrap.onfocusout = e => {
      if (!wrap.contains(e.relatedTarget)) toggle(false);
    };
    wrap.onkeydown = e => {
      if (e.key === 'Escape' && !menu.hidden) {
        toggle(false);
        more.focus();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        const i = items.indexOf(e.target);
        if (i < 0 || e.key === 'Home' || e.key === 'End')
          toggle(true, e.key === 'ArrowUp' || e.key === 'End');
        else items[(i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length].focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    toggle(false);
    wrap.append(more, menu);
    if (staffed)
      host.append(...(asks || [button('Ask agent', () => chat(rows, hidden), 'dm-primary')]));
    host.append(
      button(organize, () => latest(rows => edit(rows, hidden, 'later'))),
      ...between,
      wrap
    );
  }
  async function compare(rows, hidden = 0) {
    const { panel, status, current } = view('Compare locally');
    status.textContent = 'Comparing bytes on this Mac…';
    for (const row of rows) panel.append(node('strong', row.label, 'dm-path'));
    panel.append(
      node(
        'p',
        'Only these two files are read, up to 32 MiB each. Nothing is sent to the lead or discarded.',
        'dm-note'
      )
    );
    const result = await call('compare', { items: rows.map(original) }).catch(() => null);
    if (!current()) return;
    status.textContent =
      { identical: 'Identical contents', different: 'Different contents' }[result?.comparison] ||
      'Inconclusive. Check access and size, then refresh the Inbox if a file changed.';
    if (result?.comparison === 'different') {
      panel.append(
        button('Explain differences', () => chat(rows, hidden, differences)),
        node('p', 'Opens a new conversation. Review what to share before sending.', 'dm-note')
      );
    }
  }
  function ask(rows, hidden) {
    const { panel, footer, status, current } = view('Suggest folders');
    status.textContent = `${rows.length} file${rows.length === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden by filters` : ''}. Only the listed filenames, types, destination names, earlier decisions and rules will be sent. No contents or comparison results.`;
    const names = node('details');
    names.append(node('summary', `Files to send · ${rows.length} of 200 max`));
    names.open = true;
    for (const row of rows) names.append(node('div', row.label));
    const field = node('label', 'Where should the lead look?');
    const select = node('select');
    for (const place of links) select.append(new Option(place.name, place.dir_id));
    if (links.length > 1 && links.length <= 32)
      select.append(new Option('All eligible linked folders, including Downloads', '*'));
    field.append(select);
    const list = node('section', '', 'dm-group');
    list.setAttribute('aria-live', 'polite');
    // The ask sends back exactly the lists shown here; the server refuses it
    // when they are no longer what it would send.
    const send = button(
      'Ask lead',
      () => {
        const turn = call('suggest', {
          items: rows.map(original),
          scope,
          approved: destinations,
          examples: shared.examples,
          rules: shared.rules
        });
        edit(rows, hidden, 'later', destinations, turn);
      },
      'dm-primary'
    );
    footer.replaceChildren(button('Cancel', back), send);
    panel.append(field, list, names);
    let sequence = 0,
      scope,
      destinations,
      shared;
    select.onchange = async () => {
      const generation = ++sequence;
      send.disabled = true;
      list.textContent = 'Checking destination names…';
      scope = select.value === '*' ? links.map(p => p.dir_id) : [select.value];
      try {
        const options = await call('destinations', { scope });
        if (!current() || sequence !== generation) return;
        const share = await call('share', { items: rows.map(original), scope, approved: options });
        if (!current() || sequence !== generation) return;
        destinations = options;
        shared = share;
        const destinationsList = node('details');
        const labels = node('ul');
        for (const d of options)
          labels.append(node('li', d.folder ? `${d.label}/${d.folder}` : d.label));
        destinationsList.append(
          node('summary', `Approved destinations · ${options.length} of 200 max`),
          labels
        );
        list.replaceChildren(
          destinationsList,
          node('p', 'Up to 32 links, two levels deep. New folders require your tick.', 'dm-note'),
          ...sharedLists(node, share)
        );
        send.disabled = false;
      } catch {
        if (current() && sequence === generation)
          list.textContent =
            'These folders are unavailable. Choose another scope or cancel to sort manually.';
      }
    };
    void select.onchange();
  }
  function edit(rows, hidden, initial, options = [], turn = null) {
    const choices = new Map(rows.map(row => [row, initial]));
    const edited = new Set();
    const approved = new Set();
    const destinations = options.filter(d => d.into !== link || d.folder);
    const reasons = new Map();
    const scope = `${rows.length} file${rows.length === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden by filters` : ''}`;
    let leadName = '';
    // The server keeps the lead's answer under this id; Confirm batch names
    // it so the tally compares with that answer, never with this page.
    let answerID = '';
    const title = 'Review batch';
    function draw() {
      const { panel, status, footer, current } = view(title);
      status.textContent =
        scope + ' · Keep here marks a file reviewed. Decide later leaves it pending.';
      const toolbar = node('div', '', 'dm-tools');
      const select = node('select');
      select.setAttribute('aria-label', 'Browse destinations');
      select.append(new Option('Choose a folder…', ''));
      for (const place of links) select.append(new Option(place.name, place.dir_id));
      const notice = node('p', '', 'dm-note');
      notice.setAttribute('role', 'status');
      const groups = node('div');
      const proceed = button(
        'Review changes',
        () => confirm(rows, batchItems(rows, choices, approved), scope, draw, answerID),
        'dm-primary'
      );
      footer.replaceChildren(button('Cancel', back), proceed);
      toolbar.append(select);
      panel.append(toolbar, notice, groups);
      select.onchange = async () => {
        if (!select.value) return;
        select.disabled = true;
        notice.textContent = 'Checking destinations…';
        try {
          const options = await call('destinations', { scope: [select.value] });
          if (!current()) return;
          for (const d of options) {
            if (d.into === link && !d.folder) continue;
            if (!destinations.some(o => o.into === d.into && o.folder === d.folder))
              destinations.push(d);
          }
          notice.textContent =
            select.value === link && options.length === 1
              ? 'No eligible subfolders in Downloads.'
              : 'Choose a destination for a group or a file below.';
          render();
        } catch {
          if (current())
            notice.textContent = 'Folder unavailable. Choose another or refresh the Inbox.';
        } finally {
          select.disabled = false;
        }
      };
      function picker(label, members, choice) {
        const el = node('select');
        el.setAttribute('aria-label', label);
        const options = [...Object.keys(labels), ...destinations];
        for (const [i, opt] of options.entries())
          el.append(new Option(destinationLabel(opt), String(i)));
        el.selectedIndex = options.indexOf(choice);
        el.onchange = () => {
          const next = options[el.selectedIndex];
          for (const row of members) {
            edited.add(row);
            choices.set(row, next);
          }
          render();
          const target = [...groups.querySelectorAll('select')].find(
            s => s.getAttribute('aria-label') === 'Destination for ' + members[0].label
          );
          target?.focus();
        };
        return el;
      }
      function render() {
        const byChoice = new Map();
        for (const row of rows) {
          const c = choices.get(row);
          if (!byChoice.has(c)) byChoice.set(c, []);
          byChoice.get(c).push(row);
        }
        groups.replaceChildren();
        for (const [choice, members] of byChoice) {
          const section = node('section', '', 'dm-group');
          const name = destinationLabel(choice);
          const line = node('div', '', 'dm-choice');
          line.append(node('h3', `${name} · ${members.length}`));
          if (members.length > 1) line.append(picker('Change group ' + name, members, choice));
          section.append(line);
          if (reasons.has(choice)) section.append(node('p', reasons.get(choice)));
          if (choice.new_folder) {
            const tick = node('input');
            tick.type = 'checkbox';
            tick.checked = approved.has(choice);
            tick.onchange = () => {
              if (tick.checked) approved.add(choice);
              else approved.delete(choice);
              update();
            };
            const label = node('label', '', 'dm-line');
            label.append(tick, node('span', 'Create ' + name + ' · otherwise decide later'));
            section.append(label);
          }
          for (const row of members) {
            const line = node('div', '', 'dm-choice');
            line.append(
              node('span', row.label),
              picker('Destination for ' + row.label, [row], choice)
            );
            section.append(line);
          }
          groups.append(section);
        }
        update();
      }
      function update() {
        const items = batchItems(rows, choices, approved);
        proceed.disabled = items.every(c => c.decision === 'later');
        if (leadName) {
          const moves = items.filter(c => c.decision === 'move').length;
          const later = items.filter(c => c.decision === 'later').length;
          notice.textContent = `${leadName} · ${moves} proposed moves · ${later} undecided. Check every destination.`;
        }
      }
      render();
      if (turn) {
        notice.textContent = 'Waiting for the lead. You can edit now; your choices take priority.';
        turn
          .then(({ lead, suggestions, answer_id }) => {
            if (!current()) return;
            if (suggestions.length !== rows.length) throw new Error('Incomplete suggestions.');
            answerID = answer_id || '';
            for (const [i, s] of suggestions.entries()) {
              const row = rows[i];
              if (edited.has(row)) continue;
              let choice = 'later';
              if (s.destination) {
                const approvedTarget = options.find(
                  d => d.selection === s.destination.selection && d.into === s.destination.into
                );
                if (!approvedTarget) continue;
                choice = destinations.find(
                  d => d.selection === approvedTarget.selection && d.new_folder === s.new_folder
                );
                if (!choice && s.new_folder) {
                  choice = { ...approvedTarget, new_folder: s.new_folder };
                  destinations.push(choice);
                }
                if (!choice) continue;
              }
              choices.set(row, choice);
              if (s.reason) reasons.set(choice, s.reason);
            }
            leadName = lead;
            const focus =
              groups.contains(document.activeElement) &&
              document.activeElement.getAttribute('aria-label');
            render();
            if (focus)
              (
                [...groups.querySelectorAll('select')].find(
                  el => el.getAttribute('aria-label') === focus
                ) || select
              ).focus();
          })
          .catch(error => {
            if (current())
              notice.textContent =
                (error.status ? error.message : 'Suggestions unavailable.') +
                ' Your selection is safe. Choose folders manually.';
          });
        turn = null;
      }
    }
    draw();
  }
  async function confirm(rows, items, scope, cancel, answerID = '') {
    const { panel, status, current, footer, busy } = view('Confirm changes', cancel, '← Review');
    const body = { id: crypto.randomUUID(), items };
    footer.replaceChildren(button('Cancel', cancel));
    status.textContent = 'Checking originals and destinations…';
    try {
      const { confirmation, review } = await call('preview', body);
      if (!current()) return;
      if (!confirmation || review.outcomes.length !== items.length)
        throw new Error('Invalid preview. Refresh Downloads.');
      const trash = items.filter(c => c.decision === 'trash').length;
      status.textContent =
        scope +
        ' · ' +
        (trash ? `${trash} to Trash. ` : '') +
        'Nothing has changed yet. Nothing will be overwritten.';
      items.forEach((c, i) => {
        const o = review.outcomes[i];
        if (o.name !== c.path) throw new Error('The selection changed.');
        const line = node('div', '', 'dm-choice');
        line.append(
          node('strong', c.path),
          node(
            'span',
            c.decision === 'move'
              ? (c.create ? 'Create and move to ' : 'Move to ') + o.destination
              : labels[c.decision],
            c.decision === 'trash' ? 'dm-trash' : ''
          )
        );
        panel.append(line);
      });
      const apply = button(
        trash ? 'Confirm including Trash' : 'Confirm batch',
        async () => {
          apply.disabled = true;
          busy(true);
          try {
            const receipt = await call('confirm', {
              ...body,
              confirmation,
              ...(answerID ? { answer_id: answerID } : {})
            });
            if (current()) await showResult(receipt, rows);
            else await refresh();
          } catch (error) {
            void refresh().catch(() => {});
            if (current())
              status.textContent = error.status
                ? error.message
                : 'Not confirmed. Check History before trying again.';
          } finally {
            busy(false);
          }
        },
        'dm-primary'
      );
      footer.append(apply);
    } catch (error) {
      if (current()) status.textContent = error.message;
    }
  }
  function showReceipt(receipt, host, screen) {
    const group = node('section', '', 'dm-group');
    group.append(
      node('h3', receiptText(receipt)),
      node('p', new Date(receipt.at).toLocaleString())
    );
    for (const o of receipt.outcomes) {
      const line = node('div', '', 'dm-choice');
      line.append(
        node('strong', o.name),
        node(
          'span',
          [
            o.result,
            o.destination,
            o.message,
            o.undo && (o.undo === 'back' ? 'Undone' : 'Undo: ' + o.undo)
          ]
            .filter(Boolean)
            .join(' · ')
        )
      );
      group.append(line);
    }
    if (receipt.can_undo) {
      const undo = button('Undo batch', async () => {
        undo.disabled = true;
        screen.busy(true);
        try {
          const result = await call('undo', { id: receipt.id });
          if (screen.current()) await showResult(result, [], true);
          else await refresh();
        } catch (error) {
          void refresh().catch(() => {});
          if (screen.current())
            screen.status.textContent = error.status
              ? error.message
              : 'Undo not confirmed. Check History.';
        } finally {
          screen.busy(false);
        }
      });
      group.prepend(undo);
    }
    host.append(group);
  }
  async function showResult(receipt, rows, undo = false) {
    const screen = view(undo ? 'Undo results' : 'Batch results', () => load());
    screen.footer.prepend(button('Back to inbox', () => load()));
    showReceipt(receipt, screen.panel, screen);
    // One row offering a rule this batch taught, when it taught one.
    if (!undo && receipt.offer)
      screen.panel.append(
        ruleOfferRow({ doc: screen.panel.ownerDocument, workspaceId, offer: receipt.offer })
      );
    if (rows.length === 1 && ['kept', 'moved'].includes(receipt.outcomes[0]?.result))
      ticketButton(rows[0], screen.panel);
    // The tally as this batch left it, under the result.
    void call('learned')
      .then(learned => {
        if (screen.current()) screen.panel.append(...tallyLines(node, learned?.tally));
      })
      .catch(() => {});
    try {
      const answer = downloadsAnswer(await refresh());
      if (screen.current())
        screen.status.textContent = `${answer.count} remaining${answer.partial ? ' · partial listing' : ''}. Undo never changes tickets.`;
    } catch {
      if (screen.current())
        screen.status.textContent = 'Remaining count unavailable. Refresh Downloads.';
    }
  }
  async function history(screen) {
    const host = node('div');
    screen.panel.append(host);
    try {
      const receipts = await call('history');
      if (!screen.current()) return;
      if (receipts.length)
        host.append(node('p', 'Inbox · last 8 batches. Undo never changes tickets.'));
      for (const receipt of receipts) showReceipt(receipt, host, screen);
    } catch {
      if (screen.current()) host.textContent = 'Inbox history unavailable. Check access.';
    }
  }
  // The same review for a typed request. It opens with nothing chosen.
  const organize = rows => edit(rows, 0, 'later');
  return { controls, compare, history, organize };
}

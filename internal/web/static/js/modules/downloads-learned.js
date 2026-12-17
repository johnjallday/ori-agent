// What Suggest folders learned in Downloads: the earlier decisions and the
// workspace's rules an ask sends besides the files and folders, and the tally
// of how the lead's suggestions fared. The server says what was learned; this
// module puts it in words and draws Learned in Downloads, one list in the
// order tally, rules, earlier decisions. All names are text nodes.
import { stationLink } from './workspace-station-link.js';

const count = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

// middleName shortens a long name in the middle, so its type stays visible.
export function middleName(name, max = 44) {
  const chars = Array.from(String(name));
  if (chars.length <= max) return chars.join('');
  const dot = chars.lastIndexOf('.');
  const tail = Math.min(dot > 0 ? chars.length - dot + 8 : 12, max - 8);
  return chars.slice(0, max - tail - 1).join('') + '…' + chars.slice(-tail).join('');
}

function shortDate(at) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// tallyLines is the tally where a folder shows it: one line, and a quieter
// line for the 30 before once there are 60. Nothing under 5 outcomes.
export function tallyLines(node, tally) {
  if (!tally?.line) return [];
  const lines = [node('p', tally.line, 'dm-tally')];
  if (tally.before) lines.push(node('p', tally.before, 'dm-note'));
  return lines;
}

// learnedRows is the panel's one list, in order: the tally, the rules, the
// earlier decisions. Each row is { kind, … } for the renderer.
export function learnedRows(view) {
  const rows = [];
  if (view?.tally?.line)
    rows.push({ kind: 'tally', text: view.tally.line, before: view.tally.before || '' });
  const rules = view?.rules || [];
  if (rules.length) {
    rows.push({ kind: 'heading', text: `Rules · ${rules.length}`, memory: true });
    for (const rule of rules) rows.push({ kind: 'rule', text: rule });
  }
  const examples = view?.examples || [];
  if (examples.length) {
    rows.push({ kind: 'heading', text: `Earlier decisions · ${examples.length}` });
    for (const e of examples)
      rows.push({
        kind: 'example',
        id: e.id,
        name: e.name,
        short: middleName(e.name),
        destination: e.destination,
        meta: [shortDate(e.at), e.changed ? 'you changed this' : ''].filter(Boolean).join(' · ')
      });
  }
  return rows;
}

// renderLearned draws Learned in Downloads into host and keeps it current
// after each Forget, Forget all and switch. request(body) posts one
// download-batch action and resolves to the list as it now is.
export function renderLearned({ host, request, memoryHref = '', onChange }) {
  const doc = host.ownerDocument;
  const el = (tag, text = '', cls = '') => {
    const node = doc.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (label, action, cls = '') => {
    const node = el('button', label, cls);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const status = el('p', '', 'dm-note');
  status.setAttribute('role', 'status');
  let view = null;
  let confirming = false;
  async function act(body, done) {
    status.textContent = 'Saving…';
    try {
      view = await request(body);
      status.textContent = done;
      onChange?.(view);
    } catch (error) {
      status.textContent = error?.message || 'Not saved. Check access and try again.';
    }
    confirming = false;
    paint();
  }
  function paint() {
    host.replaceChildren();
    if (!view) {
      host.append(status);
      return;
    }
    const list = el('ol', '', 'dm-learned-list');
    for (const row of learnedRows(view)) {
      const item = el('li', '', `dm-learned-${row.kind}`);
      if (row.kind === 'tally') {
        item.append(el('strong', row.text));
        if (row.before) item.append(el('small', row.before));
      } else if (row.kind === 'heading') {
        item.append(el('h3', row.text));
        if (row.memory && memoryHref) {
          const link = el('a', 'Edit rules in Memory');
          link.href = memoryHref;
          item.append(link);
        }
      } else if (row.kind === 'rule') {
        item.textContent = row.text;
      } else {
        const name = el('span', row.short, 'dm-learned-name');
        name.title = row.name;
        const line = el('span', '', 'dm-learned-line');
        line.append(name, el('span', ' → ' + row.destination, 'dm-learned-where'));
        item.append(
          line,
          el('small', row.meta),
          button('Forget', () =>
            act({ action: 'forget', example: row.id }, `Forgot ${row.name}. Nothing was moved.`)
          )
        );
        item.lastChild.setAttribute('aria-label', `Forget ${row.name}`);
      }
      list.append(item);
    }
    host.append(list);
    if (!view.examples.length)
      host.append(
        el(
          'p',
          view.on
            ? 'Nothing learned yet. Files you move or keep here after Suggest folders or an Inbox batch show up as earlier decisions.'
            : 'Nothing learned yet.',
          'dm-note'
        )
      );
    if (!view.on)
      host.append(
        el(
          'p',
          'Learning is off: no earlier decision is recorded or sent. Rules still go with every ask.',
          'dm-note'
        )
      );
    const actions = el('div', '', 'dm-learned-actions');
    if (view.examples.length && confirming)
      actions.append(
        el(
          'span',
          `Forget all ${count(view.examples.length, 'earlier decision', 'earlier decisions')}?`
        ),
        button(
          'Forget all',
          () => act({ action: 'forget-all' }, 'Forgot every earlier decision. Nothing was moved.'),
          'dm-primary'
        ),
        button('Keep them', () => {
          confirming = false;
          paint();
        })
      );
    else if (view.examples.length)
      actions.append(
        button('Forget all', () => {
          confirming = true;
          paint();
          host.querySelector('.dm-learned-actions .dm-primary')?.focus();
        })
      );
    const toggle = el('label', '', 'dm-line');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!view.on;
    box.onchange = () =>
      act(
        { action: 'learning', on: box.checked },
        box.checked
          ? 'Learning is on.'
          : 'Learning is off. Earlier decisions are kept but not sent.'
      );
    toggle.append(box, el('span', 'Learn from my moves in this folder'));
    actions.append(toggle);
    host.append(actions, status);
  }
  status.textContent = 'Reading what was learned…';
  paint();
  return request({ action: 'learned' })
    .then(next => {
      view = next;
      status.textContent = '';
      paint();
      return next;
    })
    .catch(() => {
      status.textContent = 'What was learned is unavailable. Check Downloads access in Files.';
      paint();
      return null;
    });
}

// acceptRuleOffer saves an offered rule, as written or as edited, through
// Memory's own accept: the owner's press on the revision Memory has now.
export async function acceptRuleOffer(workspaceId, offer, text, fetchImpl = globalThis.fetch) {
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/memory`;
  const read = await fetchImpl(base, { cache: 'no-store' });
  const memory = await read.json().catch(() => ({}));
  if (!read.ok || !memory.revision) throw new Error('Memory is unavailable. Save it from Memory.');
  const response = await fetchImpl(`${base}/suggestions/${encodeURIComponent(offer.id)}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: memory.revision, ...(text == null ? {} : { text }) })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(result.error?.message || result.message || 'The rule was not saved.');
  return result;
}

// ruleOfferRow is the one row under a move's result that offers a rule: Save
// rule, Edit, Not now. The offer already waits under the suggested rules in
// Memory, and Not now leaves it there. Nothing is saved without a press.
export function ruleOfferRow({ doc, workspaceId, offer, buttonClass = '', fetchImpl }) {
  const el = (tag, text = '', cls = '') => {
    const node = doc.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (label, action) => {
    const node = el('button', label, buttonClass);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const row = el('div', '', 'learned-offer');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Rule offer');
  const status = el('span', '', 'learned-offer-status');
  status.setAttribute('role', 'status');
  async function save(text) {
    status.textContent = 'Saving…';
    for (const b of row.querySelectorAll('button')) b.disabled = true;
    try {
      await acceptRuleOffer(workspaceId, offer, text, fetchImpl);
      // The rule usually ends with its own full stop, so it stands alone.
      row.replaceChildren(
        el('p', 'Saved as a rule. It goes with every ask.'),
        el('small', `“${text ?? offer.text}”`),
        status
      );
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
      for (const b of row.querySelectorAll('button')) b.disabled = false;
    }
  }
  function offerView() {
    row.replaceChildren(
      el('p', `Save as a rule? “${offer.text}”`, 'learned-offer-text'),
      el('small', offer.reason),
      actions([
        button('Save rule', () => save(null)),
        button('Edit', editView),
        button('Not now', () => {
          row.replaceChildren(el('small', 'Not saved. It waits under Suggested rules in Memory.'));
        })
      ]),
      status
    );
  }
  function editView() {
    const label = el('label', 'Rule', 'learned-offer-edit');
    const input = el('input');
    input.type = 'text';
    input.maxLength = 300;
    input.value = offer.text;
    label.append(input);
    row.replaceChildren(
      label,
      actions([button('Save rule', () => save(input.value.trim())), button('Cancel', offerView)]),
      status
    );
    input.focus();
  }
  function actions(buttons) {
    const box = el('div', '', 'learned-offer-actions');
    box.append(...buttons);
    return box;
  }
  offerView();
  return row;
}

// learnedRequest posts one action to a Downloads link's batch endpoint.
export function learnedRequest(workspaceId, link, fetchImpl = globalThis.fetch) {
  const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/directories/${encodeURIComponent(link)}/download-batch`;
  return async body => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        result.message ||
          result.error?.message ||
          (typeof result.error === 'string' && result.error) ||
          'Not saved.'
      );
    return result;
  };
}

// memoryHrefHere is the Memory station of the workspace this page shows.
export function memoryHrefHere(location = globalThis.location) {
  const slug = /^\/workspaces\/([^/?#]+)/.exec(location?.pathname || '')?.[1] || '';
  return stationLink(slug, 'memory');
}

// openLearnedDialog shows Learned in Downloads on its own, for Files and the
// Downloads report. It reads and changes only what was learned.
export function openLearnedDialog({ workspaceId, link, memoryHref = memoryHrefHere(), onChange }) {
  const doc = globalThis.document;
  const dialog = doc.createElement('dialog');
  dialog.className = 'dm-room dm-learned-room';
  dialog.setAttribute('aria-label', 'Learned in Downloads');
  const header = doc.createElement('header');
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  const panel = doc.createElement('section');
  panel.className = 'dm-panel';
  const heading = doc.createElement('h2');
  heading.textContent = 'Learned in Downloads';
  heading.tabIndex = -1;
  const body = doc.createElement('div');
  panel.append(body);
  header.append(heading, close);
  dialog.append(header, panel);
  doc.body.append(dialog);
  const done = () => {
    dialog.close();
    dialog.remove();
  };
  close.onclick = done;
  dialog.oncancel = event => {
    event.preventDefault();
    done();
  };
  dialog.showModal();
  heading.focus({ preventScroll: true });
  renderLearned({ host: body, request: learnedRequest(workspaceId, link), memoryHref, onChange });
  return dialog;
}

// "Also sent: 12 earlier decisions from this folder and 3 rules." or "".
// `upTo` says the number is a most, when the place is not chosen yet.
export function sharedText(examples, rules, upTo = false) {
  const parts = [];
  if (examples)
    parts.push(
      `${upTo ? 'up to ' : ''}${count(examples, 'earlier decision', 'earlier decisions')} from this folder`
    );
  if (rules) parts.push(count(rules, 'rule', 'rules'));
  return parts.length ? `Also sent: ${parts.join(' and ')}.` : '';
}

// One earlier decision as an ask lists it: "hotel-receipt.pdf → Travel/Receipts".
export function exampleLine(example) {
  const where = example.folder || 'kept where it was';
  return `${example.name} → ${where}${example.changed ? ' · you changed this' : ''}`;
}

// The two lists an Inbox ask shows before Ask lead, exactly as it sends them.
export function sharedLists(node, share) {
  const lists = [];
  const text = sharedText(share.examples.length, share.rules.length);
  if (!text) return lists;
  lists.push(node('p', text, 'dm-note'));
  if (share.examples.length) {
    const details = node('details');
    const items = node('ul');
    for (const example of share.examples) items.append(node('li', exampleLine(example)));
    details.append(node('summary', `Earlier decisions to send · ${share.examples.length}`), items);
    lists.push(details);
  }
  if (share.rules.length) {
    const details = node('details');
    const items = node('ul');
    for (const rule of share.rules) items.append(node('li', rule));
    details.append(node('summary', `Rules to send · ${share.rules.length}`), items);
    lists.push(details);
  }
  return lists;
}

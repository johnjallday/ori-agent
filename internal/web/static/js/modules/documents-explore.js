import {
  chooseNames,
  nameIcon,
  namesPreview,
  namesPrivacy,
  reviewFolders,
  selectedNames
} from './documents-names.js';

export const askManagerLabel = manager => `Ask ${manager}`;

// All private text stays in this dialog's lifetime. No excerpt is attached to
// the persistent draft, to a chat or to a Library save.
export function documentsExplore({
  host,
  panel,
  node,
  button,
  request,
  manager,
  data,
  start,
  back,
  recover,
  excludedExcerpts = new Set(),
  excludedNames = new Set(),
  complete,
  access
}) {
  // A recovered report can withhold additional names. Keep local opt-outs too.
  for (const name of data.withheld || []) excludedNames.add(name);
  const revision = data.revision;
  let pending;
  let sendingNames = false;
  function cancel() {
    pending?.abort();
    pending = null;
    const interrupted = sendingNames;
    sendingNames = false;
    return interrupted;
  }
  function begin(title) {
    cancel();
    start(title, 'share');
  }
  function leave() {
    cancel();
    back();
  }
  function run() {
    cancel();
    pending = new AbortController();
    const signal = pending.signal;
    return {
      current: () => !signal.aborted && host.open && panel.isConnected,
      ask: fields => request({ revision, ...fields }, signal)
    };
  }
  function check(name, checked, onchange, folders) {
    const label = node('label', '', 'doc-check');
    const input = node('input', '');
    input.type = 'checkbox';
    input.checked = checked;
    input.value = name;
    input.onchange = onchange;
    label.append(input);
    if (folders) label.append(nameIcon(node, folders.has(name)));
    label.append(node('span', name));
    return { label, input };
  }
  function footer(left, right) {
    const row = node('div', '', 'doc-actions');
    row.append(left, right);
    panel.append(row);
  }

  function read(chosen = []) {
    begin('Explore further');
    const candidates = data.readable || [];
    const uncertain = data.ungrouped?.find(name => data.ungrouped_status?.[name] === 'unmatched');
    const group = data.suggestion;
    panel.append(
      node(
        'h3',
        uncertain && group
          ? `Does “${uncertain}” belong with ${group.name}?`
          : 'Which connections should I check?'
      ),
      node(
        'p',
        'Choose up to three top-level files. I’ll read them on this device and show you the short excerpts before you decide what to share.',
        'doc-lead'
      )
    );
    const list = node('div', '', 'doc-checks');
    const status = node(
      'p',
      'Local read only. Closing this review discards the preview.',
      'doc-note'
    );
    status.setAttribute('role', 'status');
    const submit = button(
      'Read locally',
      async () => {
        const selected = values();
        const job = run();
        submit.disabled = true;
        for (const box of boxes) box.disabled = true;
        const rows = [];
        try {
          for (const name of selected) {
            status.textContent = `Reading ${name} on this device…`;
            const { approval } = await job.ask({ action: 'review_read', name });
            if (!job.current()) return;
            const { text, receipt, truncated } = await job.ask({
              action: 'read_once',
              name,
              approval
            });
            if (!job.current()) return;
            rows.push({ name, text, receipt, truncated });
          }
          share(rows);
        } catch {
          if (!job.current()) return;
          status.textContent =
            'I couldn’t read that selection. Check the original files and folder access. No excerpts were sent.';
          if (access) status.append(button('Folder access', access));
          update();
        }
      },
      true
    );
    const boxes = candidates.map(name => {
      const { label, input } = check(name, chosen.includes(name), update);
      list.append(label);
      return input;
    });
    const values = () => boxes.filter(b => b.checked).map(b => b.value);
    function update() {
      const count = values().length;
      for (const box of boxes) box.disabled = !box.checked && count >= 3;
      submit.disabled = count === 0;
    }
    update();
    panel.append(list, status);
    footer(button('Back to report', leave), submit);
  }

  function share(rows) {
    const excerpts = Boolean(rows);
    begin(excerpts ? 'Choose what to share' : chooseNames);
    const excluded = excerpts ? excludedExcerpts : excludedNames;
    const names = rows?.map(r => r.name) || data.review_names || [];
    const folders = excerpts ? null : reviewFolders(data);
    const disclosure = excerpts
      ? node(
          'p',
          'Only the selected excerpts and their filenames will be shared with AI.',
          'doc-lead'
        )
      : namesPrivacy(
          node,
          'Only the names you approve will be shared with AI. File contents and paths stay on your Mac.'
        );
    panel.append(disclosure);
    if (!excerpts && data.reused?.length)
      panel.append(node('p', `Earlier names available for context · ${data.reused.join(' · ')}`));
    const list = node('div', '', excerpts ? 'doc-checks' : 'doc-checks doc-names');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', excerpts ? 'Excerpts' : 'File and folder names');
    const count = node(excerpts ? 'small' : 'strong', '');
    count.setAttribute('aria-live', 'polite');
    const all = button('Clear selection', () => {
      const checked = !boxes.some(box => box.checked);
      for (const box of boxes) box.checked = checked;
      refresh();
    });
    const boxes = names.map(name => {
      const { label, input } = check(name, !excluded.has(name), refresh, folders);
      list.append(label);
      return input;
    });
    const bar = node('div', '', 'doc-between');
    bar.append(count, all);
    const preview = node('section', '', excerpts ? 'doc-payload' : 'doc-payload doc-name-preview');
    const info = node('p', '', 'form-text');
    info.setAttribute('role', 'status');
    const send = button(askManagerLabel(manager), null, true);
    send.setAttribute('aria-description', disclosure.textContent);
    send.classList.add('doc-review-send');
    const ready = node('span', '', 'doc-send-label');
    ready.append(...send.childNodes);
    const working = node('span', 'Working', 'doc-working');
    working.append(node('span', '…'));
    send.append(ready, working);
    const change = button(excerpts ? 'Change files' : 'Keep it local', () =>
      excerpts ? read(names) : leave()
    );
    if (excerpts) panel.append(list, bar);
    else panel.append(bar, list);
    panel.append(preview, info);
    footer(change, send);
    async function refresh() {
      const job = run();
      send.disabled = true;
      send.onclick = null;
      for (const box of boxes) {
        if (box.checked) excluded.delete(box.value);
        else excluded.add(box.value);
      }
      const selected = boxes.filter(b => b.checked).map(b => b.value);
      count.textContent = `${selected.length} of ${names.length} ${excerpts ? 'excerpts' : 'names'} selected`;
      all.textContent = selected.length ? 'Clear selection' : 'Select all';
      const chosen = rows?.filter(row => selected.includes(row.name));
      const selection = excerpts
        ? { excerpts: chosen.map(({ name, text, receipt }) => ({ name, text, receipt })) }
        : { names: selected };
      const expanded = preview.querySelector('.doc-selected')?.open;
      preview.replaceChildren();
      for (const row of chosen || []) {
        preview.append(node('strong', row.name), node('blockquote', row.text));
        if (row.truncated) preview.append(node('small', 'Only the beginning is shown.'));
      }
      preview.hidden = !selected.length;
      if (!selected.length) {
        info.textContent = 'Nothing selected. Nothing to send.';
        return;
      }
      if (!excerpts) preview.append(selectedNames(node, selected, folders, expanded));
      // A new grouping needs two folders. A later batch may only have
      // loose names left to review.
      const folderCount = folders && selected.filter(name => folders.has(name)).length;
      if (folders?.size >= 2 && folderCount < 2) {
        info.textContent = folderCount
          ? 'Choose one more folder to see a suggestion.'
          : 'Choose at least two folders to see a suggestion.';
        return;
      }
      info.textContent = 'Checking the selection and destination…';
      let plan;
      try {
        plan = await job.ask({ action: 'preview_review', selection });
      } catch {
        if (!job.current()) return;
        info.textContent =
          'No request sent to a model. Check the manager’s model and the original files.' +
          (excerpts
            ? ' Excerpts with sensitive text or names left out of the review can’t be shared.'
            : '');
        info.append(
          button('Check again', refresh),
          button('Reload report', () => recover(''))
        );
        return;
      }
      if (!job.current()) return;
      const model = `${plan.provider} · ${plan.model}`;
      if (excerpts) {
        const heading = node('div', '', 'doc-between');
        heading.append(node('strong', 'Exact request'), node('small', model));
        preview.prepend(
          heading,
          node('p', 'Which folders do these excerpts connect? Use only the text below.')
        );
      } else {
        namesPreview({ node, preview, manager }, model, folders);
      }
      const details = node('details', '');
      details.append(
        node('summary', 'Full instructions and data'),
        node('pre', plan.instructions),
        node('pre', plan.payload)
      );
      preview.append(details);
      info.textContent = plan.codex_cli
        ? 'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 45 seconds. Replies up to 8 KiB.'
        : 'One request. No chat history, tools or ongoing access.';
      send.disabled = false;
      send.onclick = async () => {
        send.disabled = all.disabled = true;
        send.setAttribute('aria-busy', 'true');
        boxes.forEach(box => {
          box.disabled = true;
        });
        info.textContent = excerpts
          ? 'Checking for connections in the excerpts…'
          : 'Reviewing just the selected names…';
        sendingNames = !excerpts;
        change.textContent = 'Stop review';
        change.onclick = () => {
          const stopped = cancel();
          const message = 'Review stopped. Anything already sent can’t be recalled.';
          if (stopped) recover(message);
          else back(message);
        };
        try {
          const result = await job.ask({
            action: 'send_review',
            selection,
            approval: plan.approval
          });
          if (!job.current()) return;
          sendingNames = false;
          complete(result, chosen);
        } catch {
          if (!job.current()) return;
          const message = 'I couldn’t verify a result. The request may have reached the model.';
          if (cancel()) {
            recover(message);
            return;
          }
          info.textContent = message + ' Check the selection again before retrying.';
          change.textContent = 'Back to report';
          change.onclick = leave;
          all.disabled = false;
          boxes.forEach(box => {
            box.disabled = false;
          });
          info.append(button('Check again', refresh));
        } finally {
          send.removeAttribute('aria-busy');
        }
      };
    }
    refresh();
  }
  return { read, share, cancel };
}

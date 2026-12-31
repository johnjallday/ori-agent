import { nameRequest } from './documents-request.js';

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
  teach,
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
  function check(name, checked, onchange) {
    const label = node('label', '', 'doc-check');
    const input = node('input', '');
    input.type = 'checkbox';
    input.checked = checked;
    input.value = name;
    input.onchange = onchange;
    label.append(input);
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

  function excerptRequest(rows, refresh) {
    const disclosure = node(
      'p',
      'Only the selected excerpts and their filenames will be shared with AI.',
      'doc-lead'
    );
    const list = node('div', '', 'doc-checks');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Excerpts');
    const count = node('small', '');
    count.setAttribute('aria-live', 'polite');
    const all = button('Clear selection', () => {
      const checked = !boxes.some(box => box.checked);
      for (const box of boxes) box.checked = checked;
      refresh();
    });
    const boxes = rows.map(({ name }) => {
      const { label, input } = check(name, !excludedExcerpts.has(name), refresh);
      list.append(label);
      return input;
    });
    const bar = node('div', '', 'doc-between');
    bar.append(count, all);
    const preview = node('section', '', 'doc-payload');
    panel.append(disclosure, list, bar, preview);
    return {
      prepare() {
        const chosen = rows.filter(({ name }, i) => {
          if (boxes[i].checked) excludedExcerpts.delete(name);
          else excludedExcerpts.add(name);
          return boxes[i].checked;
        });
        count.textContent = `${chosen.length} of ${rows.length} excerpts selected`;
        all.textContent = chosen.length ? 'Clear selection' : 'Select all';
        preview.replaceChildren();
        for (const row of chosen) {
          preview.append(node('strong', row.name), node('blockquote', row.text));
          if (row.truncated) preview.append(node('small', 'Only the beginning is shown.'));
        }
        preview.hidden = !chosen.length;
        return {
          chosen,
          description: disclosure.textContent,
          selection: {
            excerpts: chosen.map(({ name, text, receipt }) => ({ name, text, receipt }))
          },
          error: chosen.length ? '' : 'Nothing selected. Nothing to send.'
        };
      },
      show(plan, model) {
        const heading = node('div', '', 'doc-between');
        heading.append(node('strong', 'Exact request'), node('small', model));
        preview.prepend(
          heading,
          node('p', 'Which folders do these excerpts connect? Use only the text below.')
        );
        const details = node('details', '');
        details.append(
          node('summary', 'Full instructions and data'),
          node('pre', plan.instructions),
          node('pre', plan.payload)
        );
        preview.append(details);
      },
      disable(disabled) {
        all.disabled = disabled;
        for (const box of boxes) box.disabled = disabled;
      }
    };
  }

  function share(rows, guide = false) {
    const excerpts = Boolean(rows);
    begin(excerpts ? 'Choose what to share' : `Your request to ${manager}`);
    const view = excerpts
      ? excerptRequest(rows, refresh)
      : nameRequest({
          node,
          button,
          panel,
          manager,
          data:
            guide && data.guide_names
              ? { ...data, review_names: data.guide_names, reused: [] }
              : data,
          excludedNames,
          refresh,
          guide
        });
    const info = node('p', '', 'form-text');
    info.setAttribute('role', 'status');
    const send = button(askManagerLabel(manager), null, true);
    send.classList.add('doc-review-send');
    const ready = node('span', '', 'doc-send-label');
    ready.append(...send.childNodes);
    const working = node('span', 'Working', 'doc-working');
    working.append(node('span', '…'));
    send.append(ready, working);
    const change = button(excerpts ? 'Change files' : 'Keep it local', () =>
      excerpts ? read(rows.map(row => row.name)) : leave()
    );
    panel.append(info);
    footer(change, send);
    if (view.model) change.after(view.model);
    // A guide never depends on the model. The owner can write it themselves.
    function byHand(selection) {
      if (!selection.guide || !teach) return;
      info.append(
        button('Write it myself', () => {
          cancel();
          teach();
        })
      );
    }
    async function refresh() {
      const job = run();
      send.disabled = true;
      send.onclick = null;
      const { selection, chosen, description, error, lookup, retry } = view.prepare();
      send.setAttribute('aria-description', description);
      if (lookup) {
        info.textContent = '';
        const listings = await job
          .ask({ action: 'list_inside', folders: lookup })
          .catch(() => ({}));
        if (job.current()) view.loaded(lookup, listings);
        return;
      }
      if (error) {
        info.textContent = error;
        if (retry) info.append(button('Try again', retry));
        return;
      }
      info.textContent = 'Checking the selection and destination…';
      let plan;
      try {
        plan = await job.ask({ action: 'preview_review', selection });
      } catch {
        if (!job.current()) return;
        info.textContent =
          (selection.inside?.length
            ? 'Nothing sent. Check the model or reopen the report if a folder changed.'
            : 'No request sent to a model. Check the manager’s model and the original files.') +
          (excerpts
            ? ' Excerpts with sensitive text or names left out of the review can’t be shared.'
            : '');
        info.append(
          button('Check again', refresh),
          button('Reload report', () => recover(''))
        );
        byHand(selection);
        return;
      }
      if (!job.current()) return;
      const model = `${plan.provider} · ${plan.model}`;
      view.show(plan, model);
      info.textContent = plan.codex_cli
        ? 'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 45 seconds. ' +
          `Replies up to ${selection.guide ? 16 : 8} KiB.`
        : excerpts
          ? 'One request. No chat history, tools or ongoing access.'
          : '';
      send.disabled = false;
      send.onclick = async () => {
        send.disabled = true;
        send.setAttribute('aria-busy', 'true');
        view.disable(true);
        info.textContent = excerpts ? 'Checking for connections in the excerpts…' : '';
        sendingNames = !excerpts && !selection.guide;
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
          complete(result, chosen, plan);
        } catch (failure) {
          if (!job.current()) return;
          if (!excerpts && failure.reviewStatus) {
            // The server rejected this attempt before saving. Keep the draft
            // and require a new preview and another click before sending.
            cancel();
            view.disable(false);
            change.textContent = 'Keep it local';
            change.onclick = leave;
            send.onclick = null;
            send.disabled = true;
            info.textContent =
              failure.reviewStatus === 422
                ? selection.guide
                  ? 'I couldn’t match a guide to the selected names. Nothing was saved.'
                  : 'I couldn’t match my suggestions to the folders you selected. Nothing was saved.'
                : 'The model didn’t return a complete reply. Your selection is still here.';
            info.append(button('Check again', refresh));
            byHand(selection);
            return;
          }
          const message = 'I couldn’t verify a result. The request may have reached the model.';
          if (cancel()) {
            recover(message);
            return;
          }
          info.textContent = message + ' Check the selection again before retrying.';
          change.textContent = 'Back to report';
          change.onclick = leave;
          view.disable(false);
          info.append(button('Check again', refresh));
        } finally {
          send.removeAttribute('aria-busy');
        }
      };
    }
    refresh();
  }
  return { read, share, guide: () => share(undefined, true), cancel };
}

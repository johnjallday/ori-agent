import { rooms } from './away-links.js';

export function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

export function button(text, action, primary = false) {
  const b = node('button', text);
  b.type = 'button';
  b.className = `modern-btn modern-btn-${primary ? 'primary' : 'quiet'} modern-btn-sm`;
  b.onclick = action;
  return b;
}

// Signal invalidation only, never send a finding or grant to another tab.
let changes;
if (typeof window !== 'undefined' && window.BroadcastChannel) {
  changes = new window.BroadcastChannel('ori-away-reviews');
}

export function onAwayChange(listener) {
  changes?.addEventListener('message', listener);
  return () => changes?.removeEventListener('message', listener);
}

export function notifyScanStarted() {
  changes?.postMessage('changed');
  document.dispatchEvent(new Event('file-scan-changed'));
}

export async function post(body) {
  const res = await fetch('/api/heading-out/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(String(res.status));
  if (
    body.file?.edit ||
    body.collection?.choice ||
    body.collection?.source ||
    ['scan', 'scan-pause', 'scan-resume', 'scan-stop', 'scan-save', 'scan-delete'].includes(
      body.action
    ) ||
    [
      'share',
      'withdraw',
      'stop-discovery',
      'connection',
      'activate',
      'forget',
      'dismiss',
      'resume',
      'pause'
    ].includes(body.action)
  )
    changes?.postMessage('changed');
  return res.json();
}

export const depth = {
  readable: 'Read locally',
  partial: 'Partial local read',
  metadata: 'Metadata only',
  unsupported: 'Metadata only · unsupported format',
  unreadable: 'Metadata only · text unavailable'
};

// No ambient lookups or client-side finding cache. Even a click from a freshly
// rendered report must go back through current scope and version checks.
export function openAwayFiles(key, workspace, initial, refreshReport, options = {}) {
  const dialog = node('dialog');
  dialog.className = 'away-file';
  dialog.setAttribute('aria-label', 'Away findings');
  const head = node('header');
  const body = node('section');
  body.tabIndex = -1;
  head.append(
    node('strong', `${rooms[key]} · Away findings`),
    button('Close', () => dialog.close())
  );
  dialog.append(head, body);
  document.body.append(dialog);
  const hide = () => {
    if (document.hidden) dialog.close();
  };
  // Only connection links depend on cross-workspace sharing. Keep ordinary
  // correction drafts open; saving them rechecks the version and revision.
  const unsubscribe = initial?.review && onAwayChange(() => dialog.close());
  document.addEventListener('visibilitychange', hide);
  dialog.onclose = () => {
    if (unsubscribe) unsubscribe();
    document.removeEventListener('visibilitychange', hide);
    dialog.remove();
  };
  dialog.showModal();
  if (options.unavailable) {
    body.append(node('p', 'No current finding. Check folder access and the workspace manager.'));
    return;
  }
  let offset = 0;
  async function load(ref, source, edit, revision, explain = false) {
    body.replaceChildren(
      node('p', edit ? 'Updating saved findings…' : 'Checking the saved review…')
    );
    try {
      const result = await post({
        action: 'file',
        revision,
        file: { key, workspace, ref, offset, source, edit, peer: options.peer }
      });
      if (edit) {
        refreshReport?.(result.revision);
        if (!dialog.open) return;
        // Correcting a displayed field changes the connection hint. Never
        // retry the old link or convert it to a less restricted file link.
        if (ref.review && edit.field === 'category') {
          body.replaceChildren(
            node('p', 'Category updated. Reopen the source from your refreshed report.')
          );
          body.focus();
          return;
        }
        if (edit.action !== 'forget')
          return load(ref, undefined, undefined, undefined, !!edit.preference);
        body.replaceChildren(node('p', 'Findings forgotten. The original file hasn’t changed.'));
        if (!initial) body.append(button('Reviewed files', () => load()));
        body.focus();
        return;
      }
      if (!dialog.open) return;
      const folder = result.folders[0];
      body.replaceChildren();
      if (ref) {
        if (!initial) body.append(button('← Reviewed files', () => load()));
        const active = result.state === 'waiting' || result.state === 'running';
        const save = active ? null : change => load(ref, undefined, change, result.revision);
        const keep =
          options.keep &&
          (finding => {
            dialog.close();
            options.keep(finding);
          });
        details(body, folder, folder.findings[0], load, save, explain, options.peer, keep);
      } else {
        body.append(node('h2', `${folder.manager} · Reviewed files`));
        if (!folder.findings?.length) body.append(node('p', 'No saved findings in this review.'));
        for (const d of folder.findings || []) {
          if (!d.ref) {
            body.append(node('p', 'Skipped · file changed or unavailable.'));
            continue;
          }
          const open = button('', () => load(d.ref));
          open.classList.add('away-file-entry');
          open.append(node('bdi', d.path), node('small', depth[d.status]));
          if (d.analyzed) open.append(node('strong', 'AI suggestion available'));
          body.append(open);
        }
        const page = next => {
          offset = next;
          return load();
        };
        if (offset) body.append(button('Previous files', () => page(offset - 8)));
        if (folder.next) body.append(button('More files', () => page(folder.next)));
      }
    } catch (error) {
      if (error.message === '409' || edit) refreshReport?.();
      body.replaceChildren(
        node(
          'p',
          error.message === '409'
            ? 'No current finding. The file, review or folder access may have changed.'
            : 'Couldn’t check this review. Check local access on this Mac.'
        )
      );
    }
    const quote = body.querySelector('blockquote, .away-reasons');
    body.scrollTop = 0;
    (quote || body).focus();
    quote?.scrollIntoView({ block: 'nearest' });
  }
  void load(initial, initial?.review ? 'reference' : undefined);
}

function preferenceForm(parent, pattern, suggestion, apply) {
  const box = node('fieldset');
  box.append(node('legend', 'Preview · this workspace only'));
  function entry(label, value, limit) {
    const row = node('label', label);
    const input = node('input');
    input.maxLength = limit;
    input.value = value;
    row.append(input);
    box.append(row);
    return input;
  }
  const words = entry('Filename contains these consecutive words', pattern, 100);
  const category = entry('Suggest category', suggestion, 240);
  box.append(
    node(
      'small',
      'Use words from the example, in order. Matches ignore case and punctuation at the same review depth. File corrections take priority.'
    ),
    button(
      'Save preference',
      () => {
        const pattern = words.value
          .trim()
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter(Boolean)
          .join(' ');
        const suggestion = category.value.trim();
        if (!pattern || !suggestion) return (pattern ? category : words).focus();
        apply({ pattern, suggestion });
      },
      true
    ),
    button('Cancel preview', () => box.remove())
  );
  parent.querySelector('fieldset')?.remove();
  parent.append(box);
  words.focus();
}

function preferences(parent, learning, save) {
  for (const p of learning.matches || []) {
    const item = node('article');
    item.append(
      node('strong', `Saved from ${p.example}`),
      node('p', `“${p.pattern}” → ${p.suggestion}`)
    );
    if (save && learning.enabled)
      item.append(
        button('Change preference', () =>
          preferenceForm(item, p.pattern, p.suggestion, values =>
            save({ action: 'revise', preference: { id: p.id, ...values } })
          )
        )
      );
    if (save)
      item.append(
        button('Forget preference', () =>
          save({ action: 'forget-preference', preference: { id: p.id } })
        )
      );
    parent.append(item);
  }
}

function correction(line, field, value, save, learning) {
  const correct = button(value ? 'Edit correction' : 'Correct', () => {
    correct.hidden = true;
    const form = node('form');
    const label = node('label', 'Your correction · this version only');
    const input = node('input');
    input.required = true;
    input.maxLength = 240;
    input.value = value || '';
    label.append(input);
    const canLearn = field === 'category' && learning?.enabled && learning.can_save;
    const submit = button(canLearn ? 'Just this file' : 'Save correction', null, true);
    submit.type = 'submit';
    submit.disabled = !input.value.trim();
    input.oninput = () => {
      submit.disabled = !input.value.trim();
    };
    form.onsubmit = event => {
      event.preventDefault();
      save({ action: 'correct', field, value: input.value.trim() });
    };
    form.append(
      label,
      submit,
      button('Cancel', () => {
        form.remove();
        correct.hidden = false;
        correct.focus();
      })
    );
    if (canLearn) {
      form.append(
        button('Preview preference', () => {
          if (!input.value.trim()) return input.focus();
          preferenceForm(form, learning.preview || '', input.value.trim(), preference => {
            if (!input.value.trim()) return input.focus();
            save({ action: 'correct', field, value: input.value.trim(), preference });
          });
        })
      );
    }
    line.append(form);
    input.focus();
  });
  line.append(correct);
  if (value) line.append(button('Remove correction', () => save({ action: 'clear', field })));
}

function followup(body, d, decision, save, keep) {
  const row = node('article');
  row.className = 'away-followup';
  const status = { pending: 'Needs you', dismissed: 'Dismissed', completed: 'Handled' };
  row.append(node('strong', `${status[decision.state]} · ${decision.title}`));
  if (decision.related) row.append(node('bdi', decision.related));
  if (save && decision.state === 'pending') {
    const choices = node('div');
    const peer = decision.peer;
    if (peer) {
      const review = button('Review comparison', () => {
        const confirm = button(
          'Confirm: Keep both',
          () => save({ action: 'keep-both', peer }),
          true
        );
        choices.replaceChildren(
          node(
            'p',
            `Keep “${d.path}” and “${decision.related}”? This records your choice only. Neither file moves.`
          ),
          confirm,
          button('Cancel', () => {
            choices.replaceChildren(review, dismiss);
            review.focus();
          })
        );
        confirm.focus();
      });
      choices.append(review);
    } else if (keep) choices.append(button('Keep on Desktop', () => keep(d)));
    else choices.append(node('p', 'Open in Workbench to keep this file.'));
    const dismiss = button('Dismiss finding', () => save({ action: 'dismiss-finding', peer }));
    choices.append(dismiss);
    row.append(choices);
  }
  body.append(row);
}

function details(body, folder, d, load, save, explain, target, keep) {
  const title = node('h2');
  title.append(node('bdi', d.path));
  body.append(
    title,
    node(
      'p',
      `${folder.manager} · Reviewed ${new Date(d.checked).toLocaleString()}${d.reused ? ' · reused' : ''}`
    ),
    node('strong', depth[d.status]),
    node('p', d.contents ? 'Approved for local reading' : 'Contents not requested'),
    node('p', `Modified ${new Date(d.modified).toLocaleString()}`)
  );
  if (d.arrival) body.append(node('p', `Downloaded ${new Date(d.arrival).toLocaleString()}`));
  if (d.advice) {
    const note = node('aside');
    note.className = 'away-advice';
    const why = button(explain ? 'Hide explanation' : 'Why this?', () =>
      load(d.ref, undefined, undefined, undefined, !explain)
    );
    why.setAttribute('aria-expanded', String(explain));
    note.append(node('strong', d.advice.title), why);
    const ai = d.advice.ai;
    if (ai)
      note.append(
        node('p', `AI suggestion: ${ai.category}`),
        node('small', `${ai.provider} · ${ai.model} · ${ai.source}`)
      );
    if (explain) {
      const reasons = node('div');
      reasons.className = 'away-reasons';
      reasons.tabIndex = -1;
      for (const reason of d.advice.reasons) reasons.append(node('p', reason));
      preferences(reasons, d.advice.learning, save);
      note.append(reasons);
    }
    body.append(note);
    const learning = d.advice.learning;
    if (learning.locked)
      body.append(node('small', 'Learning unavailable. Check Learned in Downloads.'));
    else if (save) {
      const on = learning.enabled;
      body.append(
        button(on ? 'Turn off learning' : 'Enable learning', () =>
          save({ action: on ? 'stop-learning' : 'learn' })
        ),
        node(
          'small',
          `${on ? 'On' : 'Off'} for this workspace. Only category preferences you explicitly save apply. No AI needed.`
        )
      );
    }
  }
  for (const decision of d.decisions || []) {
    if (!target || decision.peer?.stamp === target.stamp) followup(body, d, decision, save, keep);
  }
  const u = d.understanding;
  if (u) {
    const coverage = [`${u.passages} passage${u.passages === 1 ? '' : 's'} read`];
    if (u.pages) coverage.push(`${u.pages} PDF pages total`);
    if (u.missing?.length) coverage.push(`No text on pages ${u.missing.join(', ')}`);
    if (u.unprocessed) coverage.push(`${u.unprocessed} pages not processed`);
    if (d.status === 'partial') coverage.push('Some text may be missing');
    body.append(node('small', coverage.join(' · ')));
  } else if (['readable', 'partial'].includes(d.status)) {
    body.append(node('p', 'This earlier review didn’t save supporting passages.'));
  }
  function finding(label, value, source, cited = true) {
    const line = node('article');
    const corrected = d.corrections?.[source];
    line.append(node('strong', label));
    if (corrected) line.append(node('p', `Your correction: ${corrected}`));
    line.append(node('p', corrected ? `Observed: ${value}` : value));
    if (cited && u) {
      const quote = u.sources?.[source];
      const toggle = button(quote ? 'Hide evidence' : 'View evidence', () =>
        load(d.ref, quote ? undefined : source)
      );
      toggle.setAttribute('aria-expanded', String(!!quote));
      line.append(toggle);
      if (quote) {
        const block = node('blockquote');
        block.tabIndex = -1;
        const page = quote.page ? `PDF page ${quote.page} · ` : '';
        block.append(
          node('strong', `${page}Passage ${quote.passage}${quote.ocr ? ' · OCR' : ''}`),
          node('p', quote.text)
        );
        line.append(block);
      }
    }
    if (save && source !== 'reference')
      correction(line, source, corrected, save, d.advice?.learning);
    body.append(line);
  }
  if (u?.reference) finding('Labeled reference', u.reference, 'reference');
  if (u?.summary) finding('Summary · opening text', u.summary, 'summary');
  if (d.category) {
    const text = d.category_source === 'text';
    finding(
      text
        ? 'Possible category · text'
        : d.category_source
          ? 'Possible category · filename clue'
          : 'Possible category · earlier review',
      d.category,
      'category',
      text
    );
  }
  if (d.edition) finding('Filename clue', d.edition, 'edition', false);
  for (const [i, date] of (d.dates || []).entries()) finding('Stated date', date, `date:${i}`);
  for (const match of d.matches || []) {
    const row = node('article');
    const other = node('p');
    other.append(node('bdi', match.path));
    row.append(node('strong', match.kind), other, node('p', match.reason));
    if (save) row.append(button('Reject match', () => save({ action: 'reject', peer: match.ref })));
    body.append(row);
  }
  if (!save) {
    body.append(node('p', 'Pause or finish the review to make changes.'));
    return;
  }
  const actions = node('article');
  const forget = button('Forget this file', () => {
    const confirm = button('Forget findings', () => save({ action: 'forget' }));
    actions.replaceChildren(
      node(
        'p',
        'Remove all saved Away findings, corrections, preferences based on this file and matches for this version, including earlier reviews? The file stays where it is.'
      ),
      confirm,
      button('Cancel', () => {
        actions.replaceChildren(forget);
        forget.focus();
      })
    );
    confirm.focus();
  });
  actions.append(forget);
  body.append(actions);
}

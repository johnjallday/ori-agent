// Map repaint must not replace the revision behind an open editor. Only
// opening a new conversation reads a new version. Drafts never use storage.
const bindings = new WeakMap();
export function bindDocumentsInterview(panel, trigger, draft, key, page, dismiss) {
  const report = draft.organizing_interview;
  trigger.hidden = !report;
  const previous = bindings.get(panel);
  if (report && previous?.key === key) return previous;
  previous?.close();
  bindings.delete(panel);
  if (!report) {
    panel.hidden = true;
    trigger.onclick = null;
    return null;
  }
  const el = name => panel.querySelector(`[data-interview-${name}]`);
  const answer = el('answer'),
    question = el('question'),
    note = el('note'),
    next = el('next');
  const endpoint = `/api/workspaces/${encodeURIComponent(draft.workspace_id)}/documents-preference`;
  let generation = 0,
    snapshot,
    prior,
    reviewing;
  const close = () => {
    generation++;
    panel.hidden = true;
    answer.value = '';
    el('current').textContent = '';
    snapshot = null;
    prior = '';
  };
  const quiet = () => {
    page.quietDocumentsInterview = key;
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* still quiet this visit */
    }
  };
  const busy = value => {
    for (const control of [next, answer, el('unsure'), el('edit'), el('manual'), el('forget')])
      control.disabled = value;
  };
  const review = text => {
    reviewing = true;
    question.textContent = 'What should I remember?';
    answer.value = text;
    el('unsure').hidden = el('edit').hidden = el('manual').hidden = el('forget').hidden = true;
    next.textContent = 'Save';
    note.textContent =
      'Edit this wording before saving it in workspace Memory. Closing keeps your previous preference.';
    busy(false);
    answer.focus();
  };
  const open = async () => {
    close();
    const turn = generation;
    panel.hidden = false;
    reviewing = false;
    busy(true);
    next.textContent = 'Review wording';
    el('manual').hidden =
      el('forget').hidden =
      el('unsure').hidden =
      el('edit').hidden =
      el('current').hidden =
        true;
    note.textContent = 'Checking the saved report and workspace Memory…';
    question.textContent = 'Your answer';
    try {
      const r = await fetch(endpoint, { cache: 'no-store' });
      if (!r.ok) throw Error();
      const p = await r.json();
      if (turn !== generation) return;
      snapshot = p;
      question.textContent = p.folder
        ? `The report showed a folder called “${p.folder}”. How do you use it?`
        : 'How do you usually find a document you need?';
      if (draft.everyday_documents)
        question.textContent =
          p.question ||
          'How do you find or file documents? When would you rather leave files loose?';
      el('unsure').hidden = !p.folder;
      el('manual').hidden = !p.processor;
      el('forget').hidden = el('edit').hidden = el('current').hidden = !p.text;
      el('current').textContent = p.text ? `You told me: ${p.text}` : '';
      next.textContent = p.processor ? 'Reply to Manager' : 'Review wording';
      note.textContent = p.processor
        ? `Reply sends the ${p.question ? 'question' : 'folder name'} and your answer to ${p.processor}. Nothing is saved yet.`
        : 'In your own words. No document contents are needed.';
      busy(false);
      answer.focus();
    } catch {
      if (turn === generation)
        note.textContent = 'Current preference unavailable. Close and reopen to check Memory.';
    }
  };
  el('edit').onclick = () => review(snapshot.text);
  el('manual').onclick = () => review([prior, answer.value.trim()].filter(Boolean).join(' '));
  el('forget').onclick = async () => {
    if (!snapshot?.text || !window.confirm('Remove this preference from workspace Memory?')) return;
    const turn = generation;
    busy(true);
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'forget', revision: snapshot.revision })
      });
      if (!r.ok) throw Error();
      if (turn !== generation) return;
      await open();
      if (snapshot)
        note.textContent = 'Preference removed from workspace Memory. No files changed.';
    } catch {
      if (turn === generation)
        note.textContent = 'Could not confirm removal. Reopen to check Memory.';
    }
  };
  el('unsure').onclick = () => {
    prior = 'I don’t have a system yet.';
    question.textContent = 'When you need a document again, how do you look for it?';
    el('unsure').hidden = true;
    answer.value = '';
    answer.focus();
  };
  next.onclick = async () => {
    if (!snapshot || next.disabled) return;
    const text = answer.value.trim();
    if (!text || new TextEncoder().encode(text).length > 320 || /[\r\n]/.test(text)) {
      note.textContent = 'Use one short line (up to 320 bytes).';
      answer.focus();
      return;
    }
    if (!reviewing && !snapshot.processor) {
      review(text);
      return;
    }
    const turn = generation;
    const saving = reviewing;
    busy(true);
    note.textContent = saving ? 'Saving in Memory…' : 'Reading your reply…';
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: saving ? 'save' : 'answer',
          revision: snapshot.revision,
          text,
          ...(!saving && prior ? { prior } : {})
        })
      });
      if (!r.ok) throw Error();
      if (turn !== generation) return;
      if (saving) {
        quiet();
        next.textContent = 'Saved';
        note.textContent =
          'Saved in workspace Memory. You can edit or remove it there. Nothing was moved.';
        el('later').hidden = true;
        page.commanderPresenter?.retick();
      } else {
        const reply = await r.json();
        if (turn !== generation) return;
        if (reply.draft) {
          review(reply.draft);
          return;
        }
        prior = text;
        question.textContent = reply.question;
        answer.value = '';
        el('unsure').hidden = true;
        note.textContent = `Reply sends your answers to ${snapshot.processor}. Nothing is saved yet.`;
        busy(false);
        answer.focus();
      }
    } catch {
      if (turn !== generation) return;
      if (!saving) {
        review([prior, text].filter(Boolean).join(' '));
        note.textContent =
          'The Manager could not draft wording. Review your own words instead; nothing is saved.';
      } else
        note.textContent =
          'Save could not be confirmed. Close and reopen to check Memory before editing again.';
    }
  };
  el('later').onclick = () => {
    quiet();
    dismiss();
  };
  const binding = {
    key,
    open: () => {
      el('later').hidden = false;
      return open();
    },
    close,
    inviting() {
      if (page.quietDocumentsInterview === key) return false;
      try {
        return localStorage.getItem(key) !== '1';
      } catch {
        return true;
      }
    }
  };
  trigger.onclick = binding.open;
  bindings.set(panel, binding);
  close();
  return binding;
}

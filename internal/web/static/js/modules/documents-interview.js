// The dialog survives map refreshes. Keep an open answer in the DOM only;
// remember just the decision not to show this ticket's invitation again.
export function bindDocumentsInterview(panel, trigger, draft, key, page, dismiss) {
  const report = draft.organizing_interview;
  trigger.hidden = !report;
  if (!report) {
    panel.hidden = true;
    trigger.onclick = null;
    return null;
  }
  const el = name => panel.querySelector(`[data-interview-${name}]`);
  const close = () => {
    panel.hidden = true;
    el('answer').value = '';
  };
  if (panel.dataset.ticket !== key) close();
  panel.dataset.ticket = key;
  const quiet = () => {
    page.quietDocumentsInterview = key;
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* still quiet this visit */
    }
  };
  const open = () => {
    el('question').textContent = report.folder
      ? `The report showed a folder called “${report.folder}”. How do you use it?`
      : 'How do you usually find a document you need?';
    el('unsure').hidden = !report.folder;
    panel.hidden = false;
    el('answer').focus();
  };
  trigger.onclick = open;
  el('unsure').onclick = () => {
    el('question').textContent = 'When you need a document again, how do you look for it?';
    el('unsure').hidden = true;
    el('answer').focus();
  };
  el('later').onclick = () => {
    quiet();
    dismiss();
  };
  return {
    open,
    close,
    quiet,
    inviting() {
      if (page.quietDocumentsInterview === key) return false;
      try {
        return localStorage.getItem(key) !== '1';
      } catch {
        return true;
      }
    }
  };
}

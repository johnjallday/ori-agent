import { addReader } from './downloads-list.js';

export const differences = 'What changed between these files?';

// A conversation lives only in this view. Back, a new conversation or a
// different selection drops the transcript and the signed continuation.
export function askDownloads({ base, request, node, button, view }, rows, hidden, prompt = '') {
  const { panel, status, footer, current } = view('Ask agent');
  const scope = `${rows.length} file${rows.length === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden by filters` : ''}`;
  status.textContent = `${scope} · Checking the workspace lead…`;
  const files = node('div', '', 'dm-chat-files');
  const labels = rows.map(row => {
    const line = node('div', '', 'dm-choice');
    const info = node('div');
    const label = node('p', '', 'dm-note');
    info.append(node('strong', row.label), label);
    const reader = node('div', '', 'dm-reader');
    addReader({ base, request, row, host: reader, node, button, current });
    line.append(info, reader);
    files.append(line);
    return label;
  });
  panel.append(files);
  if (rows.length > 8) {
    status.textContent = `${scope} · Choose up to 8 files for a conversation. Nothing was sent.`;
    return;
  }
  const items = rows.map(row => ({ path: row.meta.path, selection: row.meta.chatSelection }));
  const ask = data => request(base + '/download-chat', { items, ...data });
  const history = [];
  const thread = node('div', '', 'dm-thread');
  thread.setAttribute('role', 'log');
  thread.setAttribute('aria-label', 'Conversation');
  const form = node('form');
  const question = node('textarea');
  question.placeholder = 'Ask about these files…';
  question.value = prompt;
  question.maxLength = 1024;
  question.required = true;
  const field = node('label', 'Question');
  field.append(question);
  const shortcuts = node('div', '', 'dm-prompts');
  const shortcut = (title, text) =>
    button(title, () => {
      question.value = text;
      question.focus();
    });
  shortcuts.append(shortcut('Summarize', 'Summarize each file.'));
  if (rows.length > 1) shortcuts.append(shortcut('Explain differences', differences));
  const consent = node('input');
  consent.type = 'checkbox';
  consent.checked = false;
  const allow = node('label', '', 'dm-line dm-consent');
  allow.append(consent, node('span', 'Allow agent to read these files'));
  const disclosure = node('p', '', 'dm-note');
  const feedback = node('p');
  feedback.setAttribute('role', 'status');
  function describe() {
    disclosure.textContent =
      'Each send shares your question, this conversation, the listed names, sizes and modification times. ' +
      (consent.checked
        ? 'Also shares extracted text from these versions only: TXT, MD, CSV, DOCX or PDF up to 1 MiB each, first 1,536 bytes of text (up to 8 PDF pages). No tools or folder access. Start over to stop sharing text.'
        : 'No file contents. Allow reading for summaries and content differences.');
  }
  consent.onchange = describe;
  describe();
  const send = node('button', 'Send', 'dm-primary');
  send.type = 'submit';
  const restart = button('New conversation', () =>
    askDownloads({ base, request, node, button, view }, rows, hidden)
  );
  const actions = node('div', '', 'dm-tools');
  actions.append(restart, send);
  form.append(shortcuts, field, allow, disclosure, feedback, actions);
  footer.replaceChildren();
  const message = error =>
    error.status ? error.message : 'Chat unavailable. Return to the Inbox to review manually.';
  let review;
  function receipt(result) {
    result.files.forEach((file, i) => {
      labels[i].textContent =
        `${file.bytes.toLocaleString()} B · ${new Date(file.modified).toLocaleString()} · ${file.status}`;
    });
  }
  ask({})
    .then(result => {
      if (!current()) return;
      review = result;
      const until = new Date(result.expires * 1000).toLocaleTimeString();
      status.textContent = `${result.lead} · ${result.provider} · ${result.model}`;
      files.before(
        node(
          'p',
          `${scope} · Up to 6 questions, until ${until}. Leaving clears this chat.`,
          'dm-note'
        )
      );
      receipt(result);
      panel.append(thread, form);
    })
    .catch(error => {
      if (current()) status.textContent = `${scope} · ${message(error)}`;
    });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!review || send.disabled || !question.value.trim()) return;
    const read = consent.checked;
    form.inert = true;
    send.disabled = true;
    feedback.textContent = 'Waiting for the lead…';
    try {
      const result = await ask({
        conversation: review.conversation,
        token: review.token,
        ...(history.length ? { history } : {}),
        question: question.value.trim(),
        read
      });
      if (!current()) return;
      review = result;
      history.push(result.turn);
      receipt(result);
      const reply = node('section', '', 'dm-reply');
      reply.append(node('strong', result.turn.question), node('p', result.turn.answer));
      if (read)
        reply.append(
          node('p', result.files.map(file => `${file.name}: ${file.status}`).join(' · '), 'dm-note')
        );
      thread.append(reply);
      question.value = '';
      consent.disabled = read;
      feedback.textContent =
        history.length === 6 ? 'Start a new conversation for more questions.' : '';
      reply.scrollIntoView({ block: 'start' });
    } catch (error) {
      if (current()) feedback.textContent = message(error);
    } finally {
      form.inert = false;
      send.disabled = history.length >= 6;
      if (current()) (send.disabled ? restart : question).focus({ preventScroll: true });
    }
  };
}

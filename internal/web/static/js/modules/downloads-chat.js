import { addReader } from './downloads-list.js';
import { offerInboxModel } from './downloads-chat-setup.js';
import { inboxPortrait } from './downloads-lead.js';

export const differences = 'What changed between these files?';

// Never renew from a matching name alone, or touch the Inbox's selection for
// Move/Trash. A fresh listing supplies operation-specific chat selections.
export function matchAttachments(rows, listing) {
  if (listing.readOnly) return null;
  const byPath = new Map(listing.rows.filter(r => r.meta?.asks).map(r => [r.meta.path, r]));
  const fresh = rows.map(row => byPath.get(row.meta.path));
  if (fresh.some(row => !row?.meta.chatVersion || !row.meta.chatSelection)) return null;
  const changed = fresh.map((row, i) => row.meta.chatVersion !== rows[i].meta.chatVersion);
  return { fresh, changed };
}

// A conversation lives only in this view. The draft is independent of the
// attachment check, so the composer works even while access is unavailable.
export function askDownloads(
  { base, workspaceId, slug, request, node, button, view, refresh },
  rows,
  hidden,
  prompt = ''
) {
  const { panel, heading, status, footer, current } = view('Ask agent');
  const identity = node('div', '', 'dm-chat-lead');
  const slot = node('div', '', 'dm-chat-edit');
  const face = node('div', '', 'dm-chat-avatar');
  face.setAttribute('aria-hidden', 'true');
  identity.append(face, heading, status, slot);
  panel.append(identity);
  const scope = `${rows.length} file${rows.length === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden by filters` : ''}`;
  const summary = node('p', scope, 'dm-note');
  const files = node('div', '', 'dm-chat-files');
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
  else shortcuts.append(shortcut('Explain', 'Explain this document in plain language.'));
  shortcuts.append(shortcut('Key points', 'What are the key points?'));
  const hasPDF = rows.some(row => /\.pdf$/i.test(row.meta.path));
  const consent = node('input');
  consent.type = 'checkbox';
  const allow = node('label', '', 'dm-line dm-consent');
  allow.append(consent, node('span', 'Allow agent to read these files'));
  const disclosure = node('p', '', 'dm-note');
  const scanNotice = node(
    'p',
    hasPDF
      ? 'With reading on, this Mac uses local Korean and English OCR for up to 8 PDF pages per file without usable text. Only text is shared, never page images. Check OCR against the original.'
      : '',
    'dm-note'
  );
  scanNotice.hidden = !hasPDF;
  const cliNotice = node('p', '', 'dm-note');
  const feedback = node('p');
  feedback.setAttribute('role', 'status');
  function describe() {
    disclosure.textContent =
      'Each send shares your question, this conversation, file names, sizes and modification times. ' +
      (consent.checked
        ? 'Also shares document text from these versions only: TXT, MD, CSV, DOCX or PDF up to 16 MiB each, up to 256 PDF pages and 384 KiB of text total. No tools or folder access. Start over to stop sharing text.'
        : 'No file contents. Allow reading for summaries and content differences.');
  }
  consent.onchange = describe;
  const send = node('button', 'Send', 'dm-primary');
  send.type = 'submit';
  const restart = button('New conversation', () => {
    question.value = '';
    void check();
    question.focus();
  });
  const actions = node('div', '', 'dm-tools');
  actions.append(restart, send);
  form.append(shortcuts, field, allow, disclosure, scanNotice, cliNotice, feedback, actions);
  const recovery = node('div', '', 'dm-recovery');
  panel.append(recovery, summary, files, thread, form);
  footer.replaceChildren();
  const message = error =>
    error.status
      ? error.message
      : 'Chat unavailable. Check access or return to the Inbox to review manually.';
  let review, items;
  const ask = data =>
    request(
      base + '/download-chat',
      { items, ...data },
      'POST',
      data.read_documents
        ? message => {
            if (current()) feedback.textContent = message;
          }
        : undefined
    );

  function showFiles(attached, changed = [], receipt = []) {
    files.replaceChildren();
    for (const [i, row] of attached.entries()) {
      const line = node('div', '', 'dm-choice');
      const info = node('div');
      const detail = changed[i] ? 'Updated · review required' : receipt[i]?.status;
      const label = [
        row.meta.size.toLocaleString() + ' B',
        new Date(row.meta.modified).toLocaleString(),
        detail
      ]
        .filter(Boolean)
        .join(' · ');
      info.append(node('strong', row.label), node('p', label, 'dm-note'));
      const reader = node('div', '', 'dm-reader');
      addReader({ base, request, row, host: reader, node, button, current });
      line.append(info, reader);
      files.append(line);
    }
  }
  function editing(open, cancel) {
    slot.inert = open;
    restart.disabled = open;
    send.disabled = open || !review || history.length >= 6;
    panel.onkeydown = open
      ? event => {
          if (
            event.key !== 'Escape' ||
            event.isComposing ||
            event.defaultPrevented ||
            !cancel.isConnected
          )
            return;
          event.preventDefault();
          cancel.click();
        }
      : null;
  }
  function showLead(setup, model) {
    heading.textContent = `Ask ${setup.lead}`;
    const host = node('span');
    face.replaceChildren(host);
    inboxPortrait(host, setup);
    offerInboxModel(setup, {
      workspaceId,
      slug,
      request,
      node,
      button,
      slot,
      recovery,
      current,
      check,
      model,
      editing
    });
  }
  function unavailable(reason) {
    if (!current()) return;
    status.textContent = reason;
    recovery.replaceChildren(button('Check again', () => check()));
  }
  async function prepare(fresh) {
    rows = fresh;
    items = rows.map(row => ({ path: row.meta.path, selection: row.meta.chatSelection }));
    recovery.replaceChildren();
    status.textContent = 'Checking the workspace lead…';
    try {
      const result = await ask({});
      if (!current()) return;
      review = result;
      if (result.codex_cli) {
        cliNotice.hidden = false;
        cliNotice.textContent =
          'Each Send starts one tool-free run using your Codex sign-in. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout: 60 seconds. Replies up to 12 KiB.';
      }
      const until = new Date(result.expires * 1000).toLocaleTimeString();
      if (result.setup) showLead(result.setup, result.model);
      else heading.textContent = `Ask ${result.lead}`;
      status.textContent = `${result.provider} · ${result.model}${result.app_default ? ' · App default' : ''}`;
      summary.textContent = `${scope} · Up to 6 questions, until ${until}. Leaving clears this chat.`;
      showFiles(rows, [], result.files);
      send.disabled = consent.disabled = restart.hidden = false;
    } catch (error) {
      unavailable(message(error));
      if (current() && error.modelSetup?.lead) showLead(error.modelSetup);
    }
  }
  async function check(notice = '') {
    review = null;
    cliNotice.hidden = true;
    cliNotice.textContent = '';
    history.length = 0;
    editing(false);
    heading.textContent = 'Ask agent';
    slot.replaceChildren();
    face.replaceChildren();
    thread.replaceChildren();
    recovery.replaceChildren();
    summary.textContent = scope;
    consent.checked = false;
    consent.disabled = send.disabled = restart.hidden = true;
    feedback.textContent = notice;
    describe();
    showFiles(rows);
    if (rows.length > 8) {
      status.textContent = 'Choose up to 8 files for a conversation. Nothing was sent.';
      return;
    }
    status.textContent = 'Checking attachments…';
    try {
      const listing = await refresh();
      if (!current()) return;
      const match = matchAttachments(rows, listing);
      if (!match) {
        unavailable(
          'A selected file is no longer available in the Inbox. Check access or select again. Nothing was sent.'
        );
        return;
      }
      const { fresh, changed } = match;
      if (changed.some(Boolean)) {
        status.textContent =
          'A file or its metadata changed. Review the current version before sharing. Nothing was sent.';
        showFiles(fresh, changed);
        recovery.append(
          button(rows.length === 1 ? 'Review updated file' : 'Review updated files', () =>
            prepare(fresh)
          )
        );
        return;
      }
      await prepare(fresh);
    } catch (error) {
      unavailable(message(error));
    }
  }
  void check();
  question.focus({ preventScroll: true });
  function sending(active) {
    // Keep progress and failures in the accessibility tree during the read.
    for (const control of form.children) {
      if (control !== feedback) control.inert = active;
    }
    slot.inert = active;
  }
  form.onsubmit = async e => {
    e.preventDefault();
    if (!review || send.disabled || !question.value.trim()) return;
    const read = consent.checked;
    sending(true);
    send.disabled = true;
    feedback.textContent = read ? 'Checking the selected versions…' : 'Waiting for the lead…';
    try {
      const result = await ask({
        conversation: review.conversation,
        token: review.token,
        ...(history.length ? { history } : {}),
        question: question.value.trim(),
        read_documents: read,
        ...(read && hasPDF ? { local_pdf_ocr: true } : {}),
        ...(review.codex_cli ? { codex_cli: true } : {})
      });
      if (!current()) return;
      review = result;
      history.push(result.turn);
      showFiles(rows, [], result.files);
      const reply = node('section', '', 'dm-reply');
      reply.append(node('strong', result.turn.question), node('p', result.turn.answer));
      if (read)
        reply.append(
          ...result.files.map(file => node('p', `${file.name}: ${file.status}`, 'dm-note'))
        );
      thread.append(reply);
      question.value = '';
      consent.disabled = read;
      feedback.textContent =
        history.length === 6 ? 'Start a new conversation for more questions.' : '';
      reply.scrollIntoView({ block: 'start' });
    } catch (error) {
      if (!current()) return;
      if (error.status === 409) {
        // Preserve only the unsent question. Never silently retry a send or
        // carry prior answers/permission into the new conversation.
        sending(false);
        void check('Nothing was sent. Your draft is here. Review the files and permissions again.');
        panel.scrollIntoView({ block: 'start' });
      } else {
        if (error.files) showFiles(rows, [], error.files);
        feedback.textContent = message(error);
      }
    } finally {
      sending(false);
      send.disabled = !review || history.length >= 6;
      if (current()) (history.length >= 6 ? restart : question).focus({ preventScroll: true });
    }
  };
}

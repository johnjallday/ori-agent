// What a person asks of one download, from its card. Ori sorts the request by
// itself; the agent hears of it only after the person allows that one request.
import { sinceThen } from './downloads-card.js';
import { cancelOnEscape, offerInboxModel } from './downloads-chat-setup.js';
import { details, showPreview } from './downloads-list.js';

// "Please could you …": what comes before the verb that says what to do.
const opening =
  /^(?:(?:hey|hi|ok|okay|so|then|also|now|just|please|pls|kindly|ori|first|next|finally)\b[\s,:-]*|(?:can|could|would|will) (?:you|we|i)\s+|(?:i|we)(?:['’]d| would) like (?:you )?to\s+|(?:i|we) (?:want|need)(?: you)? to\s+|help me(?: to)?\s+|let['’]?s\s+|go ahead and\s+)+/;
const kinds = [
  [
    'draft',
    /^(?:write|draft|compose|prepare|create|make|start|send)\b.*\b(?:e-?mail|message|letter|reply|response)\b/
  ],
  [
    'ticket',
    /^(?:(?:create|make|add|open|file|log|raise|start|set up|write|draft|turn)\b.*\b(?:ticket|to-?do|reminder|task|follow-?up)\b|ticket\b|remind\b|follow up\b)/
  ],
  [
    'summary',
    /^(?:summari[sz]e|sum up|recap|condense|tl;?dr|(?:a )?(?:short |quick |brief )?summary)\b|^(?:give|write|make|draft|prepare|show|create)\b.*\b(?:summary|overview|recap)\b/
  ],
  [
    'organize',
    /^(?:organi[sz]e|move|sort|tidy|archive|store|place|trash|delete|put(?! together)|file (?:this|it|the|away|under|in)|save (?:this|it|the \w+) (?:to|in|into|under)|(?:send|throw) .*\b(?:trash|bin|folder|archive))\b/
  ],
  [
    'draft',
    /^(?:e-?mail(?! address)|mail|reply|respond|forward|compose|draft|send|write (?:back|to)|message(?! me)|notify|ask (?!me\b|yourself\b)|tell (?!me\b|us\b)|let (?!me\b|us\b).+ know)\b/
  ]
];
const first = ['draft', 'ticket', 'organize', 'summary'];

/**
 * Which of the card's actions a typed request means, by the verbs its parts
 * begin with. "What did the email say?" begins with none of them: anything
 * that fits no button is a question about the file.
 */
export function sortRequest(text) {
  const parts = text
    .toLowerCase()
    .split(/[.,;:!?]+(?=\s|$)|\n+|\s+(?:and|then|&)\s+/)
    .map(part => part.trim().replace(opening, ''));
  const found = new Set(parts.map(part => kinds.find(([, verb]) => verb.test(part))?.[0]));
  return first.find(kind => found.has(kind)) || 'question';
}

const titles = { summary: 'Summarize', question: 'Ask about this file' };
// What a button asks for when the person typed nothing that fits it.
const usual = { summary: 'Summarize this file.' };

/** The words that go with a pressed button: the typed ones, unless they plainly ask for another. */
export function requestFor(intent, text) {
  const said = text.trim();
  return said && ['question', intent].includes(sortRequest(said)) ? said : usual[intent];
}

/** Why the person is asked again: what is different from the review they saw. */
export function sinceReview(before, now, file = '') {
  const parts = [file];
  if (before.lead !== now.lead) parts.push(`${now.lead} now helps with Downloads.`);
  else if (modelOf(before) !== modelOf(now)) parts.push(`${now.lead} now uses ${modelOf(now)}.`);
  return (
    parts.filter(Boolean).join(' ') ||
    'That permission had expired. The file and agent are the same.'
  );
}
const modelOf = ({ provider, model, app_default: shared }) =>
  `${provider} · ${model}${shared ? ' · App default' : ''}`;

const scanned =
  'Where a PDF page has no usable text, this Mac uses local Korean and English OCR, for up to 8 pages. Only text is shared, never page images. Check OCR against the original.';
const codexRun =
  'It starts one tool-free run using your Codex sign-in. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout: 60 seconds. Replies up to 12 KiB.';

/** The box on the card. It keeps what is typed and never sends anything. */
export function requestBox({ node, lead, text, typed, go }) {
  const form = node('form', '', 'dm-ask');
  const title = node('h3');
  const label = node('label', 'What would you like me to do?');
  label.htmlFor = 'dm-request';
  title.append(label);
  const field = node('div', '', 'dm-ask-field');
  const box = node('textarea');
  box.id = 'dm-request';
  box.rows = 2;
  box.maxLength = 1000;
  box.placeholder = `Ask ${lead || 'your agent'} to help with this file…`;
  box.value = text;
  const send = node('button', '↑', 'dm-primary');
  send.type = 'submit';
  send.title = 'Continue with request';
  send.setAttribute('aria-label', send.title);
  const update = () => {
    send.disabled = !box.value.trim();
    typed(box.value);
  };
  box.oninput = update;
  box.onkeydown = event => {
    // Enter also ends a composed word, in Korean for one.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!send.disabled) form.requestSubmit();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (box.value.trim()) go(box.value.trim());
  };
  update();
  field.append(box, send);
  form.append(title, field);
  return form;
}

/**
 * One request about one file, from the step that asks to its answer. `find`
 * lists Downloads again and finds the file in it; `back` is its card, which
 * still holds the request.
 */
export function fileRequests({
  base,
  workspaceId,
  slug,
  node,
  button,
  view,
  atDesk,
  request,
  find,
  back,
  onStaff,
  ticket
}) {
  const path = base + '/download-request';
  const quote = text => node('blockquote', `“${text}”`, 'dm-quote');
  const itemOf = row => ({ path: row.meta.path, selection: row.meta.chatSelection });

  function open(title, leave) {
    const screen = view(title, leave, '← Back to file');
    atDesk(screen, 'Downloads');
    screen.footer.className = 'dm-split';
    screen.footer.replaceChildren();
    return screen;
  }
  // The file, with its local preview one press away.
  function fileLine(row, current) {
    const line = node('div', '', 'dm-file');
    const words = node('div');
    words.append(node('strong', row.label), node('span', details(row)));
    const host = node('div', '', 'dm-file-preview');
    host.hidden = true;
    const show = button('Preview', () => {
      if (!host.childElementCount)
        void showPreview({ base, request, row, panel: host, node, current, facts: false });
      host.hidden = !host.hidden;
      show.setAttribute('aria-expanded', String(!host.hidden));
    });
    show.setAttribute('aria-expanded', 'false');
    line.append(words, show, host);
    return line;
  }
  function hint(title, ...lines) {
    const box = node('div', '', 'dm-hint');
    box.append(node('strong', title), ...lines.filter(Boolean).map(line => node('p', line)));
    return box;
  }
  // Sends one permission's request. Leaving the view, by any way out, cancels
  // it. Nothing here tries again: the server has spent the permission.
  async function send(screen, body, waiting) {
    const { footer, current, guard } = screen;
    const stop = new AbortController();
    const progress = node('span', waiting, 'dm-progress');
    progress.setAttribute('role', 'status');
    progress.tabIndex = -1;
    // The words take the pressed button's place and its focus, so that a
    // second press or a second Enter cannot reach Cancel.
    footer.replaceChildren(
      button('Cancel', () => screen.leave()),
      progress
    );
    guard(leave => {
      stop.abort();
      leave();
    });
    progress.focus({ preventScroll: true });
    try {
      return await request(
        path,
        body,
        'POST',
        text => {
          if (current()) progress.textContent = text;
        },
        stop.signal
      );
    } finally {
      if (current()) guard(null);
    }
  }
  const problem = (error, lead) =>
    error.status
      ? error.message
      : `Ori stopped answering. ${lead} may have received this request. Ori won’t send it again by itself.`;

  /**
   * Names the file, the agent and the model, and says what would be shared.
   * Until the person answers, the request has not left this Mac. `before` is
   * the review they saw last, when something changed since.
   */
  async function step({ row, intent, said, before, note = '' }) {
    let sending = false;
    let lead = '';
    const screen = open(titles[intent], () =>
      back(
        sending
          ? `Cancelled. ${lead} may already have received this request. Ori won’t send it again by itself.`
          : ''
      )
    );
    const { panel, status, footer, current } = screen;
    const asked = row;
    const again = (extra = {}) => step({ row: asked, intent, said, ...extra });
    const cancel = button('Cancel', () => screen.leave());
    footer.append(cancel);
    status.textContent = 'Checking the file…';
    const found = await find(asked, current);
    if (!current()) return;
    // The card says what became of a file that is not here to ask about.
    if (!found?.row?.meta.chatSelection) return back();
    row = found.row;
    const since = sinceThen(found, asked.label);

    const slot = node('div', '', 'dm-chat-edit');
    const recovery = node('div', '', 'dm-recovery');
    const choices = [];
    const setup = (who, model) =>
      offerInboxModel(who, {
        workspaceId,
        slug,
        request,
        node,
        button,
        slot,
        recovery,
        current,
        check: (said = '') => again({ note: said }),
        model,
        editing(active, stop) {
          for (const choice of choices) choice.disabled = active;
          cancelOnEscape(panel, active && stop);
        },
        chat: false
      });
    let review;
    try {
      review = await request(path, { item: itemOf(row), task: 'answer', request: said });
      if (!current()) return;
    } catch (error) {
      if (!current()) return;
      const who = error.modelSetup;
      status.textContent = [note, since].filter(Boolean).join(' ');
      panel.append(
        fileLine(row, current),
        node('h3', who?.lead ? `${who.lead} needs a model first` : 'Nothing was sent'),
        node('p', error.status ? error.message : 'Ori did not answer. Check that it is running.'),
        quote(said),
        slot,
        recovery
      );
      recovery.append(button('Check again', () => again()));
      if (who?.lead) setup(who);
      return;
    }
    lead = review.lead;
    status.textContent = before
      ? `Nothing was sent. ${sinceReview(before, review, since)} Check it before you allow it.`
      : [note, since].filter(Boolean).join(' ');
    const model = node('div', '', 'dm-model');
    model.append(node('p', `${lead} uses ${modelOf(review)}`), slot);
    const can = Boolean(review.allow);
    const title = node('h3', can ? `Let ${lead} read this file?` : `${lead} can’t read this file`);
    const terms = node('div', '', 'dm-terms');
    panel.append(fileLine(row, current), title, quote(said), terms);
    if (can) {
      terms.append(
        hint(
          'Only this file, for this request',
          `Allow once sends your request, the file’s text and its name, size and date to ${review.provider} · ${review.model}. Ori reads up to 256 PDF pages and shares up to 384 KiB of text.`,
          `${lead} can’t change, move or share the file. The next request asks again.`
        ),
        model,
        recovery
      );
      if (/\.pdf$/i.test(row.meta.path)) terms.append(node('p', scanned, 'dm-note'));
      if (review.codex_cli) terms.append(node('p', codexRun, 'dm-note'));
      if (review.setup) setup(review.setup, review.model);
      choices.push(button('Allow once', () => use(review.allow), 'dm-primary'));
    } else {
      terms.append(
        hint(
          'Nothing was sent',
          `${review.unreadable} You can still organize it or create a ticket.`
        )
      );
    }
    footer.append(...choices);
    // Another agent, or none, while the person was deciding.
    onStaff(next => {
      if (sending) return;
      if (next === null) back('No agent helps with Downloads now. Nothing was sent.');
      else if (next && next.lead !== lead) again({ before: review });
    });

    async function use(token) {
      if (sending) return;
      sending = true;
      slot.inert = recovery.inert = true;
      const body = { item: itemOf(row), task: 'answer', request: said, id: review.id, token };
      try {
        const result = await send(screen, { ...body, read: true }, 'Checking the file…');
        if (current()) answered({ row, intent, said, result });
      } catch (error) {
        if (!current()) return;
        sending = false;
        if (error.status === 409 || error.status === 403) return again({ before: review });
        // The permission is spent, so trying again asks again.
        const unread = error.status === 422;
        title.textContent = unread ? `${lead} couldn’t read this file` : 'No answer';
        const said = node('p', problem(error, lead), 'dm-problem');
        said.setAttribute('role', 'alert');
        terms.replaceChildren(said);
        footer.replaceChildren(
          button('Back to file', () => screen.leave()),
          ...(unread ? [] : [button('Ask again', () => again(), 'dm-primary')])
        );
        footer.lastChild.focus();
      }
    }
  }

  function answered({ row, intent, said, result }) {
    const summary = intent === 'summary';
    const screen = open(summary ? 'Summary' : 'Answer', () => back());
    const { panel, status, footer, current } = screen;
    status.textContent = result.partial
      ? `${result.lead} could read only part of this file.`
      : `${result.lead} read this file once, for this request.`;
    const receipt = node('p', `${result.file.status}. Check the original in Preview.`, 'dm-note');
    receipt.classList.toggle('dm-partial', Boolean(result.partial));
    panel.append(
      fileLine(row, current),
      ...(summary ? [] : [quote(said)]),
      node('div', result.answer, 'dm-answer'),
      receipt
    );
    footer.append(button('Other actions', () => screen.leave()));
    if (ticket) footer.append(button('Create ticket', () => ticket(result.answer)));
  }

  return {
    ask: (row, intent, text) => void step({ row, intent, said: text })
  };
}

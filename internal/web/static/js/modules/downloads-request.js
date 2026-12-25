// What a person asks of one download, from its card. Ori sorts the request by
// itself; the agent hears of it only after the person allows that one request.
import { sinceThen } from './downloads-card.js';
import { cancelOnEscape, offerInboxModel } from './downloads-chat-setup.js';
import { addressIn, editDraft } from './downloads-draft.js';
import { usual } from './downloads-intent.js';
import { details, showPreview, sizeText } from './downloads-list.js';
import { emailSending, fixLink } from './downloads-send.js';

const titles = {
  draft: 'Draft an email',
  summary: 'Summarize',
  question: 'Ask about this file'
};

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
 * still holds the request, and `finished` tells it what that request became.
 */
export function fileRequests({
  manager,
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
  origin = 'file',
  finished,
  onStaff,
  ticket,
  organize
}) {
  const path = base + '/download-request';
  const quote = text => node('blockquote', `“${text}”`, 'dm-quote');
  const itemOf = row => ({ path: row.meta.path, selection: row.meta.chatSelection });

  function open(title, leave, from = origin) {
    const screen = view(title, leave, `← Back to ${from}`);
    atDesk(screen, 'Downloads');
    screen.footer.className = 'dm-split';
    screen.footer.replaceChildren();
    return screen;
  }
  // What to do next stays together, apart from the way back.
  function offer({ footer }, back, choices) {
    const group = node('div', '', 'dm-offers');
    group.append(...choices.filter(Boolean));
    footer.replaceChildren(back, group);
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

  // What a draft uses in place of the file, and that it is a part of it only.
  const given = source =>
    source ? { summary: source.text, ...(source.partial ? { partial: true } : {}) } : {};
  const lookAgain = error =>
    (error.status === 409 && error.code !== 'permission_used') || error.status === 403;

  const cancelled = lead =>
    `Cancelled. ${lead} may already have received this request. Ori won’t send it again by itself.`;

  /**
   * Names the file, the agent and the model, and says what would be shared.
   * Until the person answers, the request has not left this Mac. `before` is
   * the review they saw last, when something changed since; `unread` says why
   * a read they allowed gave nothing. `source` is the summary or the answer a
   * draft uses in place of the file: its word, its text and the way home to it.
   * `address` is a saved suggestion's: it fills the draft's To and goes
   * nowhere else, never to the agent.
   */
  async function step({ row, intent, said, before, note = '', unread, source, address }) {
    let sending = false;
    let lead = '';
    const home = source?.home || back;
    const screen = open(titles[intent], () => home(sending ? cancelled(lead) : ''), source?.word);
    const { panel, status, footer, current } = screen;
    const last = row;
    const again = (extra = {}) => step({ row, intent, said, source, address, ...extra });
    const cancel = button('Cancel', () => screen.leave());
    footer.append(cancel);
    status.textContent = 'Checking the file…';
    const found = await find(last, current);
    if (!current()) return;
    if (
      origin === 'chat' &&
      (!found?.row ||
        found.unlisted ||
        found.row.meta.path !== last.meta.path ||
        found.row.meta.chatVersion !== last.meta.chatVersion ||
        !found.row.meta.asks)
    )
      return home('That PDF changed or is unavailable. Choose again.');
    const since = found ? sinceThen(found, last.label) : '';
    // The server asks nothing about a folder that can no longer be changed.
    if (found?.readOnly) return home('Nothing was sent. Downloads is read-only now.');
    // The card says what became of a file that is not here to ask about, and
    // a summary is kept on screen when it no longer describes the file.
    if (!found?.row?.meta.chatSelection)
      return home(source ? `Nothing was sent. ${since || 'Downloads is unavailable.'}` : '');
    if (source && (found.changed || found.replaced))
      return home(`Nothing was sent. ${since}`, found.row);
    if (found.changed || found.replaced) unread = ''; // that was another version
    row = found.row;

    const slot = node('div', '', 'dm-chat-edit');
    const recovery = node('div', '', 'dm-recovery');
    const choices = [];
    const setup = (who, model) =>
      offerInboxModel(who, {
        manager,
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
    const drafting = intent === 'draft';
    const asks = () => ({
      ...(manager ? { manager } : {}),
      item: itemOf(row),
      task: drafting ? 'draft' : 'answer',
      request: said,
      ...given(source)
    });
    let review;
    try {
      review = await request(path, asks());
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
    const can = Boolean(review.allow) && !unread;
    const title = node(
      'h3',
      source
        ? `Let ${lead} draft from this ${source.word}?`
        : can
          ? `Let ${lead} read this file?`
          : `${lead} ${unread ? 'couldn’t' : 'can’t'} read this file`
    );
    const terms = node('div', '', 'dm-terms');
    panel.append(fileLine(row, current), title, quote(said), terms);
    const to = `${review.provider} · ${review.model}`;
    const facts = 'the file’s name, size and date';
    if (source)
      terms.append(
        node('div', source.text, 'dm-answer dm-shared'),
        hint(
          `Only this ${source.word}, for this request`,
          source.partial && `The ${source.word} covers only part of this file.`,
          `Draft from ${source.word} sends your request, the ${source.word} above and ${facts} to ${to}. The file isn’t read again.`
        )
      );
    else if (can)
      terms.append(
        hint(
          'Only this file, for this request',
          `Allow once sends your request, the file’s text and its name, size and date to ${to}. Ori reads up to 256 PDF pages and shares up to 384 KiB of text.`,
          review.without &&
            `Draft without reading sends your request and ${facts}, not its contents.`,
          `${lead} can’t change, move or share the file. The next request asks again.`
        )
      );
    else if (review.without)
      terms.append(
        hint(
          'Draft without reading it?',
          unread || review.unreadable,
          `Draft without reading sends your request and ${facts} to ${to}, not its contents.`
        )
      );
    else
      terms.append(
        hint(
          'Nothing was sent',
          `${review.unreadable} You can still organize it or create a ticket.`
        )
      );
    if (can || review.without) {
      terms.append(model, recovery);
      if (can && /\.pdf$/i.test(row.meta.path)) terms.append(node('p', scanned, 'dm-note'));
      if (review.codex_cli) terms.append(node('p', codexRun, 'dm-note'));
      if (review.setup) setup(review.setup, review.model);
    }
    if (review.without)
      choices.push(
        button(
          source ? `Draft from ${source.word}` : 'Draft without reading',
          () => use(review.without, false),
          can ? '' : 'dm-primary'
        )
      );
    if (can) choices.push(button('Allow once', () => use(review.allow, true), 'dm-primary'));
    offer(screen, cancel, choices);
    // Another agent, or none, while the person was deciding.
    onStaff(next => {
      if (sending) return;
      if (next === null) home('No agent helps with Downloads now. Nothing was sent.');
      else if (next && next.lead !== lead) again({ before: review });
    });

    async function use(token, read) {
      if (sending) return;
      sending = true;
      slot.inert = recovery.inert = true;
      try {
        const body = { ...asks(), id: review.id, token, read };
        const result = await send(screen, body, 'Checking the file…');
        if (!current()) return;
        if (!source) finished(row, intent, said);
        if (drafting) drafted({ row, said, result, source, read, address });
        else answered({ row, intent, said, result });
      } catch (error) {
        if (!current()) return;
        sending = false;
        if (lookAgain(error)) return again({ before: review });
        // Reading gave nothing. Not reading is the person's to choose.
        if (error.status === 422 && drafting) return again({ unread: error.message });
        // The permission is spent, so trying again asks again. The request may
        // have been sent: no later change of agent says that it was not.
        onStaff(null);
        const nothing = error.status === 422;
        title.textContent = nothing
          ? `${lead} couldn’t read this file`
          : drafting
            ? 'No draft'
            : 'No answer';
        const why = node('p', problem(error, lead), 'dm-problem');
        why.setAttribute('role', 'alert');
        terms.replaceChildren(why);
        const receipt = read && !nothing && error.files?.[0]?.status;
        if (receipt) terms.append(node('p', `This file: ${receipt}.`, 'dm-note'));
        footer.replaceChildren(
          button(`Back to ${source?.word || origin}`, () => screen.leave()),
          ...(nothing ? [] : [button('Ask again', () => again(), 'dm-primary')])
        );
        footer.lastChild.focus();
      }
    }
  }

  const readPart = ({ lead }) => `${lead} could read only part of this file.`;

  /**
   * The answer, with what was read for it. It can go into one email draft as
   * it stands here: the same agent and model get it once more, the file is not
   * read again. `spent` says that a draft was already asked for, so the next
   * one asks first; `newer` is the file after it changed under the summary.
   */
  function answered(shown) {
    const { row, intent, said, result, spent, newer, note = '' } = shown;
    let sending = false;
    const again = (extra = {}) => answered({ ...shown, ...extra });
    const summary = intent === 'summary';
    const screen = open(summary ? 'Summary' : 'Answer', () =>
      sending ? again({ spent: true, note: cancelled(result.lead) }) : back()
    );
    const { panel, status, current } = screen;
    status.textContent =
      note ||
      (result.partial ? readPart(result) : `${result.lead} read this file once, for this request.`);
    const receipt = node('p', `${result.file.status}. Check the original in Preview.`, 'dm-note');
    receipt.classList.toggle('dm-partial', Boolean(result.partial));
    panel.append(
      fileLine(newer || row, current),
      ...(said === usual.summary ? [] : [quote(said)]),
      node('div', result.answer, 'dm-answer'),
      receipt
    );
    const other = button('Other actions', () => screen.leave());
    const word = summary ? 'summary' : 'answer';
    // The ticket's own review, with these words in Details to edit. It needs
    // no model, only the file these words are about.
    const toTicket =
      !newer &&
      row.meta.ticket &&
      button('Create ticket', async () => {
        screen.footer.inert = true; // no draft is asked for meanwhile
        const found = await find(row, current);
        if (!current()) return;
        const since = found ? sinceThen(found, row.label) : 'Downloads is unavailable.';
        if (!found?.row) return again({ note: since });
        if (found.changed || found.replaced) return again({ note: since, newer: found.row });
        ticket(found.row, {
          details: [result.answer, result.partial && readPart(result)].filter(Boolean).join('\n\n'),
          back: () => again(),
          from: `← Back to ${word}`
        });
      });
    if (newer) {
      // What is on screen describes a file that is no longer there.
      const label = summary ? 'Summarize again' : 'Ask again';
      const renew = button(label, () => step({ row: newer, intent, said }), 'dm-primary');
      return offer(screen, other, [renew]);
    }
    panel.append(
      node(
        'p',
        `Draft an email sends this ${word} and the file’s name, size and date to ${result.lead}, with ${modelOf(result)}. The file isn’t read again.${result.codex_cli ? ' ' + codexRun : ''}`,
        'dm-note'
      )
    );
    // Asked first, when the agent or the model is not the one named here, or
    // after the five minutes a permission lasts.
    const home = (said = '', now) => again({ spent: true, note: said, newer: now });
    const source = { word, text: result.answer, partial: result.partial, home };
    const first = before =>
      step({ row, intent: 'draft', said: result.draft_from.request, before, source });
    const draft = button(
      'Draft an email',
      async () => {
        if (sending) return;
        if (spent) return first();
        sending = true;
        const { id, token, request: words } = result.draft_from;
        try {
          const body = {
            ...(manager ? { manager } : {}),
            item: itemOf(row),
            task: 'draft',
            request: words,
            ...given(source)
          };
          const made = await send(screen, { ...body, id, token }, 'Checking the file…');
          if (current()) drafted({ row, said: words, result: made, source });
        } catch (error) {
          if (!current()) return;
          sending = false;
          if (lookAgain(error)) return first(result);
          home(problem(error, result.lead));
        }
      },
      'dm-primary'
    );
    offer(screen, other, [toTicket, draft]);
  }

  /**
   * The draft, to edit, copy, or review and send. Its words live here only:
   * the review and its way back keep them, and nothing stores them.
   */
  function drafted({ row, said, result, source, read, address }) {
    const draft = {
      to: address || (source ? '' : addressIn(said)),
      subject: result.draft.subject,
      message: result.draft.message
    };
    const write = ({ note = '', field = '', current: now } = {}) => {
      if (now) row = now;
      const screen = open('Draft email', () => (source?.home || back)(), source?.word);
      const { panel, status, current } = screen;
      status.textContent = 'Edit it here, then review it to send it, or copy it.';
      panel.append(
        fileLine(row, current),
        source
          ? hint(
              `Drafted from the ${source.word}`,
              source.partial && `The ${source.word} covers only part of this file.`,
              'The file was not read again.'
            )
          : read
            ? hint(
                'Drafted from the file',
                result.partial && readPart(result),
                `${result.file.status}. Check the original in Preview.`
              )
            : hint(
                'The file was not read',
                `${result.lead} knew only its name, size and date. Check anything this draft says about it.`
              )
      );
      if (!source && said !== usual.draft) panel.append(quote(said));
      if (address)
        panel.append(
          node('p', 'To comes from your saved suggestion. Change it if you like.', 'dm-note')
        );
      editDraft(screen, {
        node,
        button,
        draft,
        sending: {
          from: email.from(),
          file: { size: sizeText(row.meta.size), bytes: row.meta.size },
          note,
          field,
          review: () => void email.review(row, draft, write),
          // Why in one sentence, and the place that fixes it in another tab.
          // Back here, the same draft looks again.
          cannot(where, why) {
            status.textContent = 'Edit it here, then copy it.';
            const box = hint('Ori can’t send this email', why?.message);
            const ways = node('div', '', 'dm-fix');
            ways.append(
              ...[fixLink(node, why), button('Check again', () => write())].filter(Boolean)
            );
            box.append(ways);
            where.append(box);
            const back = () => {
              if (!current()) return window.removeEventListener('focus', back);
              void email.from().then(answer => {
                if (!current() || !answer?.from) return;
                window.removeEventListener('focus', back);
                write();
              });
            };
            window.addEventListener('focus', back);
          }
        }
      });
    };
    write();
  }

  const email = emailSending({
    base,
    node,
    button,
    view,
    atDesk,
    request,
    find,
    fileLine,
    done: back,
    organize
  });

  return {
    ask: (row, intent, text, { to } = {}) => void step({ row, intent, said: text, address: to })
  };
}

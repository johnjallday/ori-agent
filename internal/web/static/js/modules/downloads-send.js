// The review of an email about one download, and its one Send through
// Personal HQ's account. The review shows the email as it will go out; Send
// sends exactly that, once, and says what happened: sent, not sent, or not
// known. Nothing is kept but the id and time of a send under way, so a page
// that was reloaded or closed meanwhile can still learn how it ended.
import { sinceThen } from './downloads-card.js';
import { draftText, holdDraft, sender } from './downloads-draft.js';
import { offerAgain } from './downloads-suggestions.js';

const key = 'ori.downloads.emails';

/** Sends this browser started and has not shown the end of. */
export const unfinished = {
  read(store) {
    try {
      const list = JSON.parse(store?.getItem(key) || '[]');
      return Array.isArray(list) ? list.filter(one => typeof one?.id === 'string') : [];
    } catch {
      return [];
    }
  },
  add(store, entry) {
    try {
      store?.setItem(key, JSON.stringify([...this.read(store), entry]));
    } catch {
      // Private browsing: the send still goes, and this page still shows how.
    }
  },
  drop(store, id) {
    try {
      const rest = this.read(store).filter(one => one.id !== id);
      if (rest.length) store?.setItem(key, JSON.stringify(rest));
      else store?.removeItem(key);
    } catch {
      // As above.
    }
  }
};

const clock = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * What became of sends that ended while no page of this Downloads watched
 * them, one sentence each. Call `seen` once they are on screen: each ended
 * send is then forgotten, and one still going is said again next time.
 */
export async function sendsSinceThen({ base, request, store }) {
  const lines = [];
  const ended = [];
  for (const one of unfinished.read(store).filter(entry => entry.base === base)) {
    let now;
    try {
      now = await request(`${base}/download-email/outcome`, { id: one.id, since: one.at });
    } catch {
      continue; // Ori or Downloads is unavailable: say it next time
    }
    if (now.state === 'sending') {
      lines.push(`Your email of ${clock(one.at)} is still being sent.`);
      continue;
    }
    ended.push(one.id);
    lines.push(`Your email of ${clock(one.at)}: ${now.message}`);
  }
  return { lines, seen: () => ended.forEach(id => unfinished.drop(store, id)) };
}

/**
 * The existing place that fixes what stops sending, in a new tab: the draft
 * lives only in this one. Only Ori's own pages are linked.
 */
export function fixLink(node, why) {
  const { fix, href } = why || {};
  if (!fix || typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//'))
    return null;
  const link = node('a', `${fix} ↗`);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

/** Gmail's Sent folder for the account that sent, in a new tab. */
export const sentFolder = from =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(from)}#sent`;

/**
 * `edit` draws the draft again, with what stopped a review and the file's
 * row from now on. `done` goes back to the file; `organize` opens its move
 * review.
 */
export function emailSending({
  base,
  node,
  button,
  view,
  atDesk,
  request,
  find,
  fileLine,
  done,
  organize,
  store = globalThis.localStorage,
  win = globalThis.window,
  pause = ms => new Promise(go => setTimeout(go, ms)),
  now = () => Date.now()
}) {
  const path = name => `${base}/download-email/${name}`;
  const item = row => ({ path: row.meta.path, selection: row.meta.chatSelection });
  const facts = lines => {
    const list = node('dl', '', 'dm-facts');
    for (const [term, value] of lines) {
      const line = node('div');
      line.append(node('dt', term), node('dd', value));
      list.append(line);
    }
    return list;
  };
  function hint(title, ...lines) {
    const box = node('div', '', 'dm-hint');
    box.append(node('strong', title), ...lines.filter(Boolean).map(line => node('p', line)));
    return box;
  }

  /** Who would send, or why nobody can. It asks neither Google nor a model. */
  const from = () =>
    request(path('sender'), {}).catch(error => ({
      unavailable: {
        reason: 'unknown',
        // Ori's own words when it answered; that it did not, when it did not.
        message: error.status ? error.message : 'Ori didn’t answer, so it can’t send now.'
      }
    }));

  // What stopped a review or a Send, as the draft says it. Nothing was sent.
  async function refusal(error, row, current) {
    if (!error.status)
      return { note: 'Ori didn’t answer. Nothing was sent. Check that it is running.' };
    if (error.code === 'email_field') return { note: error.message, field: error.details?.field };
    // The draft asks who would send again and says why nobody can, once.
    if (error.code === 'email_unavailable') return {};
    if (error.code !== 'email_changed' || error.details?.what !== 'file')
      return { note: error.message };
    const found = await find(row, current);
    const since = found ? sinceThen(found, row.label) : 'Downloads is unavailable.';
    // The listing says how the file changed; the server's sentence is for
    // when it cannot.
    return { note: since ? `Nothing was sent. ${since}` : error.message, current: found?.row };
  }

  /** The email as it will go out, and Send. */
  async function review(row, draft, edit) {
    let sending = false;
    const again = () => edit({ current: row });
    const screen = view('Review email', again, '← Edit draft');
    atDesk(screen, 'Downloads');
    const { panel, status, footer, current } = screen;
    footer.className = 'dm-split';
    const back = button('Edit draft', () => screen.leave());
    let actions = [back];
    footer.replaceChildren(...actions);
    const hold = () =>
      holdDraft(screen, {
        node,
        button,
        draft,
        text: () => draftText(draft),
        restore: () => footer.replaceChildren(...actions),
        through: go => go === again,
        win
      });
    hold();
    status.textContent = 'Checking the file…';
    const found = await find(row, current);
    if (!current()) return;
    if (!found?.row || found.unlisted || found.decided)
      return edit({
        note: `Nothing was sent. ${found ? sinceThen(found, row.label) : 'Downloads is unavailable.'}`
      });
    if (found.changed || found.replaced)
      return edit({
        note: `${sinceThen(found, row.label)} Check the draft, then review it again.`,
        current: found.row
      });
    const renamed = sinceThen(found, row.label);
    row = found.row;
    const attach = draft.attach === true;
    let shown;
    try {
      shown = await request(path('review'), {
        item: item(row),
        to: draft.to,
        subject: draft.subject,
        message: draft.message,
        ...(attach ? { attach } : {})
      });
    } catch (error) {
      if (current()) edit(await refusal(error, row, current));
      return;
    }
    if (!current()) return;
    status.textContent = renamed;
    const envelope = node('section', '', 'dm-envelope');
    envelope.setAttribute('aria-label', 'Email for review');
    const letter = node('div', shown.message, 'dm-letter');
    // The original by name, with its local preview one press away.
    let attached = node('p', 'No attachment', 'dm-attached');
    if (shown.attachment) {
      attached = node('div', '', 'dm-attached');
      attached.append(node('span', 'Attached', 'dm-clip'), fileLine(row, current));
    }
    envelope.append(
      facts([
        ['From', sender(shown.from)],
        ['To', shown.to],
        ['Subject', shown.subject]
      ]),
      letter,
      attached
    );
    panel.append(
      envelope,
      hint(
        'One email, sent once',
        `Send sends exactly this from ${shown.from.address}. Ori keeps no copy and never sends it again by itself.`
      )
    );
    const send = button('Send', () => void go(), 'dm-primary');
    actions = [back, send];
    footer.replaceChildren(...actions);

    async function go() {
      if (sending) return;
      sending = true;
      // Nothing leaves this screen while the email goes out.
      screen.guard(() => {});
      const progress = node('span', 'Sending…', 'dm-progress');
      progress.setAttribute('role', 'status');
      progress.tabIndex = -1;
      footer.replaceChildren(progress);
      progress.focus({ preventScroll: true });
      const id = shown.review.id;
      const pressed = now();
      unfinished.add(store, { id, at: pressed, base });
      const body = {
        item: item(row),
        to: shown.to,
        subject: shown.subject,
        message: shown.message,
        ...(attach ? { attach } : {}),
        review: shown.review
      };
      let answer;
      // Only Send's own answer may offer to remember the step: a send this
      // page learns of later is told nothing about suggestions.
      let direct = false;
      try {
        // Never cancelled: leaving the page must not decide how a send ends.
        answer = await request(path('send'), body);
        direct = true;
      } catch (error) {
        if (error.code === 'email_used') answer = error.details;
        else if (error.status) {
          // Refused before anything left: the person reviews again.
          unfinished.drop(store, id);
          if (current()) edit(await refusal(error, row, current));
          return;
        }
      }
      if (!answer || answer.state === 'sending') {
        direct = false;
        progress.textContent = 'Still sending. Ori will say how it ended.';
        // As long as Ori may still be sending it, and a little more: no
        // other try is offered while the first can still go out.
        const until = pressed + ((shown.send_within || 600) + 15) * 1000;
        answer = await settle(id, pressed, until, current);
      }
      if (!current()) return;
      if (answer) unfinished.drop(store, id);
      if (answer?.state === 'sent') return receipt(row, shown, direct && answer.suggestion);
      ended(row, draft, edit, shown, answer);
    }
  }

  // Waits for a send this page lost sight of, until Ori can no longer be
  // sending it.
  async function settle(id, pressed, until, current) {
    let last = null;
    while (current() && now() < until) {
      await pause(1500);
      try {
        last = await request(path('outcome'), { id, since: pressed });
        // No record yet may be a Send still on its way to Ori.
        if (last.state !== 'sending' && last.reason !== 'unrecorded') return last;
      } catch {
        // Ori is busy or gone: ask again
      }
    }
    return last?.state === 'sending' ? null : last;
  }

  function receipt(row, shown, suggestion) {
    const screen = view('Email receipt', () => done(), '← Back to file');
    atDesk(screen, 'Downloads');
    const { panel, status, footer } = screen;
    status.textContent = `Sent from ${shown.from.address}.`;
    const sent = node('div', '', 'dm-sent');
    const words = node('div');
    words.append(node('h3', 'Sent'), node('p', `${row.label} is still in Downloads.`));
    sent.append(node('span', '✓', 'dm-sent-mark'), words);
    panel.append(
      sent,
      facts([
        ['To', shown.to],
        ['Subject', shown.subject],
        ['Attachment', shown.attachment?.name || 'None']
      ])
    );
    const again = offerAgain({ node, button, base, request, suggestion });
    if (again) panel.append(again);
    footer.className = 'dm-split';
    const tidy =
      organize &&
      button('Organize file', async () => {
        const found = await find(row, screen.current);
        if (!screen.current()) return;
        if (found?.row && !sinceThen(found, row.label)) organize(found.row);
        else status.textContent = found ? sinceThen(found, row.label) : 'Downloads is unavailable.';
      });
    footer.replaceChildren(...[tidy, button('Done', () => done(), 'dm-primary')].filter(Boolean));
  }

  /** Not sent, or not known. Either way another try starts with a new review. */
  function ended(row, draft, edit, shown, answer) {
    const unknown = !answer || answer.state === 'unknown';
    const again = () => edit({ current: row });
    const screen = view(
      unknown ? 'Email may have been sent' : 'Email not sent',
      again,
      '← Edit draft'
    );
    atDesk(screen, 'Downloads');
    const { panel, footer } = screen;
    // The title and this one sentence say it: nothing above repeats them.
    const why = node(
      'p',
      answer?.message ||
        'Ori lost sight of this email while it was being sent. It will say how it ended when you next open Downloads. Look in Gmail’s Sent folder before you send it again.',
      'dm-problem dm-alert'
    );
    why.setAttribute('role', 'alert');
    panel.append(
      why,
      facts([
        ['To', shown.to],
        ['Subject', shown.subject]
      ])
    );
    if (unknown) {
      const sent = node('a', 'Open Gmail’s Sent folder ↗');
      sent.href = sentFolder(shown.from.address);
      sent.target = '_blank';
      sent.rel = 'noopener noreferrer';
      panel.append(sent);
    }
    // A refusal for the account's sake: where it is fixed.
    const fix = !unknown && fixLink(node, answer);
    if (fix) panel.append(fix);
    footer.className = 'dm-split';
    const actions = [
      button('Edit draft', () => screen.leave()),
      button('Review again', () => void review(row, draft, edit), unknown ? '' : 'dm-primary')
    ];
    footer.replaceChildren(...actions);
    holdDraft(screen, {
      node,
      button,
      draft,
      text: () => draftText(draft),
      restore: () => footer.replaceChildren(...actions),
      through: go => go === again,
      win
    });
    actions.at(-1).focus();
  }

  return { from, review };
}

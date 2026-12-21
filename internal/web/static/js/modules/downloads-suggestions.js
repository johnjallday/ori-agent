// Suggestions the person chose to keep. The receipt of a sent email asks
// whether to offer its step again; a similar download's card offers it; When
// to help lists what is kept, with Forget and a switch. The server makes each
// offer with the Sent answer and keeps only what Remember names: this page
// never gives it an address or words of its own, and stores nothing.

const route = base => `${base}/download-suggestions`;
const silent = 'Ori didn’t answer. Check that it is running.';

/**
 * When to help's part about suggestions: the switch, how far it reaches, and
 * the saved suggestions of the agent assigned now, each with Forget. Off keeps
 * them, listed, until they are forgotten. Every change answers with what is
 * saved; one refused or unanswered reads that again, so the list never shows
 * what Ori does not keep.
 */
export function keptSuggestions({ node, button, base, request }) {
  const box = node('section', '', 'dm-kept');
  box.setAttribute('aria-label', 'Suggestions');
  const status = node('p', '', 'dm-note');
  status.setAttribute('role', 'status');
  let shown = null;
  // Each change redraws the list; the keyboard stays on the switch, or on the
  // next Forget once one row is gone.
  async function act(body, done, refocus) {
    status.textContent = 'Saving…';
    try {
      shown = await request(route(base), body);
      status.textContent = done(shown);
    } catch (error) {
      // What is saved now, read again: another tab may have changed it, and
      // an unanswered change may still have been made.
      const said = error.status ? error.message : 'Ori didn’t answer.';
      try {
        shown = await request(route(base), { action: 'list' });
        status.textContent = `${said} This is what is saved now.`;
      } catch {
        status.textContent = `${silent} This list may be out of date.`;
      }
    }
    refocus(paint())?.focus();
  }
  function paint() {
    if (!shown) return void box.replaceChildren(node('h3', 'Suggestions'), status);
    const { on, lead, saved = [], others = 0 } = shown;
    const toggle = node('label', '', 'dm-kept-switch');
    const switched = node('input');
    switched.type = 'checkbox';
    switched.checked = on === true;
    switched.onchange = () =>
      act(
        { action: 'switch', on: switched.checked },
        next =>
          next.on
            ? 'Suggestions are on.'
            : 'Suggestions are off. Saved ones stay here until you forget them.',
        painted => painted?.switched
      );
    toggle.append(switched, node('span', 'Suggest actions from previous choices'));
    const parts = [
      node('h3', 'Suggestions'),
      toggle,
      node(
        'p',
        'This switch is for this workspace’s Downloads, whichever agent helps here. Another workspace that links Downloads has its own. Each agent’s suggestions show only while that agent helps here.',
        'dm-note'
      )
    ];
    if (!on)
      parts.push(
        node('p', 'Off: no saved step shows on a file and no receipt asks to save one.', 'dm-note')
      );
    const forgets = [];
    if (saved.length) {
      const list = node('ul', '', 'dm-kept-list');
      for (const one of saved) {
        const item = node('li');
        const words = node('div');
        words.append(node('strong', `Draft an email to ${one.to}`), node('span', `For ${one.for}`));
        const forget = button('Forget suggestion', () =>
          act(
            { action: 'forget', id: one.id },
            () => 'Forgotten. No file, ticket, draft or sent email changed.',
            painted => painted?.forgets[0] || painted?.switched
          )
        );
        forget.setAttribute('aria-label', `Forget suggestion: draft an email to ${one.to}`);
        forgets.push(forget);
        item.append(words, forget);
        list.append(item);
      }
      parts.push(list);
    } else
      parts.push(
        node(
          'p',
          lead
            ? `Nothing saved for ${lead}. When an email about a download is sent, its receipt asks whether to offer the same step for similar files.`
            : 'No agent helps with Downloads here, so nothing is suggested.',
          'dm-note'
        )
      );
    // Kept for an agent assigned before, or one renamed, removed or replaced:
    // never shown here, but never out of reach either.
    if (others) {
      const more = node('div', '', 'dm-kept-others');
      more.append(
        node(
          'p',
          `${others === 1 ? '1 more suggestion is' : `${others} more suggestions are`} kept for another agent that helped here. ${others === 1 ? 'It shows' : 'They show'} again only if that agent helps here again.`
        ),
        button(others === 1 ? 'Forget it' : 'Forget them', () =>
          act(
            { action: 'forget-others' },
            () => 'Forgotten. No file, ticket, draft or sent email changed.',
            painted => painted?.switched
          )
        )
      );
      parts.push(more);
    }
    box.replaceChildren(...parts, status);
    return { switched, forgets };
  }
  status.textContent = 'Reading suggestions…';
  paint();
  const ready = request(route(base), { action: 'list' }).then(
    next => {
      shown = next;
      status.textContent = '';
      paint();
    },
    () => {
      status.textContent = 'Suggestions are unavailable. Check the Downloads link in Files.';
    }
  );
  return { box, ready };
}

/**
 * The saved steps for one file under its card's actions: draft an email to
 * the saved address, and what it was saved for. Matching reads no file and
 * calls no model. A press asks Ori whether the suggestion still holds, then
 * `use(to)` starts Draft an email with To filled in; when it no longer holds,
 * `said` tells why and nothing else happens.
 */
export function savedSteps(card) {
  const { node, button, base, request, name, host, current, use, said } = card;
  return request(route(base), { action: 'match', name }).then(
    ({ saved = [] }) => {
      if (!current()) return;
      // Answered: an empty host now means nothing is saved for this file.
      host.setAttribute('data-matched', '');
      host.replaceChildren(
        ...saved.map(step => {
          const row = button(
            '',
            async () => {
              if (row.disabled) return;
              row.disabled = true;
              try {
                const { to } = await request(route(base), { action: 'use', id: step.id, name });
                if (current()) use(to);
              } catch (error) {
                if (!current()) return;
                row.disabled = false;
                said(error.status ? error.message : `${silent} Nothing was drafted.`);
                // The card shows what is saved now.
                void savedSteps(card);
              }
            },
            'dm-saved-step'
          );
          row.append(
            node('strong', `Draft an email to ${step.to}`),
            node('span', `Saved for ${step.for}`)
          );
          return row;
        })
      );
    },
    () => {} // the card works without them
  );
}

/**
 * The receipt's question: remember this step, or just this once. A step that
 * is a saved suggestion already is said, not asked. Null when the server
 * offered nothing, as it does for a send the page learned of later.
 */
export function offerAgain({ node, button, base, request, suggestion }) {
  const { lead, to, for: files, offer, saved: already } = suggestion || {};
  if (!offer && !already) return null;
  const box = node('section', '', 'dm-again');
  box.setAttribute('aria-label', 'Suggestion');
  const status = node('p', '', 'dm-again-status');
  status.setAttribute('role', 'status');
  const step = `drafting an email to ${to} for ${files}`;
  // Says where the offer stands; the heading takes the focus of the button
  // that changed it.
  function say(title, line, actions = []) {
    const words = node('div', '', 'dm-again-words');
    const heading = node('h3', title);
    heading.tabIndex = -1;
    words.append(heading, node('p', line));
    const row = node('div', '', 'dm-again-actions');
    row.append(...actions);
    box.replaceChildren(...[words, actions.length && row, status].filter(Boolean));
    return heading;
  }
  if (already) {
    say('Already a saved suggestion', `${lead} offers ${step}. Nothing new was saved.`);
    return box;
  }
  function kept(saved) {
    const forget = button(
      'Forget suggestion',
      async () => {
        forget.disabled = true;
        status.textContent = 'Forgetting…';
        try {
          await request(route(base), { action: 'forget', id: saved.id });
          status.textContent = '';
          say('Suggestion forgotten', `${lead} won’t offer this step again.`).focus();
        } catch (error) {
          forget.disabled = false;
          status.textContent = error.status ? error.message : silent;
        }
      },
      'dm-again-keep'
    );
    return say(
      'Suggestion saved',
      `${lead} will offer ${step}. You still decide whether to read, attach and send.`,
      [forget]
    );
  }
  const remember = button(
    'Remember suggestion',
    async () => {
      remember.disabled = once.disabled = true;
      status.textContent = 'Saving…';
      try {
        const answer = await request(route(base), { action: 'remember', offer });
        status.textContent = '';
        kept(answer.saved).focus();
      } catch (error) {
        if (error.status) {
          status.textContent = '';
          return void say('Not saved', error.message).focus();
        }
        // It may have been saved, so "Nothing was saved" is no longer
        // true to say. Pressing again keeps it once either way, and When to
        // help can forget it.
        remember.disabled = false;
        say(
          'Maybe saved',
          `Ori didn’t answer, so this suggestion may have been saved. Press Remember suggestion to be sure, or forget it under When to help.`,
          [remember]
        ).focus();
        status.textContent = silent;
      }
    },
    'dm-again-keep'
  );
  const once = button('Just this once', () => {
    say('Just this once', 'Nothing was saved.').focus();
  });
  say(
    'Offer this again?',
    `${lead} will suggest ${step}. Ori keeps only this step, the address, the file type and those words. You still decide whether to read, attach and send.`,
    [remember, once]
  );
  return box;
}

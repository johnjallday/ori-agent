import { documentsChoice } from './documents-library-folders.js';
import { nameRequest } from './documents-request.js';

const codex =
  'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 150 seconds. Replies up to 16 KiB.';

export const namesToAskAbout = look => look?.guide_names || look?.review_names || [];

// The owner approves the exact names and their destination before anything
// leaves this Mac. `present` shows a card, `received` gets the reviewed
// questions, and `instead` lets them teach the manager without a model.
export function askAboutNames(
  thread,
  { id, manager, look, choices, greeting, present, received, instead, again }
) {
  const { node, button, primary, group } = thread;
  let job = null;
  let place = 'my model';
  const where = node('p', '');
  // Names inside folders go too, so the card says so before anything is opened.
  const say = (top = 0, inside = 0) => {
    const deep = inside ? ` and ${inside} one level inside its folders` : '';
    const which = top ? ` That’s ${top} at the top of Documents${deep}.` : '';
    where.textContent = `OK if I look for questions? The names go to ${place}.${which} I won’t open any files.`;
  };
  const how = node('details', '', 'documents-talk__how');
  how.hidden = true;
  const names = node('section', '', 'documents-talk__names');
  names.hidden = true;
  const status = node('p', '', 'documents-talk__status');
  status.setAttribute('role', 'status');
  const send = primary('Checking the names…');
  const pick = button('Choose names', () => {
    names.hidden = !names.hidden;
    pick.textContent = names.hidden ? 'Choose names' : 'Hide names';
    pick.setAttribute('aria-expanded', String(!names.hidden));
  });
  pick.setAttribute('aria-expanded', 'false');
  const view = nameRequest({
    node,
    button: (label, fn) => button(label, fn),
    panel: names,
    manager,
    data: look.guide_names ? { ...look, review_names: look.guide_names, reused: [] } : look,
    choices,
    refresh: () => void refresh(),
    guide: true
  });

  async function refresh() {
    job?.abort();
    job = new AbortController();
    const { signal } = job;
    const ask = fields => documentsChoice(id, { revision: look.revision, ...fields }, signal);
    send.disabled = true;
    send.onclick = null;
    status.textContent = '';
    const { selection, lookup, error, retry } = view.prepare();
    if (lookup) {
      const listings = await ask({ action: 'list_inside', folders: lookup }).catch(() => ({}));
      if (!signal.aborted) view.loaded(lookup, listings);
      return;
    }
    const top = selection?.names.length || 0;
    const inside = (selection?.inside || []).reduce((sum, folder) => sum + folder.names.length, 0);
    const total = top + inside;
    say(top, inside);
    send.textContent = total
      ? `Ask me about ${total === 1 ? 'this name' : `these ${total} names`}`
      : 'Choose at least one name';
    if (error) {
      status.textContent = total ? error : '';
      if (retry) status.append(' ', button('Try again', retry));
      return;
    }
    let plan;
    try {
      plan = await ask({ action: 'preview_review', selection });
    } catch {
      if (signal.aborted) return;
      status.textContent =
        'Nothing was sent. I couldn’t check my model, or a folder changed since the first look. ';
      status.append(
        button('Check again', () => void refresh()),
        button('Tell you something instead', instead)
      );
      return;
    }
    if (signal.aborted) return;
    place = `${plan.provider} · ${plan.model}`;
    view.show(plan, place);
    say(top, inside);
    how.hidden = !plan.codex_cli;
    how.replaceChildren(node('summary', 'How it’s sent'), node('p', codex));
    send.disabled = false;
    send.onclick = () => void review(send.textContent, { selection, approval: plan.approval });
  }

  async function review(words, request) {
    job.abort();
    job = new AbortController();
    const { signal } = job;
    thread.settle(row);
    thread.owner(words);
    const failed = message => {
      thread.remove(waiting);
      present(
        thread.card(
          [
            node('p', message),
            group('row', button('Try again', again), button('Tell you something instead', instead))
          ],
          'I have no questions yet'
        ),
        again
      );
    };
    const dots = node('span', '…', 'documents-talk__dots');
    dots.setAttribute('aria-hidden', 'true');
    const line = node('p', 'Looking for what I’d have to guess');
    line.append(dots);
    const waiting = thread.card(
      [
        line,
        node('p', 'This can take a minute.', 'documents-talk__why'),
        group(
          'row',
          button('Stop', () => {
            job.abort();
            failed('Stopped. Anything already sent can’t be taken back.');
          })
        )
      ],
      `${manager} is looking at the names`
    );
    present(waiting, again);
    try {
      const { guide } = await documentsChoice(
        id,
        { revision: look.revision, action: 'send_review', ...request },
        signal
      );
      if (signal.aborted) return;
      if (!guide) throw Error('No questions in the reply');
      thread.remove(waiting);
      received(guide);
    } catch (failure) {
      if (signal.aborted) return;
      failed(
        failure.reviewStatus === 422
          ? 'I couldn’t match my questions to those names, so I left them out. Nothing was saved.'
          : failure.reviewStatus
            ? 'My model didn’t return a complete reply. Nothing was saved.'
            : 'I couldn’t read a reply. The names may have reached my model. Nothing was saved.'
      );
    }
  }

  say();
  const actions = group('row', send, pick);
  const row = thread.card(
    [...greeting.map(text => node('p', text)), where, how, names, status, actions],
    'Can I ask about these names?'
  );
  present(row, again);
  void refresh();
  return () => job?.abort();
}

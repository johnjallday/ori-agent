// Quick setup's Have everyone look around: one question for every manager who
// can still look, and the line of looks it starts. The server runs the line and
// keeps the answer, so this view only asks, shows and stops: leaving it ends
// nothing, and every row it draws is the server's own reading.
import { portrait } from './everyday-team.js';

const POLL = 2000;

/** The places a press can start. */
export const startable = offer => (offer || []).filter(row => row.state === 'ready');

const listed = names => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' and ');

// The server gives a folder only where two rows share a name.
const placeName = row => (row.folder ? `${row.name} (${row.folder})` : row.name);

/** What the question says is read, sent and never done, for the ticked rows. `reader`
 * is the assistant's model, which reads what the looks found. */
export function lookFacts(rows, reader) {
  const models = new Map();
  for (const row of rows)
    if (row.model) models.set(row.model, [...(models.get(row.model) || []), placeName(row)]);
  const one = models.size === 1;
  const to = one
    ? [...models.keys()][0]
    : [...models].map(([model, names]) => `${model} for ${listed(names)}`).join(', and to ');
  return {
    does: [
      'Reads names, structure, sizes and dates in each folder.',
      models.size
        ? `Sends those details to ${to}, one manager at a time, so your model gets one request at a time.`
        : `${reader ? 'The looks send' : 'Sends'} nothing to an AI.`,
      ...(rows.some(row => row.documents)
        ? [
            'In Documents, lists up to 500 top-level entries, and sends only names: up to 96 folders and files (12 KiB).'
          ]
        : []),
      'Gives each manager listing tools for its own folder, and opens it a first-look ticket.',
      reader
        ? `Then your assistant tells you what they found. If there is more than one to choose from, it sends their reports, and nothing else, to ${reader.model} to pick what comes first.`
        : 'Then your assistant tells you what they found.'
    ],
    never: [
      'Opens no file. Moves, renames and deletes nothing.',
      'Does not index or keep watching. Each look happens once.'
    ]
  };
}

/** What goes back with Allow: the server's own reviews, and the ticks. */
export function lookChoices(offer, ticked) {
  return Object.fromEntries(
    startable(offer).map(row => [
      row.workspace_id,
      {
        review: row.review,
        ...(row.model_review && { model: row.model_review }),
        ...(ticked.has(row.workspace_id) && { allow: true })
      }
    ])
  );
}

const MARKS = { looking: '…', reading: '…', done: '✓', waiting: '', ready: '' };

/** A row's mark and its one line. The text is only ever text. */
export function rowWords(row) {
  const said = {
    waiting: 'Waiting',
    looking: 'Looking around…',
    reading: 'Reading what your team found…',
    done: row.text || 'Looked.',
    failed: row.text || 'The look didn’t finish.',
    left_out: 'Left out',
    not_looked: 'Not looked at',
    changed: 'Skipped. Its folder or manager changed after you allowed this.',
    no_model: `Skipped. ${row.manager} has no model to look with.`,
    model_changed: `Skipped. ${row.manager}’s model is not the one you allowed.`
  }[row.state];
  return { mark: MARKS[row.state] ?? (row.state === 'failed' ? '!' : '–'), text: said || '' };
}

/** The line's heading, how far it is, and what the card says under it. */
export function lineWords(line) {
  const chosen = line.places.filter(row => row.state !== 'left_out');
  const looked = chosen.filter(row => row.state === 'done').length;
  const over = chosen.filter(row => !['waiting', 'looking', 'not_looked'].includes(row.state));
  const words = { total: chosen.length, past: over.length };
  if (line.running && line.assistant?.state === 'reading')
    return {
      ...words,
      title: 'Your team is looking around',
      text: `${line.assistant.manager} is reading what they found. You can leave meanwhile.`
    };
  if (line.running)
    return {
      ...words,
      title: 'Your team is looking around',
      text: `One at a time${chosen.some(row => row.model) ? ', so your model gets one request at a time' : ''}. You can leave while they look.`
    };
  const all =
    chosen.length === line.places.length ? 'Everyone has looked' : 'Everyone you chose has looked';
  return {
    ...words,
    title: looked === chosen.length ? all : `${looked} of ${chosen.length} looked`,
    text: over.some(row => ['done', 'failed'].includes(row.state))
      ? 'Nothing was changed. Your assistant put what they found in one message.'
      : 'Nothing was changed.',
    found: over.length > 0
  };
}

/** Whether the line has something to show: it runs, or places wait for a press. */
export const unfinished = line => Boolean(line?.running || line?.pending);

/** Whether an allowed place was passed over, and has not been looked at since. */
export const skipped = line =>
  (line?.places || []).some(row => ['changed', 'no_model', 'model_changed'].includes(row.state));

/** The words on the card's button, or none when there is nothing behind it. */
export function entryWords({ line, offer } = {}) {
  if (line?.running) return 'See how it’s going';
  if (line?.pending || skipped(line)) return 'See who has looked';
  return startable(offer).length ? 'Have everyone look around' : '';
}

function node(tag, text = '', className = '') {
  return Object.assign(document.createElement(tag), { textContent: text, className });
}

const heading = row => `${row.name} · ${row.manager}`;

function openLink(row) {
  const link = node('a', `Open ${row.name}`);
  link.href = `/workspaces/${encodeURIComponent(row.workspace_id)}`;
  return link;
}

/**
 * The view on Quick setup's card. `surface` is the card's own parts; `ask(action,
 * extra)` sends one action to the card's route and answers its JSON.
 * offer(entry, back, none) shows the hidden button `entry` while there is
 * something behind it, and calls none() when nobody has looked yet. resume(back)
 * opens the line when it is unfinished, and answers whether it did.
 */
export function looksOffer(surface, ask) {
  const { card, title, status, choices, actions, access, control, present } = surface;
  let back = null;
  let view = null; // the element the open view is drawn in
  let timer = 0;
  // A slower, older answer never replaces a newer one.
  let turn = 0;

  const current = drawn => !card.hidden && drawn === view && drawn.isConnected;
  const say = (part, text) => {
    if (part.textContent !== text) part.textContent = text;
  };
  function begin(className) {
    clearTimeout(timer);
    turn++;
    view = node('div', '', className);
    access.hidden = true;
    choices.replaceChildren(view);
    actions.replaceChildren();
    return view;
  }
  function button(label, run, primary = false) {
    const made = control(label, run, primary);
    actions.append(made);
    return made;
  }
  function leave() {
    clearTimeout(timer);
    view = null;
    back();
  }

  function question({ offer, reader }, why = '') {
    const drawn = begin('everyday-looks');
    const ready = startable(offer);
    const ticked = new Set(ready.filter(row => row.ticked).map(row => row.workspace_id));
    title.textContent = 'Let your team look around?';
    status.textContent = `${why ? `${why} ` : ''}Each manager looks around its own folder, one after another.`;
    const several = new Set(ready.map(row => row.model).filter(Boolean)).size > 1;
    const facts = node('div');
    const start = control('Allow and start', () => void allow(), true);
    const update = () => {
      const chosen = ready.filter(row => ticked.has(row.workspace_id));
      const { does, never } = lookFacts(chosen.length ? chosen : ready, reader);
      const list = (words, className) => {
        const made = node('ul', '', className);
        made.append(...words.map(text => node('li', text)));
        return made;
      };
      facts.replaceChildren(list(does, 'is-done'), list(never, 'is-never'));
      start.disabled = !ticked.size;
    };
    for (const row of offer) {
      const asks = row.state === 'ready';
      const line = node(asks ? 'label' : 'div', '', 'everyday-look');
      const box = node(asks ? 'input' : 'span');
      if (asks) {
        box.type = 'checkbox';
        box.checked = ticked.has(row.workspace_id);
        box.addEventListener('change', () => {
          if (box.checked) ticked.add(row.workspace_id);
          else ticked.delete(row.workspace_id);
          update();
        });
      }
      const copy = node('span');
      copy.append(node('strong', heading(row)));
      if (row.folder) copy.append(node('small', row.folder, 'everyday-look-folder'));
      if (row.no_ai && asks) copy.append(node('small', 'uses no AI'));
      else if (several && asks) copy.append(node('small', row.model));
      else if (row.state === 'no_model')
        copy.append(node('small', `${row.manager} has no model to look with, so it stays out.`));
      else if (!asks) {
        copy.append(node('small', rowWords(row).text), openLink(row));
      }
      line.append(box, portrait(row.manager, row.character), copy);
      drawn.append(line);
    }
    drawn.append(facts, node('small', 'You can leave while they look.'));
    update();
    actions.append(start);
    button('Not now', leave);
    present();

    async function allow() {
      const mine = ++turn;
      for (const field of drawn.querySelectorAll('input')) field.disabled = true;
      start.disabled = true;
      status.textContent = 'Starting with the first folder…';
      const answer = await send('look', {
        looks: lookChoices(offer, ticked),
        ...(reader && { reader: reader.review })
      });
      if (mine !== turn || !current(drawn)) return;
      if (answer?.line.running) changed(answer);
      if (answer?.ask && startable(answer.offer).length)
        return question(answer, 'Something here changed, so nobody started. Check it once more.');
      if (answer?.line.places.length) return line(answer);
      if (answer) return leave(); // no place is left to look around
      // Nothing could be read: the question stands, and the same press is safe.
      for (const field of drawn.querySelectorAll('input')) field.disabled = false;
      start.disabled = false;
      status.textContent =
        'Couldn’t confirm that your team started. Try again: nobody looks twice.';
    }
  }

  // send answers null when nothing came back. A press can be saved and its
  // answer lost, so the line is read once more before giving up.
  async function send(action, extra) {
    try {
      return await ask(action, extra);
    } catch (_) {
      if (action === 'looks') return null;
      const now = await send('looks');
      return now && (action !== 'look' || now.line.running) ? now : null;
    }
  }

  function changed(answer) {
    // Home follows the looks from here on, whether or not this card stays.
    const first = answer.line.places.find(row => row.state === 'looking') || answer.line.places[0];
    window.dispatchEvent(
      new CustomEvent('ori:folder-agent-changed', { detail: { workspaceID: first?.workspace_id } })
    );
    void window.OriHomeCockpit?.refreshQuietly?.();
  }

  function line(answer) {
    const drawn = begin('everyday-looks');
    const bar = node('progress');
    bar.setAttribute('aria-label', 'Folders looked at');
    drawn.append(bar);
    const rows = new Map();
    const stop = control('Stop after this one', () => {
      if (stop.getAttribute('aria-disabled') === 'true') return;
      stopping();
      void press('look_stop');
    });
    const rest = control('Look at the rest', () => void press('look_rest'), true);
    const again = control('Choose again', () => question(latest));
    const home = control('Back to setup', leave);
    const found = control(
      'See what they found',
      () => {
        if (surface.openReport) surface.openReport();
        else void window.PersonalAssistantPanel?.openTeamReport?.(found);
      },
      true
    );
    actions.replaceChildren(stop, found, rest, again, home);
    let latest = answer;

    // Still focusable, so a keyboard keeps its place.
    function stopping() {
      stop.setAttribute('aria-disabled', 'true');
      say(stop, 'Stopping after this one…');
    }
    // The line's last turn is the assistant's: it reads what the others found.
    let teller = null;
    function assistant(row) {
      if (!row) {
        teller?.box.remove();
        teller = null;
        return;
      }
      if (!teller) {
        teller = { box: node('div', '', 'everyday-look'), mark: node('span'), text: node('small') };
        teller.mark.setAttribute('aria-hidden', 'true');
        const copy = node('span');
        copy.append(node('strong', `${row.manager} · your assistant`), teller.text);
        teller.box.append(teller.mark, portrait(row.manager, row.character), copy);
      }
      teller.box.dataset.state = row.state;
      say(teller.mark, rowWords(row).mark);
      say(
        teller.text,
        row.state === 'reading' ? rowWords(row).text : 'Then tells you what they found'
      );
      if (drawn.lastElementChild !== teller.box) drawn.append(teller.box);
    }
    function draw() {
      const { line: now } = latest;
      const words = lineWords(now);
      say(title, words.title);
      say(status, words.text);
      bar.hidden = !now.running;
      bar.max = words.total || 1;
      bar.value = words.past;
      for (const row of now.places) {
        let made = rows.get(row.workspace_id);
        if (!made) {
          made = { box: node('div', '', 'everyday-look'), mark: node('span'), text: node('small') };
          made.mark.setAttribute('aria-hidden', 'true');
          const copy = node('span');
          copy.append(node('strong', heading(row)));
          if (row.folder) copy.append(node('small', row.folder, 'everyday-look-folder'));
          copy.append(made.text, (made.link = openLink(row)));
          made.box.append(made.mark, portrait(row.manager, row.character), copy);
          rows.set(row.workspace_id, made);
          drawn.append(made.box);
        }
        const { mark, text } = rowWords(row);
        made.box.dataset.state = row.state;
        say(made.mark, mark);
        say(made.text, text);
        made.link.hidden = !['done', 'failed'].includes(row.state);
      }
      for (const [id, made] of rows)
        if (!now.places.some(row => row.workspace_id === id)) made.box.remove();
      assistant(now.assistant);
      const held = actions.contains(document.activeElement) && document.activeElement;
      stop.hidden = !now.running;
      if (now.stopping) stopping();
      else {
        stop.removeAttribute('aria-disabled');
        say(stop, 'Stop after this one');
      }
      found.hidden = !words.found;
      rest.hidden = now.running || !now.pending;
      again.hidden =
        now.running || !(now.pending || skipped(now)) || !startable(latest.offer).length;
      // The focused button may have gone with the line.
      if (held?.hidden) title.focus({ preventScroll: true });
      // Between two looks the next is a moment away.
      const between =
        now.assistant?.state !== 'reading' && !now.places.some(row => row.state === 'looking');
      if (now.running) timer = setTimeout(() => void read(), between ? POLL / 4 : POLL);
    }
    async function take(asked) {
      clearTimeout(timer);
      const mine = ++turn;
      const next = await asked;
      if (mine !== turn || !current(drawn)) return;
      if (next) {
        const ended = latest.line.running && !next.line.running;
        latest = next;
        draw();
        if (ended) changed(next);
      } else {
        say(status, 'Couldn’t reach Ori. Your team’s looks go on without this card.');
        timer = setTimeout(() => void read(), POLL);
      }
    }
    const read = () => take(send('looks'));
    async function press(action) {
      await take(
        send(action).then(next => {
          if (next && action === 'look_rest') changed(next);
          return next;
        })
      );
    }
    draw();
    present();
  }

  function open(answer) {
    if (unfinished(answer.line) || skipped(answer.line)) line(answer);
    else question(answer);
  }

  return {
    async offer(entry, returns, none) {
      const answer = await send('looks');
      const label = answer && entryWords(answer);
      if (!label || !entry.isConnected || card.hidden) return;
      entry.textContent = label;
      entry.hidden = false;
      entry.addEventListener('click', async () => {
        back = returns;
        entry.disabled = true;
        // What the question says has to be what is so now.
        const now = await send('looks');
        entry.disabled = false;
        if (!entry.isConnected || card.hidden) return;
        if (now && entryWords(now)) open(now);
        else back();
      });
      if (!answer.line.places.length && (answer.offer || []).every(row => row.state === 'ready'))
        none?.();
    },
    async review(returns) {
      const answer = await send('looks');
      if (!answer) throw new Error('Unable to check first looks');
      if (!entryWords(answer)) {
        const missing = answer.offer?.find(row => row.state === 'no_model');
        return {
          notice: missing
            ? `Choose a model for ${missing.manager} before starting a first look. Nothing was read.`
            : 'No new first looks are available. Check your managers’ workspaces for their current status.'
        };
      }
      return {
        open() {
          back = returns;
          open(answer);
        }
      };
    },
    async resume(returns) {
      const answer = await send('looks');
      if (!unfinished(answer?.line)) return false;
      return () => {
        back = returns;
        line(answer);
      };
    }
  };
}

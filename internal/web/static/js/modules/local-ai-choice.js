/*
 * local-ai-choice.js — "Run AI on this computer with local models", the fourth
 * way to connect an AI in the shared picker (default-model-picker.js).
 *
 * Opened, and on "Look again", it asks Ori to look for Ollama, LM Studio and
 * MLX-LM. A program that runs a model is one press. Ollama is walked: get it,
 * open it, download the model Ori suggests for this computer's memory.
 *
 * Only opening the choice tells Ori so (POST …/opened), and only that can have
 * Ori fetch newer suggestions. A picker that is drawn, or "Look again", reads
 * what Ori has.
 *
 * The download belongs to Ori's server. This module only shows where it
 * stands, so a form that closes or a page that reloads changes nothing, and a
 * picker opened later shows the same one. Nothing here saves anything, and
 * whatever repeats ends by itself once the picker has left the page.
 */

export const LOCAL_CHOICE_TITLE = 'Run AI on this computer with local models';
export const LOCAL_CHOICE_DETAIL = 'Free and private. Slower, and less capable on bigger jobs.';
// Ollama's own page, fixed here and never built from input.
export const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

const LABELS = Object.freeze({ ollama: 'Ollama', lmstudio: 'LM Studio', mlx_lm: 'MLX-LM' });
const LOOKING_TEXT = 'Looking for Ollama, LM Studio and MLX-LM…';
const LOOK_FAILED_TEXT =
  'Ori could not look right now. You can look again, or connect an AI later.';
const CHANGED_TEXT =
  'Your press started nothing: what Ori suggests here has changed. This is what it says now.';
const PROGRESS_MS = 1000;
const WAIT_MS = 2500;
// How long Ori waits for an app it opened before it says so.
const OPENING_LOOKS = 24;
// Misses in a row before the page stops claiming that a download goes on.
const MISSES = 4;

const FAILURES = Object.freeze({
  ollama_closed: 'Ollama stopped answering, so the download ended. Open Ollama, then continue.',
  network:
    'The download ended: Ollama could not reach its library. Check your internet connection, then continue.',
  no_space:
    'The download ended: there is not enough room on this computer’s disk. Make some room, then continue.',
  ollama_old:
    'The download ended: this model needs a newer Ollama. Update Ollama and open it, then continue.',
  // These two are the page's own: Ori did not answer it.
  ori: 'Ori stopped answering, so this page cannot say how far the download is.',
  start: 'Ori could not start the download. Try again.',
  other: 'The download ended before it was done.'
});

const joinAnd = names =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

// Gigabytes as Ollama's library counts them.
const gigabytes = bytes => (bytes / 1e9).toFixed(1);

export function amountText({ completed = 0, total = 0 } = {}) {
  return total > 0 ? `${gigabytes(completed)} of ${gigabytes(total)} GB` : '';
}

// notOfferedText says why there is no local choice, or '' when there is one. A
// computer under the memory line has it only while a program runs a model.
export function notOfferedText(offer, running) {
  if (!offer?.memory_known || offer.suggested || running) return '';
  return `Local models are not offered on this computer: it has ${offer.memory} of memory, and your assistant’s work needs more.`;
}

// createLocalChoice builds the inside of the choice.
//
//   el, link, namedText  the picker's own element helpers
//   root         the picker's element, to see whether it left the page
//   preferred    provider => the model the picker would start from there
//   onUse        ({ provider, label, model }) a press on "Use <program>"
//   onStarted    a press here started the download, or went on with it
//   onDownloaded (model) the download is done
//   onChange     what the functions below answer may have changed
//   hear         says a sentence aloud without showing it
export function createLocalChoice({
  el,
  link,
  namedText,
  idPrefix,
  fetchImpl,
  root,
  doc,
  preferred = () => '',
  onUse,
  onStarted,
  onDownloaded,
  onChange,
  hear,
  timers = globalThis
}) {
  let offer = null;
  let offerRead = false; // answered, or failed: until then nothing is offered
  let programs = null;
  let download = { state: 'idle' };
  let looking = false;
  let acting = false; // a press is on its way to Ori
  let waiting = ''; // 'get' after Get Ollama, 'open' after Open Ollama
  let openingLooks = 0;
  let trouble = ''; // what a press on Open Ollama left to say
  let waitTimer = null;
  let progressTimer = null;
  let misses = 0;
  let visit = 0; // which stay at the choice this is, until the person goes back
  let turn = 0; // counts the presses, so an older answer is known as one
  let drawn = '';
  let bar = null;
  let controls = []; // what can be pressed in the rows, in order

  const body = el('div', 'default-model-picker__choice-body');
  const says = el('p');
  says.id = `${idPrefix}-local-status`;
  says.setAttribute('role', 'status');
  const rows = el('div', 'default-model-picker__plans');
  rows.id = `${idPrefix}-local-results`;
  const again = button('look', 'Look again', () => void look(), false);
  body.appendChild(
    namedText(
      'p',
      '',
      name =>
        `Nothing you type leaves this computer, and nobody bills you. Answers take longer, and ${name} can make more mistakes on jobs with many steps. You can switch to another AI any time.`
    )
  );
  [says, rows, again].forEach(node => body.appendChild(node));

  function button(id, text, onPress, primary = true) {
    const node = el('button', `btn ${primary ? 'btn-primary' : 'btn-outline-secondary'} btn-sm`);
    node.type = 'button';
    node.id = `${idPrefix}-local-${id}`;
    node.textContent = text;
    node.addEventListener('click', onPress);
    return node;
  }
  // Puts a control into a row, and among those a busy moment holds back.
  function control(row, node) {
    controls.push(node);
    row.appendChild(node);
  }
  function paragraph(text, id = '') {
    const node = el('p');
    if (id) node.id = `${idPrefix}-local-${id}`;
    node.textContent = text;
    return node;
  }

  const gone = () => root.isConnected === false;
  const program = provider => (programs || []).find(item => item.provider === provider);
  const ready = item => item?.state === 'ready';
  const active = () => ['downloading', 'stopped', 'failed'].includes(download.state);
  const failureText = () => FAILURES[download.reason] || FAILURES.other;
  const stoppedText = () => {
    const amount = amountText(download);
    return `Stopped${amount ? ` at ${amount}` : ''}. Ollama keeps the parts that finished.`;
  };

  async function ask(path, method = 'GET') {
    const response = await fetchImpl(`/api/device/local-ai${path}`, {
      method,
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) {
      const error = new Error(`local-ai${path} answered ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  // ---- the look ----

  async function readPrograms() {
    const answer = await ask('/programs');
    if (!Array.isArray(answer?.programs)) throw new Error('no programs in the answer');
    programs = answer.programs.filter(item => LABELS[item?.provider]);
  }

  // What Ori knows without a look: the memory, its suggestion and a download.
  // opened is true when the person just opened the choice. Answers whether Ori did.
  async function readOffer(opened = false) {
    const mine = turn;
    let failed = false;
    try {
      const answer = opened ? await ask('/opened', 'POST') : await ask('');
      offer = answer;
      if (answer?.download?.state && mine === turn) take(answer.download);
    } catch (_) {
      // Nothing is claimed about the memory, and the choice is offered.
      failed = true;
    }
    offerRead = true;
    onChange();
    return !failed;
  }

  function paintBusy() {
    const off = looking || acting ? 'true' : 'false';
    [again, ...controls].forEach(node => node.setAttribute('aria-disabled', off));
  }

  function summary() {
    const running = programs.filter(ready).map(item => LABELS[item.provider]);
    if (running.length > 1) return `Ori found ${joinAnd(running)} running. Choose one.`;
    if (running.length) return `Ori found ${running[0]} running.`;
    return 'Ori looked for Ollama, LM Studio and MLX-LM. None is running with a model yet.';
  }

  async function look(opened = false) {
    if (looking || acting) return;
    trouble = '';
    says.textContent = LOOKING_TEXT;
    looking = true;
    paintBusy();
    onChange();
    let answered = true;
    await Promise.all([
      readOffer(opened),
      readPrograms().catch(() => {
        answered = false;
        programs = null;
      })
    ]);
    looking = false;
    says.textContent = answered ? summary() : LOOK_FAILED_TEXT;
    draw();
    paintBusy();
    onChange();
  }

  // A look nobody asked for just now: a failed one changes nothing.
  async function quietLook() {
    try {
      await readPrograms();
    } catch (_) {
      return;
    }
    if (looking) return;
    says.textContent = summary();
    draw();
    onChange();
  }

  // ---- waiting for Ollama, after Get Ollama or Open Ollama ----

  function wait(kind) {
    timers.clearTimeout(waitTimer);
    waiting = kind;
    openingLooks = 0;
    waitTimer = timers.setTimeout(waitStep, WAIT_MS);
  }
  function stopWaiting() {
    timers.clearTimeout(waitTimer);
    waiting = '';
  }
  async function waitStep() {
    if (!waiting || gone()) {
      stopWaiting();
      return;
    }
    const kind = waiting;
    if (!looking && !acting) await quietLook();
    if (waiting !== kind) return;
    if (['ready', 'empty'].includes(program('ollama')?.state)) {
      stopWaiting();
      draw();
      hear('Ollama is open.');
      return;
    }
    openingLooks += 1;
    if (kind === 'open' && openingLooks >= OPENING_LOOKS) {
      stopWaiting();
      trouble = 'Ollama is not answering yet. Look at its window, then press “Look again”.';
      draw();
      hear(trouble);
      return;
    }
    waitTimer = timers.setTimeout(waitStep, WAIT_MS);
  }

  async function openOllama() {
    if (looking || acting) return;
    acting = true;
    trouble = '';
    paintBusy();
    const mine = visit;
    let opened = null;
    try {
      opened = (await ask('/open-ollama', 'POST'))?.opened === true;
    } catch (_) {
      // Said below.
    }
    acting = false;
    // Back at the cards: nobody waits for the answer any more.
    if (mine !== visit) {
      paintBusy();
      return;
    }
    if (opened) {
      wait('open');
    } else {
      trouble =
        opened === null
          ? 'Ori could not open Ollama. Open it yourself, then press “Look again”.'
          : 'This Ori may not open apps. Open Ollama yourself, then press “Look again”.';
    }
    draw();
    paintBusy();
    hear(opened ? 'Opening Ollama…' : trouble);
  }

  // ---- the download ----

  // take keeps what Ori said about the download and follows one that runs.
  function take(next) {
    const before = download.state;
    download = next;
    if (next.state === 'downloading') follow();
    if (next.state === 'done' && before === 'downloading') void onDownloaded(next.model);
  }

  function follow() {
    timers.clearTimeout(progressTimer);
    progressTimer = timers.setTimeout(progressStep, PROGRESS_MS);
  }
  async function progressStep() {
    if (gone() || download.state !== 'downloading') return;
    const mine = turn;
    let next = null;
    try {
      next = await ask('/download');
      misses = 0;
    } catch (_) {
      misses += 1;
    }
    // A press meanwhile has the newer answer, and follows it.
    if (mine !== turn) return;
    if (!next && misses < MISSES) {
      follow();
      return;
    }
    take(next || { ...download, state: 'failed', reason: 'ori' });
    draw();
    if (download.state === 'downloading') return;
    if (download.state === 'failed') hear(failureText());
    onChange();
    // It ended, or Ori was started again and knows of none. What Ollama has now
    // decides what can be pressed next, in a choice that is still open too.
    void quietLook();
  }

  // shown is the model the pressed button is about. Ori chooses the model, and
  // refuses the press when that is another one by now.
  async function press(method, shown = '') {
    if (looking || acting) return;
    const starts = method === 'POST';
    turn += 1;
    timers.clearTimeout(progressTimer);
    acting = true;
    paintBusy();
    let next = null;
    let changed = false;
    try {
      next = await ask(`/download${starts ? `?shown=${encodeURIComponent(shown)}` : ''}`, method);
    } catch (error) {
      // Said below.
      changed = starts && error.status === 409;
    }
    // Another page may have downloaded something too, so the programs are read
    // again with the offer.
    const [reread] = changed
      ? await Promise.all([readOffer(), readPrograms().catch(() => {})])
      : [];
    acting = false;
    misses = 0;
    if (says.textContent === CHANGED_TEXT) says.textContent = '';
    if (changed) {
      says.textContent = reread ? CHANGED_TEXT : FAILURES.start;
      draw();
      paintBusy();
      onChange();
      return;
    }
    if (!next && !starts) {
      // It may well go on: nothing here says that it stopped.
      take(download);
      paintBusy();
      hear('Ori could not stop the download. Try again.');
      return;
    }
    if (starts) onStarted();
    take(next || { ...download, model: shown, state: 'failed', reason: 'start' });
    draw();
    paintBusy();
    if (download.state === 'downloading') hear(`Downloading ${download.model}.`);
    if (download.state === 'stopped') hear(stoppedText());
    if (download.state === 'failed') hear(failureText());
    onChange();
  }

  function runningRow(row) {
    row.appendChild(paragraph(`Downloading ${download.model}.`));
    const track = el('div', 'default-model-picker__progress');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', `Downloading ${download.model}`);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    const fill = el('div', 'default-model-picker__progress-fill');
    track.appendChild(fill);
    const text = paragraph('', 'amount');
    bar = { track, fill, text };
    row.appendChild(track);
    row.appendChild(text);
    control(
      row,
      button('stop', 'Stop', () => void press('DELETE'), false)
    );
    row.appendChild(
      namedText(
        'p',
        'form-helper',
        name => `You do not have to wait here. ${name} can think once this finishes.`
      )
    );
  }

  function endedRow(row) {
    const kept =
      download.state === 'failed' &&
      !['ori', 'start'].includes(download.reason) &&
      amountText(download);
    row.appendChild(
      paragraph(
        download.state === 'stopped'
          ? stoppedText()
          : `${failureText()}${kept ? ` It got to ${kept}, and Ollama keeps the parts that finished.` : ''}`
      )
    );
    const ollama = program('ollama');
    const closed = ollama?.state === 'closed' && ollama.can_open;
    if (waiting === 'open') row.appendChild(paragraph('Opening Ollama…'));
    if (trouble) row.appendChild(paragraph(trouble, 'trouble'));
    if (closed && waiting !== 'open')
      control(
        row,
        button('open', 'Open Ollama', () => void openOllama())
      );
    // What ended may never work, and the suggestion can be another by now. Each
    // button then names its model.
    const { name, download_gb: size } = offer?.suggested || {};
    const other = name && download.model && name !== download.model;
    control(
      row,
      button(
        'download',
        other ? `Continue ${download.model}` : 'Continue',
        () => void press('POST', download.model),
        !closed
      )
    );
    if (other) {
      row.appendChild(paragraph(`Ori suggests ${name} now, a ${size} GB download.`));
      control(
        row,
        button('download-newer', `Download ${name}`, () => void press('POST', name), false)
      );
    }
  }

  function paintBar() {
    if (!bar) return;
    const { completed = 0, total = 0 } = download;
    const percent = total > 0 ? Math.min(100, Math.floor((completed / total) * 100)) : 0;
    if (total > 0) bar.track.setAttribute('aria-valuenow', String(percent));
    bar.track.setAttribute('aria-valuetext', amountText(download) || 'Starting');
    if (bar.fill.style) bar.fill.style.width = `${percent}%`;
    bar.text.textContent = amountText(download) || 'Starting…';
  }

  // ---- what is shown ----

  function useRow(row, item) {
    const label = LABELS[item.provider];
    const count = item.models.length;
    row.appendChild(
      paragraph(
        `${label} is running on this computer with ${count} model${count === 1 ? '' : 's'}.`
      )
    );
    const select = el('select', 'form-select form-select-sm modern-input');
    select.id = `${idPrefix}-local-model-${item.provider}`;
    select.setAttribute('aria-label', `Model in ${label}`);
    item.models.forEach(model => {
      const option = el('option');
      option.value = model;
      option.textContent = model;
      select.appendChild(option);
    });
    const start = preferred(item.provider);
    select.value = item.models.includes(start) ? start : item.models[0];
    control(row, select);
    control(
      row,
      button(`use-${item.provider}`, `Use ${label}`, () => {
        if (looking || acting) return;
        void onUse({ provider: item.provider, label, model: select.value });
      })
    );
  }

  function getLink() {
    const get = link(OLLAMA_DOWNLOAD_URL, 'Get Ollama');
    get.id = `${idPrefix}-local-get`;
    get.className = 'btn btn-primary btn-sm';
    // The browser opens the page by itself: the press is never stopped. A
    // middle click opens it too, and is not a click event.
    const pressed = () => {
      wait('get');
      draw();
      hear('Ollama’s download page is open in your browser. Ori is looking for Ollama.');
    };
    get.addEventListener('click', pressed);
    get.addEventListener('auxclick', event => {
      if (event.button === 1) pressed();
    });
    return get;
  }

  // Ollama, the one Ori walks a person through, before there is a download.
  function ollamaRow(row, { state, can_open: canOpen }) {
    if (state === 'empty') {
      const { name, download_gb: size } = offer.suggested;
      row.appendChild(paragraph('Ollama is open and has no AI model yet.'));
      row.appendChild(
        paragraph(
          `This computer has ${offer.memory} of memory. Ori suggests ${name}, a ${size} GB download.`
        )
      );
      control(
        row,
        button('download', `Download ${name}`, () => void press('POST', name))
      );
      return;
    }
    if (waiting === 'open') {
      row.appendChild(paragraph('Opening Ollama…'));
      return;
    }
    if (state === 'closed') {
      row.appendChild(
        paragraph(
          canOpen
            ? 'Ollama is on this computer and not open.'
            : 'Ollama is on this computer and not running. Start it, then press “Look again”.'
        )
      );
      if (trouble) row.appendChild(paragraph(trouble, 'trouble'));
      if (canOpen)
        control(
          row,
          button('open', 'Open Ollama', () => void openOllama())
        );
      return;
    }
    if (waiting === 'get') {
      row.appendChild(
        paragraph(
          'Ollama’s download page is open in your browser. Install Ollama like any app, then open it once. Ori is looking for it and goes on by itself.'
        )
      );
      const stop = () => {
        stopWaiting();
        draw();
        hear('Ori stopped looking for Ollama.');
      };
      control(row, button('stop-looking', 'Stop looking', stop, false));
      return;
    }
    row.appendChild(
      paragraph(
        state === 'absent'
          ? 'Ollama is a free app that runs AI models, and the one Ori can set up with you. It is not on this computer yet.'
          : 'Ollama is a free app that runs AI models, and the one Ori can set up with you. It is not running. If you have it already, open it, then press “Look again”.'
      )
    );
    control(row, getLink());
    const next = paragraph(
      'Ollama’s own download page opens in your browser. You install it, like any app. Once it is open, Ori takes it from there.'
    );
    next.className = 'form-helper';
    row.appendChild(next);
  }

  // The parts to show, in order: what can be pressed comes first.
  function parts() {
    const known = programs || [];
    const ollama = program('ollama');
    const list = known
      .filter(ready)
      .map(item => [item.provider, LABELS[item.provider], row => useRow(row, item)]);
    if (download.state === 'downloading') list.push(['ollama-download', 'Ollama', runningRow]);
    else if (active() && !ready(ollama)) list.push(['ollama-download', 'Ollama', endedRow]);
    else if (ollama && !ready(ollama) && offer?.suggested)
      list.push(['ollama', 'Ollama', row => ollamaRow(row, ollama)]);
    else if (ollama?.state === 'empty')
      list.push([
        'ollama',
        'Ollama',
        row =>
          row.appendChild(
            paragraph(
              offer?.memory_known
                ? 'Ollama is open and has no AI model yet.'
                : 'Ollama is open and has no AI model yet. Ori could not read how much memory this computer has, so it suggests none.'
            )
          )
      ]);
    known
      .filter(item => item.provider !== 'ollama' && ['closed', 'empty'].includes(item.state))
      .forEach(item => {
        const label = LABELS[item.provider];
        const text =
          item.state === 'closed'
            ? `${label} is on this computer, and its local server is off. Turn the server on in ${label} with a model loaded, then press “Look again”.`
            : `${label} is running and has no model yet. Add one there, then press “Look again”.`;
        list.push([item.provider, label, row => row.appendChild(paragraph(text))]);
      });
    return list;
  }

  // Draws again only when something other than the amount changed, so nobody
  // loses their place while a download counts up.
  function draw() {
    const key = JSON.stringify([
      programs,
      offer?.suggested,
      offer?.memory_known,
      download.state,
      download.model,
      download.reason,
      waiting,
      trouble
    ]);
    if (key !== drawn) {
      drawn = key;
      redraw();
    }
    paintBar();
  }

  function redraw() {
    const held = rows.contains?.(doc.activeElement) ? doc.activeElement.id : '';
    bar = null;
    controls = [];
    rows.replaceChildren();
    parts().forEach(([id, name, fill]) => {
      const row = el('section', 'default-model-picker__plan');
      const title = el('h4');
      title.id = `${idPrefix}-local-${id}`;
      title.textContent = name;
      row.setAttribute('aria-labelledby', title.id);
      row.appendChild(title);
      fill(row);
      rows.appendChild(row);
    });
    const others = (programs || [])
      .filter(item => item.provider !== 'ollama' && ['absent', 'unknown'].includes(item.state))
      .map(item => LABELS[item.provider]);
    if (others.length) {
      const note = paragraph(
        `Ori also works with ${joinAnd(others)}. If you use ${others.length > 1 ? 'one' : 'it'}, start its local server, then press “Look again”.`
      );
      note.className = 'form-helper';
      rows.appendChild(note);
    }
    if (held) (controls.find(node => node.id === held) || controls[0] || again).focus?.();
  }

  return {
    body,
    open: () => look(true),
    readOffer: () => readOffer(),
    draw,
    // Reads the programs once more for a press: one can close after a look.
    async stillReady(provider) {
      try {
        await readPrograms();
      } catch (_) {
        return false;
      }
      return ready(program(provider));
    },
    setBusy(on) {
      acting = on;
      paintBusy();
    },
    say(text) {
      says.textContent = text;
    },
    focus: () => again.focus?.(),
    looking: () => looking,
    downloading: () => download.state === 'downloading',
    offerRead: () => offerRead,
    notOffered: running =>
      notOfferedText(offer, running || active() || (programs || []).some(ready)),
    // Back at the cards: nobody waits for Ollama any more. A download goes on.
    leave() {
      visit += 1;
      stopWaiting();
      trouble = '';
    }
  };
}

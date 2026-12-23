// Quick setup's offer of Chrome, once Downloads has its workspace: a button on
// the card, and behind it a view with the same two pieces When to help shows,
// getting the extension into Chrome (downloads-chrome-folder.js) and Connect
// Chrome (downloads-chrome-connect.js). Only this card's request for a code
// says that connecting also chooses "When the browser finishes"; its button
// says so before it is pressed, and Ori makes the choice when Chrome pairs.
// Nothing here is asked until a card with Downloads connected is shown.
import { browserRequest } from './downloads-browser.js';
import { CODE_FAILED, RELOAD, connectChrome } from './downloads-chrome-connect.js';
import { chromeFolder } from './downloads-chrome-folder.js';
import { BROWSER, downloadsHelp } from './downloads-help.js';
import { HELP_MODES } from './downloads-help-view.js';
import { workspaceRootURL } from './workspace-routes.js';

const named = mode => `“${HELP_MODES.find(([key]) => key === mode)?.[1]}”`;
const CHOICE = named(BROWSER);
const WHERE = 'When to help in the Downloads mailroom';

/** The button's own words: what connecting from here also does. */
export const CONNECT = `Connect Chrome and choose ${CHOICE}`;
/** In the extension's words, from its options page. A test compares the two. */
export const TELLS =
  'When a download finishes in Chrome, Downloads for Ori asks Ori on this computer whether it wants to know, and only if Ori answers yes does it send where the file was saved; it never sends web addresses, page titles or file contents, and it never reports private windows.';
const MEANS = `Connecting also chooses ${CHOICE}: Ori offers help with each download Chrome finishes, with no folder monitoring.`;
const THEN = 'Then come back to this page. The button that connects Chrome appears here.';
const ELSEWHERE = `If Ori is open in another browser, get a pairing code from ${WHERE}, and once Chrome is connected choose ${CHOICE} there yourself.`;

/** Whether the card offers Chrome: it can be paired now and is not connected. */
export const offers = status => !!status?.available && !status.connected;

/** Once Chrome is connected: which choice stands, by Ori's answers alone. */
export function chosenWords(status, mode) {
  if (status.wants || (mode === BROWSER && status.reachable))
    return `Chrome is connected, and ${CHOICE} is chosen: Ori offers help with each download Chrome finishes, with no folder monitoring. ${WHERE} changes it.`;
  if (mode === BROWSER)
    return `Chrome is connected and ${CHOICE} is chosen, but Ori can’t reach Downloads now, so it waits. ${WHERE} changes it.`;
  if (!HELP_MODES.some(([key]) => key === mode))
    return `Chrome is connected. ${WHERE} shows when Ori helps, and changes it.`;
  return `Chrome is connected. The choice is still ${named(mode)}. To get help with each download Chrome finishes, choose ${CHOICE} in ${WHERE}.`;
}

/**
 * What the view says and shows for a status. `ended` is why a code this page
 * saw waiting is gone, when Ori's status does not say. `connect` is Connect
 * Chrome, `load` the steps for the extension, `cancel` the way to withdraw a
 * code Connect Chrome did not open.
 */
export function offerWords(status, { here, opened, ended = '', mode } = {}) {
  if (!status) return { text: 'Checking Chrome…' };
  if (status.connected) return { done: true, text: chosenWords(status, mode) };
  if (!status.available)
    return {
      text: 'Ori can’t reach Downloads now. Check access to it on your Mac.',
      cancel: !!status.pairing
    };
  if (here === undefined) return { text: 'Checking Chrome…' };
  if (opened) return { text: 'Chrome isn’t connected yet.', connect: true };
  if (status.pairing)
    return {
      text: `A pairing is already waiting for Chrome.${here ? ' You can start a new one here instead.' : ''}`,
      connect: here,
      load: !here,
      cancel: true
    };
  const why = CODE_FAILED[status.failure] || ended;
  // Chrome may have used the code and been disconnected before Ori was asked,
  // so what was chosen is read from the choice, not from how the code went.
  const chosen =
    mode === BROWSER ? `, so ${CHOICE} waits for it` : mode ? ', and nothing was chosen' : '';
  return {
    text: why ? `${why} Chrome isn’t connected${chosen}.` : 'Chrome isn’t connected.',
    connect: here,
    load: !here
  };
}

function node(tag, text = '', className = '') {
  return Object.assign(document.createElement(tag), { textContent: text, className });
}

const trouble = error =>
  error.status ? error.message : 'Couldn’t reach Ori. Check that it is running.';
const shows = control => control.isConnected && !control.closest('[hidden]');

/**
 * The offer on Quick setup's card. `surface` is the card's own parts, with
 * `control(label, run)` making one of its buttons and `present()` bringing the
 * card into view. `offer(entry, back)` shows the hidden button `entry` while
 * there is something to offer; back() draws the card it is on again.
 */
export function chromeOffer(surface, { request = browserRequest, help = downloadsHelp } = {}) {
  const { card, title, status: line, choices, actions, access, control, present } = surface;
  const make = { node, button: (label, run) => control(label, run) };
  const folder = chromeFolder(make, request);
  const connect = connectChrome(make, connecting, draw, { label: CONNECT });
  const cancel = control('Cancel pairing', () => void withdraw());
  const later = control('Maybe later', () => leave());
  // Before a manager is hired neither Home nor the workspace opens it.
  const mailroom = control('Open Downloads mailroom', () => void visit());
  const load = node('div');
  load.append(folder.box, node('p', THEN), node('p', `${RELOAD} ${ELSEWHERE}`));
  const about = node('p', TELLS);
  const means = node('p', MEANS);
  const panel = node('div', '', 'everyday-chrome');
  panel.append(about, means, load, connect.said);

  // The button of the card drawn last, and the way back while the view is open.
  let entry = null;
  let leave = null;
  let answer;
  let mode;
  let link;
  let ended = '';
  let problem = '';
  let busy = false;
  let refused = false;
  let timer = 0;
  // A slower, older answer never replaces a newer one.
  let asked = 0;
  let answered = 0;

  const current = () => !card.hidden && !!(leave ? panel : entry)?.isConnected;

  function open(back) {
    ended = problem = '';
    connect.forget();
    leave = back;
    title.textContent = 'Connect Chrome to Downloads?';
    access.hidden = true;
    choices.replaceChildren(panel);
    actions.replaceChildren(connect.actions, cancel, mailroom, later);
    draw();
    present();
    void connect.check();
    void refresh();
  }

  function draw() {
    if (!leave || !current()) return;
    const held = document.activeElement;
    const inside = panel.contains(held) || actions.contains(held);
    const words = offerWords(answer, { ...connect.state(), ended, mode });
    const text = problem || words.text;
    if (line.textContent !== text) line.textContent = text;
    const heading = words.done ? 'Chrome and Downloads' : 'Connect Chrome to Downloads?';
    if (title.textContent !== heading) title.textContent = heading;
    about.hidden = means.hidden = !!words.done;
    load.hidden = !words.load;
    connect.said.hidden = !words.connect || !connect.said.textContent;
    connect.actions.hidden = !words.connect;
    cancel.hidden = !words.cancel;
    mailroom.hidden = !link || !(words.done || words.load);
    later.textContent = words.done ? 'Back to setup' : 'Maybe later';
    // The keyboard's place goes to what can be pressed next.
    if (inside && !shows(held))
      [...connect.actions.children, ...load.querySelectorAll('button'), cancel, later, mailroom]
        .find(shows)
        ?.focus({ preventScroll: true });
  }

  async function ask(path) {
    const run = ++asked;
    const turn = folder.turn();
    const next = await (path === '/pair'
      ? request(path, undefined, { choose_browser: true })
      : request(path));
    if (run < answered) return false;
    answered = run;
    folder.set(next.folder, turn);
    if (next.pairing || next.connected) ended = '';
    else if (answer?.pairing)
      ended = path === '/cancel' ? 'Pairing cancelled.' : 'The pairing ended.';
    answer = next;
    problem = '';
    connect.set(next);
    return true;
  }

  // Where When to help is, opened the way the Downloads notice opens it.
  async function visit() {
    const { workspace_id: workspaceId, directory_id: directory, slug, anchored } = link;
    const { openMailroom } = await import('./downloads-mailroom.js');
    openMailroom({
      workspaceId,
      link: directory,
      slug,
      anchored: anchored === true,
      backLabel: '← Back',
      opener: () => mailroom,
      openFiles: () => window.location.assign(workspaceRootURL(slug, { search: 'mode=files' }))
    });
  }

  // One request at a time, so an answer from before a press undoes nothing.
  async function alone(run) {
    while (busy) await new Promise(done => setTimeout(done, 50));
    busy = true;
    try {
      return await run();
    } finally {
      busy = false;
      schedule();
    }
  }

  function connecting(path) {
    return alone(async () => ((await ask(path)) ? answer : null));
  }

  async function withdraw() {
    if (busy) return;
    try {
      await alone(() => ask('/cancel'));
    } catch (error) {
      problem = trouble(error);
    }
    draw();
  }

  // The card offers Chrome only while Ori's last answer says it can.
  function show(offered) {
    const held = document.activeElement === entry;
    entry.hidden = !offered;
    if (held && entry.hidden) title.focus({ preventScroll: true });
  }

  async function refresh() {
    clearTimeout(timer);
    if (refused || !current()) return;
    if (!busy) {
      try {
        await ask('');
        // Which choice stands and where the Mailroom is; either can change under
        // the view. The notice's own questions follow the choice at once.
        if (leave) {
          const now = await help.refresh();
          mode = now?.mode;
          link = now?.links?.find(row => row.quick_setup) || now?.links?.[0];
        }
        show(offers(answer));
      } catch (error) {
        // Only a page on this Mac is answered. Do not keep asking from another.
        refused = error.status === 403;
        problem = trouble(error);
        show(false);
      }
      draw();
    }
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (refused || !current()) return;
    const delay = document.hidden ? 30000 : leave && answer?.pairing ? 2000 : 5000;
    timer = setTimeout(() => void refresh(), delay);
  }

  // Back on this page, perhaps from loading the extension or from its options.
  function returned() {
    if (document.hidden || !current()) return;
    if (leave) void look(3);
    void refresh();
  }

  // Chrome may still be loading an extension the person just reloaded.
  async function look(more) {
    if ((await connect.check()) || !more) return;
    await new Promise(done => setTimeout(done, 1500));
    if (leave && current() && !document.hidden) void look(more - 1);
  }

  document.addEventListener('visibilitychange', returned);
  window.addEventListener('focus', returned);
  return {
    offer(button, back) {
      entry = button;
      leave = null;
      button.addEventListener('click', () => open(back));
      void refresh();
    }
  };
}

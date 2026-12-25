import { onHome, pageKind, placeDraft } from './actions.js';

const $ = selector => document.querySelector(selector);
const say = text => {
  $('#message').textContent = text;
};
const buttons = document.querySelectorAll('button');
let tab, page, home;

async function display() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  page = pageKind(tab?.url);
  ({ home } = await chrome.storage.session.get('home'));
  const here = Boolean(page.home);
  const canImport = Boolean(home && page.maps);
  $('#connect').hidden = !here;
  $('#lists').hidden = !canImport;
  const place = canImport && placeDraft(tab.url);
  $('#place').hidden = !place;
  $('footer').hidden = !home;
  $('#destination').textContent = home?.origin || '';
  $('#title').textContent = here
    ? 'Connect Ori Home'
    : canImport
      ? place?.name || 'Your Google Maps lists'
      : home
        ? 'Open Google Maps'
        : 'Choose your Ori tab';
  $('#hint').textContent = here
    ? `Use ${page.home} to review places. Keep this tab open. Reloading it ends the connection.`
    : canImport
      ? place
        ? 'Review the name and Maps link in Ori before saving. Or bring over lists from Google Takeout.'
        : 'Choose a Google Takeout file in Ori. Review the lists before saving. This page stays private.'
      : home
        ? 'On Google Maps, click Ori again to bring over your lists.'
        : 'Open Ori Home on this computer, click the extension there and choose “Use this Ori tab”.';
}

async function current() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  return active && active.id === tab.id && active.url === tab.url && !active.incognito;
}

async function connect() {
  if (!page.home || !(await current())) return say('Reopen Ori on the tab you want to use.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: onHome,
    args: [page.home, 'connect']
  });
  if (result?.result !== 'ready' || !result.documentId || result.frameId !== 0) {
    return say('Open Ori Home and wait for it to finish loading.');
  }
  await chrome.storage.session.set({
    home: { origin: page.home, tabId: tab.id, documentId: result.documentId }
  });
  await display();
  say('Connected. Click Ori on Google Maps to get started.');
}

async function send(action) {
  if (!home || !page.maps || !(await current())) return say('Click Ori again on the Maps tab.');
  const check = (await chrome.storage.session.get('home')).home;
  if (!check || check.documentId !== home.documentId)
    return say('Your Ori tab changed. Reopen this popup.');
  const draft = action === 'place' ? placeDraft(tab.url) : null;
  if (action === 'place' && !draft) return say('Open one place in Google Maps first.');
  let result;
  try {
    [result] = await chrome.scripting.executeScript({
      target: { tabId: home.tabId, documentIds: [home.documentId] },
      func: onHome,
      args: [home.origin, action, draft]
    });
  } catch {
    // Chrome revokes the grant on navigation. Never try another tab.
  }
  if (!result || result.result === 'stale') {
    await disconnect();
    return say('That Ori tab is no longer available. Connect again on Ori Home.');
  }
  if (result.result === 'draft')
    return say('You have a draft in Save to Ori. Save or cancel it first.');
  if (result.result !== 'opened') return say('Finish the open dialog in Ori, then try again.');
  const target = await chrome.tabs.update(home.tabId, { active: true });
  if (target.windowId !== tab.windowId)
    await chrome.windows.update(target.windowId, { focused: true });
  window.close();
}

async function disconnect() {
  await chrome.storage.session.remove('home');
  await display();
  say('Disconnected.');
}

function bind(id, run) {
  $(id).addEventListener('click', async () => {
    buttons.forEach(button => (button.disabled = true));
    say('');
    try {
      await run();
    } catch {
      say('Couldn’t reach that tab. Open Ori Home and try again.');
    } finally {
      buttons.forEach(button => (button.disabled = false));
    }
  });
}

bind('#forget', disconnect);
bind('#connect', connect);
bind('#place', () => send('place'));
bind('#lists', () => send('lists'));
display().catch(() => say('Open a regular Chrome window to use Ori.'));

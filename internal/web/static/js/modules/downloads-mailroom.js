import { openInbox } from './downloads-inbox.js';
import { downloadsAnswer, readDownloads } from './downloads-answer.js';
import { loadLinkedPage } from './home-tree-sources.js';
import { workspaceRootURL } from './workspace-routes.js';

export function mailroomSign(answer) {
  if (answer === undefined) return 'Checking…';
  if (!answer) return 'Unavailable';
  if (!answer.count && !answer.partial) return answer.reviewed ? 'No new files' : 'No loose files';
  return answer.heading;
}

export function mailroomStation(answer, anchored) {
  const sign = mailroomSign(answer);
  const kind = anchored ? 'Downloads workspace' : 'Linked Downloads';
  return {
    sign,
    value: `${kind} · ${sign}`,
    description: 'Open mailroom',
    tone: answer === undefined ? 'loading' : !answer ? 'degraded' : answer.count ? 'attention' : ''
  };
}

// The sorting desk is decorative. The status and actions are ordinary text
// and buttons even when all motion is disabled.
const desk = `<svg class="dm-desk" viewBox="0 0 700 300" aria-hidden="true" focusable="false">
  <defs>
    <pattern id="dm-brick" width="72" height="40" patternUnits="userSpaceOnUse"><path d="M0 0H72M0 20H72M12 0V20M48 20V40" stroke="#d8a877" fill="none" opacity=".42"/></pattern>
    <pattern id="dm-slots" width="46" height="38" patternUnits="userSpaceOnUse"><rect width="43" height="35" fill="#6f4231"/><path d="M4 27h35v5H4z" fill="#dfb081"/><path d="M9 22h28v5H9z" fill="#fff0c8"/></pattern>
    <linearGradient id="dm-sky" x1="0" x2="0" y2="1"><stop stop-color="#6db6bf"/><stop offset="1" stop-color="#f9dfaf"/></linearGradient>
    <g id="dm-parcel" stroke="#603824" stroke-width="3" stroke-linejoin="round">
      <rect width="63" height="46" rx="3" fill="#ce7739"/><path d="M0 9h63v37H0z" fill="#eaa052"/>
      <path fill="#ffe6a0" stroke="none" d="M25 1h13v22l-6-4-7 4zM6 27h16v11H6z"/><path d="M46 38h11M46 33h11" stroke-width="2"/>
    </g>
    <g id="dm-window">
      <path d="M0 175V62a62 62 0 0 1 124 0v113Z" fill="url(#dm-sky)" stroke="#613f36" stroke-width="10"/>
      <circle cx="89" cy="46" r="20" fill="#ffeda5"/>
      <path d="M0 125l33-38 36 35 29-23 26 17v59H0" fill="#6d9993"/>
      <path d="M0 145l25-23 23 14 32-21 44 26v34H0" fill="#3a7371"/>
      <path d="M62 0v175M0 68h124M0 125h124M-12 175h148" stroke="#774635" stroke-width="8"/>
    </g>
  </defs>
  <path fill="#f2cf99" d="M0 0h700v300H0z"/><path fill="url(#dm-brick)" d="M0 0h700v300H0z"/>
  <path fill="#386565" d="M0 172h700v128H0z"/><path d="M0 172h700M0 231h700" stroke="#274947" stroke-width="8"/>
  <path d="M0 235h700v65H0z" fill="#c08959"/><path d="M0 266h700M110 235l-60 65m175-65-35 65m160-65v65m125-65 35 65m80-65 60 65" stroke="#a56b49" stroke-width="3"/>
  <use href="#dm-window" x="41" y="15"/>
  <g stroke="#56392a" stroke-width="5"><rect x="481" y="33" width="195" height="166" rx="4" fill="#bd7648"/>
  <path fill="url(#dm-slots)" d="M488 40h181v151H488z" stroke="none" />
  <path fill="#e29c57" d="M471 25h215v12H471zM471 194h215v12H471z"/></g>
  <path d="M0 4h700M215 0v230M438 0v230" stroke="#805236" stroke-width="12"/>
  <path d="M325 0v28" stroke="#543d33" stroke-width="4"/><circle cx="325" cy="46" r="13" fill="#fff5b9"/>
  <path d="M283 45q42-54 84 0Z" stroke="#253d43" stroke-width="3" fill="#2b7676"/>
  <path d="M307 48h36l105 162H202Z" fill="#fff8c3" opacity=".33"/>
  <ellipse fill="#56311d" opacity=".28" cx="330" cy="266" rx="221" ry="23"/>
  <g class="dm-pip" stroke="#243d46" stroke-width="4" stroke-linejoin="round">
    <path fill="#28788a" d="M261 205q-7-58 15-87 32-40 82-15 37 19 25 101Z"/>
    <path fill="#fff4d7" d="M275 205q-4-36 27-54c-26-41 21-60 34-28 16-29 53-1 28 29q21 17 12 53" stroke="none"/>
    <path d="M269 109q22-55 86-28l8 17 20 6q-16 9-62 1l-52 9Z" fill="#206469"/>
    <rect x="319" y="82" width="21" height="14" rx="2" fill="#ffe09a" stroke-width="2"/>
    <path d="m319 83 10 8 11-8" fill="none" stroke-width="2"/>
    <path d="M317 130v6m36-6v6" stroke-width="7" stroke-linecap="round"/>
    <path d="m325 145 12-5 14 5-14 9z" fill="#f9ac44" stroke-width="2"/>
    <path fill="#398f97" d="M268 158q-30 36 35 37 14-12-6-23"/>
    <path fill="#fff4d7" d="m303 177 58-8 4 35-58 8z" stroke-width="3"/>
    <path d="m303 177 34 15 24-23" fill="none" stroke-width="2"/>
  </g>
  <g stroke="#583526" stroke-width="4"><rect x="173" y="204" width="322" height="62" fill="#975537"/><rect x="161" y="201" width="346" height="14" rx="3" fill="#df9856"/>
  <rect x="288" y="225" width="88" height="30" rx="5" fill="#ffda85"/>
  <path d="M187 225h84v30h-84zm206 0h85v30h-85z" fill="#af7043"/><path d="M216 239h23m186 0h23" stroke="#f7ce82"/></g>
  <text x="332" y="246" text-anchor="middle" fill="#563526" font-size="18" font-weight="bold" letter-spacing="3">PIP</text>
  <path d="M0 199h148v23H0" fill="#426262" stroke="#21393b" stroke-width="5"/>
  <path d="M0 209h143" stroke="#9bb8ac" stroke-width="6" stroke-dasharray="8 9"/>
  <g class="dm-incoming"><use href="#dm-parcel" x="82" y="152"/></g>
  <use href="#dm-parcel" x="538" y="205"/><use href="#dm-parcel" x="573" y="223"/><use href="#dm-parcel" x="562" y="176"/>
</svg>`;

export function openMailroom({
  workspaceId,
  link,
  slug,
  anchored,
  opener,
  openFiles,
  report,
  answers,
  onChange,
  onOverviewReturn
}) {
  if (document.querySelector('dialog.dm-room[open]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'dm-room';
  dialog.setAttribute('aria-label', 'Downloads mailroom');
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  let generation = 0;
  function leave(action) {
    dialog.close();
    dialog.remove();
    generation++;
    const trigger = opener?.();
    if (action) action(trigger);
    else {
      trigger?.focus({ preventScroll: true });
      onOverviewReturn?.();
    }
  }
  function room() {
    dialog.oncancel = e => {
      e.preventDefault();
      leave();
    };
    const version = ++generation;
    dialog.innerHTML = `<header><button data-exit>← Back to map</button><small>${anchored ? 'Downloads workspace' : 'Linked folder'}</small><button data-files>All files ↗</button></header>
      <section class="dm-hero"><div class="dm-fascia">Downloads</div>${desk}</section>
      <section class="dm-summary"><div role="status"><small>Mailroom</small><h2>Checking…</h2><p></p></div>
      <button data-inbox class="dm-primary" disabled>Open inbox →</button></section>
      <footer><button data-refresh>Refresh</button>${report ? '<button data-report>View report</button>' : ''}</footer>`;
    find('[data-exit]').onclick = () => leave();
    find('[data-files]').onclick = () => leave(openFiles);
    if (report) find('[data-report]').onclick = () => leave(report);
    find('[data-refresh]').onclick = room;
    if (dialog.open) find('[data-exit]').focus();
    const reading = loadLinkedPage(
      { workspaceId, meta: { dirId: link, path: '' } },
      { asking: true }
    );
    answers?.fromFiles(link, reading);
    reading
      .then(page => {
        if (!dialog.open || version !== generation) return;
        const answer = downloadsAnswer(page);
        onChange?.(answer);
        find('h2').textContent = mailroomSign(answer);
        find('p').textContent = answer.partial
          ? 'Only part of this folder could be listed.'
          : answer.count
            ? answer.reviewed
              ? 'Since your last review'
              : 'Ready for a first review'
            : 'The sorting desk is clear.';
        if (answer.reviewed && answer.count) find('.dm-desk').classList.add('dm-arrival');
        const inbox = find('[data-inbox]');
        inbox.disabled = false;
        inbox.onclick = () =>
          openInbox({
            dialog,
            workspaceId,
            slug,
            anchored,
            link,
            room,
            files: () => leave(openFiles),
            answers,
            onChange
          });
      })
      .catch(() => {
        if (!dialog.open || version !== generation) return;
        onChange?.(null);
        find('h2').textContent = 'Downloads unavailable';
        find('p').textContent = 'Check access on your Mac or relink the folder in Files.';
      });
  }
  if (onOverviewReturn) {
    dialog.showModal();
    openInbox({
      dialog,
      workspaceId,
      slug,
      anchored,
      link,
      room: () => leave(),
      backLabel: '← Overview',
      files: () => leave(openFiles),
      answers,
      onChange
    });
  } else {
    room();
    dialog.showModal();
  }
}

// Home and group maps keep their normal selection and camera. Only a
// host-verified anchor has this door. Other links live in the workspace.
export function bindMailroomTile(tile, ws, signal) {
  const link = ws.downloads_directory_id;
  const slot = tile.querySelector('[data-mailroom]');
  if (!slot || !link || signal.aborted) return;
  const opener = () => document.querySelector(`.ws-map-tile[data-ws-id="${CSS.escape(ws.id)}"]`);
  let revision = 0;
  const paint = answer => {
    if (signal.aborted) return;
    slot.textContent = mailroomSign(answer);
    slot.title = 'Open Downloads mailroom (M)';
    tile.setAttribute('aria-keyshortcuts', 'M');
    tile.setAttribute('aria-description', slot.textContent);
  };
  const refresh = async () => {
    if (document.hidden || signal.aborted) return;
    const run = ++revision;
    const answer = await readDownloads(ws.id, link).catch(() => null);
    if (revision === run) paint(answer);
  };
  function open() {
    openMailroom({
      workspaceId: ws.id,
      link,
      slug: ws.folder_slug,
      anchored: true,
      opener,
      openFiles: () =>
        window.location.assign(workspaceRootURL(ws.folder_slug, { search: 'mode=files' })),
      onChange: answer => {
        revision++;
        paint(answer);
      }
    });
  }
  slot.addEventListener(
    'click',
    e => {
      e.stopPropagation();
      open();
    },
    { signal }
  );
  tile.addEventListener(
    'keydown',
    e => {
      if (e.key?.toLowerCase() === 'm' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        open();
      }
    },
    { signal }
  );
  void refresh();
  const timer = setInterval(refresh, 30000);
  window.addEventListener('focus', refresh, { signal });
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}

// The workspace's lead as the Mailroom shows it: on the notice, behind the
// counter and on the file card, from one answer and one portrait renderer.

/** Draws the lead's own face, not a name looked up in the global roster. */
export function inboxPortrait(host, setup, win = window, size = 54) {
  const { lead, appearance } = setup;
  host.textContent = Array.from(lead)[0]?.toUpperCase() || '';
  if (!win.AgentAvatar?.markup) return;
  const catalog = win.CharacterCatalog;
  const id = appearance?.mode === 'character' && appearance.character?.catalog_id;
  const paint = () => {
    const character = id ? catalog?.get(id) : null;
    host.innerHTML = win.AgentAvatar.markup(
      { name: lead, source: setup.workspace_copy ? 'workspace' : 'user', appearance, character },
      { size, workspaceId: setup.appearance_workspace_id }
    );
  };
  if (id && catalog && !catalog.get(id)) void catalog.load().then(paint);
  else paint();
}

/** The lead of one workspace: null for nobody, undefined while not known. */
export function leadOf(status, workspaceId) {
  if (!status?.available) return undefined;
  const link = status.links?.find(item => item.workspace_id === workspaceId);
  return link ? link.lead || null : undefined;
}

// The counter is drawn in two layers so any portrait can stand between them:
// a character, an uploaded picture or initials. All of it is decoration. The
// name is also ordinary text beside it, and works with motion off.
const defs = `<defs>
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
  </defs>`;
const room = `<svg class="dm-desk" viewBox="0 0 700 300" aria-hidden="true" focusable="false">
  ${defs}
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
  <use class="dm-unstaffed" href="#dm-parcel" transform="translate(288 139) scale(1.4)"/>
</svg>`;
const counter = `<svg class="dm-desk dm-counter" viewBox="0 0 700 300" aria-hidden="true" focusable="false">
  <g stroke="#583526" stroke-width="4"><rect x="173" y="204" width="322" height="62" fill="#975537"/><rect x="161" y="201" width="346" height="14" rx="3" fill="#df9856"/>
  <rect x="225" y="223" width="218" height="34" rx="5" fill="#ffda85"/>
  <path d="M185 227h28v24h-28zm271 0h28v24h-28z" fill="#af7043"/><path d="M193 239h12m259 0h12" stroke="#f7ce82"/></g>
  <path d="M0 199h148v23H0" fill="#426262" stroke="#21393b" stroke-width="5"/>
  <path d="M0 209h143" stroke="#9bb8ac" stroke-width="6" stroke-dasharray="8 9"/>
  <g class="dm-incoming"><use href="#dm-parcel" x="82" y="152"/></g>
  <use href="#dm-parcel" x="538" y="205"/><use href="#dm-parcel" x="573" y="223"/><use href="#dm-parcel" x="562" y="176"/>
</svg>`;

/** The sorting desk with whoever the workspace's lead is behind it. */
export function sortingDesk(doc = document, win = window) {
  const scene = doc.createElement('div');
  scene.className = 'dm-hero';
  scene.setAttribute('aria-hidden', 'true');
  scene.innerHTML = `${room}<div class="dm-agent"></div>${counter}<span class="dm-plate"></span>`;
  const agent = scene.querySelector('.dm-agent');
  const plate = scene.querySelector('.dm-plate');
  let drawn;
  return {
    scene,
    /** undefined leaves the desk blank until the lead is known. */
    staff(lead) {
      const key = JSON.stringify(lead);
      if (lead === undefined || key === drawn) return;
      drawn = key;
      scene.classList.toggle('is-unstaffed', !lead);
      plate.textContent = lead ? lead.lead : 'Inbox';
      agent.replaceChildren();
      if (lead) {
        const face = doc.createElement('span');
        agent.append(face);
        inboxPortrait(face, lead, win, 88);
      }
    },
    arrival(active) {
      scene.classList.toggle('dm-arrival', active);
    }
  };
}

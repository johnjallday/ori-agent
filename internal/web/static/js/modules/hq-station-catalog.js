// These are buildings, not integrations. Nothing in the catalog reads a mailbox,
// a calendar or a note. Earned workspace/plugin stations have their own owners.
const catalog = [
  ['calendar-ops', 'Calendar', 'See what’s coming up.', 'calendar-check'],
  ['contacts', 'Contacts', 'Keep in touch with the people you talk to.', 'people'],
  ['daily-brief', 'Daily Brief', 'Catch up on your day.', 'newspaper'],
  ['email', 'Email', 'Review mail that needs a reply.', 'envelope'],
  ['memory', 'Memory', 'Review what your workspace remembers.', 'journal-bookmark'],
  ['watchtower', 'Watchtower', 'See what needs attention across workspaces.', 'binoculars']
];
const optional = new Set(catalog.map(([key]) => key));

// Only creation stamps the list. No list means an older HQ: retain its full
// registry. A failed status read or missing map position never changes the list.
export function builtHQStations(workspace) {
  const list = workspace?.shared_data?.hq_built_stations;
  return Array.isArray(list) ? list : null;
}

// The build receipt's Explore link opens the grounds. Keep old receipts and
// named destinations (such as the guided Overview return) on their own paths.
export function hqExploreRoute(workspace) {
  const slug = String(workspace?.folder_slug || '').trim();
  if (!slug) return '';
  return `/workspaces/${encodeURIComponent(slug)}?mode=${builtHQStations(workspace) === null ? 'details' : 'map'}`;
}

export function visibleHQStations(registry, built) {
  return built === null
    ? registry
    : registry.filter(({ key }) => !optional.has(key) || built.includes(key));
}

export async function buildHQStation(owner, id, station) {
  const current = () => owner.isPersonalHQ() && owner.workspaceId() === id;
  if (!current() || !optional.has(station)) throw Error('Personal HQ changed. Reopen the catalog.');
  const response = await fetch('/api/personal-hq/stations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace_id: id, station })
  });
  if (!response.ok)
    throw Error(
      response.status === 409
        ? 'Personal HQ changed. Reload before building.'
        : 'Could not confirm the build. Try again.'
    );
  const { built_stations: built } = await response.json();
  if (!current()) return;
  if (!Array.isArray(built) || !built.includes(station))
    throw Error('The station list changed. Reload to check your HQ.');
  owner.page.workspace.shared_data.hq_built_stations = built;
  owner.render();
}

export function openStationCatalog(owner) {
  if (!owner.isPersonalHQ()) return;
  const id = owner.workspaceId();
  const built = builtHQStations(owner.page.workspace);
  const dialog = document.createElement('dialog');
  dialog.className = 'ws-hq-catalog';
  dialog.setAttribute('aria-labelledby', 'hq-catalog-title');
  const rows = catalog.map(([key, name, purpose, icon]) => {
    const present = built === null || built.includes(key);
    return `<label class="ws-hq-catalog-row"><i class="bi bi-${icon}" aria-hidden="true"></i><span><strong>${name}</strong><small id="station-purpose-${key}">${purpose}</small></span>${present ? '<small>Built</small>' : `<input type="radio" name="station" value="${key}" aria-label="${name}" aria-describedby="station-purpose-${key}">`}</label>`;
  });
  const hint = catalog.every(([key]) => built === null || built.includes(key))
    ? 'Your HQ has every station. Open a building on the map to use it or set up a connection.'
    : 'Choose what you want to do here. Building a station doesn’t connect an account.';
  dialog.innerHTML = `<form method="dialog"><small>Personal HQ</small><h2 id="hq-catalog-title">Add a station</h2><p>${hint}</p><div class="ws-hq-catalog-list">${rows.join('')}</div><p role="status"></p><footer><button type="button" data-cancel class="modern-btn modern-btn-secondary">Cancel</button><button type="submit" disabled class="modern-btn modern-btn-primary">Build station</button></footer></form>`;
  const form = dialog.querySelector('form');
  const cancel = form.querySelector('[data-cancel]');
  const submit = form.querySelector('[type="submit"]');
  let pending = false;
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => {
    if (pending) event.preventDefault();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  });
  const selected = () => form.querySelector('input:checked')?.value;
  form.onchange = () => {
    submit.disabled = pending || !selected();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const key = selected();
    if (pending || !optional.has(key)) return;
    pending = true;
    const controls = form.querySelectorAll('input, button');
    controls.forEach(control => {
      control.disabled = true;
    });
    const status = form.querySelector('[role="status"]');
    status.textContent = 'Building station…';
    try {
      await buildHQStation(owner, id, key);
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
      controls.forEach(control => {
        control.disabled = false;
      });
      submit.focus();
    } finally {
      pending = false;
    }
  };
  dialog.addEventListener('close', () => {
    dialog.remove();
    owner.container?.querySelector('[data-hq-add-station]')?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
}

// These are buildings, not integrations. Nothing in the catalog reads a mailbox,
// a calendar or a note. Earned workspace/plugin stations have their own owners.
const catalog = [
  ['calendar-ops', 'Calendar', 'See what’s coming up.', 'calendar-check'],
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

export function visibleHQStations(registry, built) {
  return built === null
    ? registry
    : registry.filter(({ key }) => !optional.has(key) || built.includes(key));
}

export function openStationCatalog(owner) {
  if (!owner.isPersonalHQ()) return;
  const built = builtHQStations(owner.page.workspace);
  const dialog = document.createElement('dialog');
  dialog.className = 'ws-hq-catalog';
  dialog.setAttribute('aria-labelledby', 'hq-catalog-title');
  const rows = catalog.map(([key, name, purpose, icon]) => {
    const present = built === null || built.includes(key);
    return `<label class="ws-hq-catalog-row"><i class="bi bi-${icon}" aria-hidden="true"></i><span><strong>${name}</strong><small>${purpose}</small></span>${present ? '<small>Built</small>' : `<input type="radio" name="station" value="${key}" aria-label="${name}">`}</label>`;
  });
  dialog.innerHTML = `<form method="dialog"><small>Personal HQ</small><h2 id="hq-catalog-title">Add a station</h2><p>Choose what you want to do here. Building a station doesn’t connect an account.</p><div class="ws-hq-catalog-list">${rows.join('')}</div><footer><button class="modern-btn modern-btn-secondary">Cancel</button></footer></form>`;
  dialog.addEventListener('close', () => {
    dialog.remove();
    owner.container?.querySelector('[data-hq-add-station]')?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
}

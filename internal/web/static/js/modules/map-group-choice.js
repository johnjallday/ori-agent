// Where the songs a review puts on the Map will sit, and the picture of it.
//
// Only server-offered destinations common to every selected song are choices
// (each song's `map_groups`, the same values the press sends as `map_choice`),
// so the picture can never show a place the press will not use. Section labels
// and manager prose are display data, never workspace identity.
export function placementChoices(items, proposals) {
  const sections = new Map();
  for (const item of items) {
    // Placement follows the source of the reviewed file, which can differ
    // from a shelf heading when a project has more than one observation.
    const id = item.mapGroups?.find(g => g.section)?.section || item.section?.id || item.id;
    if (!sections.has(id)) sections.set(id, []);
    sections.get(id).push(item);
  }
  const result = [];
  for (const [id, songs] of sections) {
    const options = (songs[0].mapGroups || []).filter(
      option =>
        (!option.new || songs.length > 1) &&
        songs.every(song => song.mapGroups?.some(g => g.key === option.key))
    );
    if (!options.length) {
      // Different covering workspaces inside a shelf section still deserve
      // individual choices; an empty intersection must not hide them.
      if (songs.length > 1)
        for (const song of songs)
          for (const one of placementChoices([song], null)) result.push({ ...one, id: song.id });
      continue;
    }
    const match = options.find(
      option =>
        option.match &&
        songs.every(song => song.mapGroups.some(g => g.key === option.key && g.match))
    );
    const advice =
      match &&
      songs.length > 1 &&
      proposals?.rows?.find(
        row =>
          row.status === 'ready' &&
          row.proposal?.kind === 'project_review' &&
          row.proposal.group_advice?.section === id &&
          row.proposal.group_advice.reason &&
          row.proposal.agent_name
      )?.proposal;
    result.push({ id, songs, options, match, advice });
  }
  return result;
}

/** A value made safe inside a quoted attribute selector. Pure. */
export function cssEscape(value) {
  const text = String(value ?? '');
  if (typeof globalThis.CSS?.escape === 'function') return globalThis.CSS.escape(text);
  return text.replace(/["\\]/g, '\\$&');
}

export function placementReason(match, advice) {
  return advice
    ? `${advice.agent_name} suggests ${match.label}: ${advice.group_advice.reason}`
    : `Group by folder: ${match.label} matches the source folder.`;
}

/**
 * The group a folder's songs go into when the review is grouped by folder: the
 * one that matches their own folder (a new group named after it, or the group
 * that already exists for it). "Turn workspace into group" and any other group
 * stay explicit choices, and placementChoices offers a new group only to a
 * folder that brings two or more songs. 'home' when there is none. Pure.
 */
export function groupedTarget(group) {
  const own = (group?.options || []).find(
    option =>
      option.match &&
      !option.promote &&
      group.songs.every(song => song.mapGroups?.some(g => g.key === option.key && g.match))
  );
  return own ? own.key : 'home';
}

/**
 * The starting choice for every folder: grouped by folder ('folder', the
 * review's default) or all directly in the Base ('flat'). Pure.
 */
export function defaultPlacement(groups, mode = 'folder') {
  return new Map(
    (Array.isArray(groups) ? groups : []).map(group => [
      group.id,
      mode === 'folder' ? groupedTarget(group) : 'home'
    ])
  );
}

/** Which way the two-way switch reads: 'folder', 'flat' or 'mixed'. Pure. */
export function placementMode(groups, choices) {
  const list = (Array.isArray(groups) ? groups : []).filter(g => groupedTarget(g) !== 'home');
  if (!list.length) return 'flat';
  const at = target => list.every(g => (choices.get(g.id) || 'home') === target(g));
  if (at(groupedTarget)) return 'folder';
  if (at(() => 'home')) return 'flat';
  return 'mixed';
}

function plural(n, one, many) {
  return n === 1 ? one : many;
}

function listNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The Map as the press will leave it: each song a building, in the district of
 * the group chosen for its folder, or directly in the Base. Built only from the
 * chosen option of each folder (the value the press sends). Pure.
 *
 * Returns { districts: [{ key, label, location, state: 'new'|'existing'|
 * 'promote', songs }], loose: [songs], line, spoken }.
 */
export function placementPicture(take, groups, choices, { homeName = 'this Base' } = {}) {
  const songs = Array.isArray(take) ? take : [];
  const where = new Map();
  for (const group of Array.isArray(groups) ? groups : []) {
    const key = choices.get(group.id) || 'home';
    const option = group.options.find(o => o.key === key);
    if (!option) continue;
    for (const song of group.songs) where.set(song.id, option);
  }
  const districts = new Map();
  const loose = [];
  for (const song of songs) {
    const option = where.get(song.id);
    if (!option) {
      loose.push(song);
      continue;
    }
    if (!districts.has(option.key))
      districts.set(option.key, {
        key: option.key,
        label: option.label,
        location: option.location || '',
        state: option.promote ? 'promote' : option.new ? 'new' : 'existing',
        songs: []
      });
    districts.get(option.key).songs.push(song);
  }
  // Drawn as the Map reads, by name (Album-1 before Album-10), never in the
  // order the songs were last saved.
  const byName = (a, b) =>
    String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
  const list = [...districts.values()]
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    .map(district => ({ ...district, songs: district.songs.slice().sort(byName) }));
  loose.sort(byName);
  const line = pictureLine(list, loose, songs.length, homeName);
  return { districts: list, loose, line, spoken: `${homeName}, Base. ${line}` };
}

function pictureLine(districts, loose, total, homeName) {
  const named = state => districts.filter(d => d.state === state).map(d => d.label);
  const parts = [];
  const made = named('new');
  if (made.length)
    parts.push(
      made.length === 1
        ? `${made[0]} becomes a group, named after its folder.`
        : `${listNames(made)} become groups, named after their folders.`
    );
  const kept = named('existing');
  if (kept.length)
    parts.push(
      `${listNames(kept)} ${plural(kept.length, 'is a group', 'are groups')} already on the Map; ${plural(kept.length, 'its', 'their')} songs go into ${plural(kept.length, 'it', 'them')}.`
    );
  const turned = named('promote');
  if (turned.length)
    parts.push(
      `${listNames(turned)} ${plural(turned.length, 'turns', 'turn')} from a workspace into a group.`
    );
  if (!districts.length) {
    parts.push(
      total === 1 ? `It sits directly in ${homeName}.` : `All ${total} sit directly in ${homeName}.`
    );
  } else if (loose.length) {
    parts.push(
      `The other ${loose.length} ${plural(loose.length, 'sits', 'sit')} directly in ${homeName}.`
    );
  }
  return parts.join(' ');
}

// The most buildings a district draws; the rest are counted, never dropped.
export const PICTURE_TILES = 12;

/** The buildings a district draws and how many it only counts. Pure. */
export function pictureTiles(songs, limit = PICTURE_TILES) {
  const list = Array.isArray(songs) ? songs : [];
  return { shown: list.slice(0, limit), more: Math.max(0, list.length - limit) };
}

// One song's workspace, drawn as the Map draws a tile: an isometric block.
// Static markup; names are always set as text, never into this string.
const BUILDING_SVG =
  '<svg viewBox="0 0 48 40" aria-hidden="true" focusable="false">' +
  '<path class="is-top" d="M24 3 45 13.5 24 24 3 13.5z"/>' +
  '<path class="is-left" d="M3 13.5V27l21 10.5V24z"/>' +
  '<path class="is-right" d="M45 13.5V27L24 37.5V24z"/>' +
  '<path class="is-edge" d="M24 3 45 13.5 24 24 3 13.5z M3 13.5V27l21 10.5V24 M45 13.5V27L24 37.5"/>' +
  '</svg>';

const P = 'ws-map-library-picture';

function building(doc, el, song, staffFace) {
  const tile = el(doc, 'span', `${P}-tile`);
  const block = el(doc, 'span', `${P}-bld`);
  block.innerHTML = BUILDING_SVG;
  tile.append(block);
  if (staffFace) {
    const mate = el(doc, 'span', `${P}-mate`);
    mate.setAttribute('aria-hidden', 'true');
    mate.innerHTML = staffFace;
    tile.append(mate);
  }
  const name = el(doc, 'span', `${P}-name`, song.name);
  name.title = song.name;
  tile.append(name);
  return tile;
}

function tiles(doc, el, songs, staff) {
  const row = el(doc, 'div', `${P}-tiles`);
  const { shown, more } = pictureTiles(songs);
  // Each song may get a different team's assistant (plain-song-team).
  const faceOf = song =>
    typeof staff?.badgeFor === 'function' ? staff.badgeFor(song) : staff?.badge || '';
  for (const song of shown) row.append(building(doc, el, song, faceOf(song)));
  if (more) row.append(el(doc, 'span', `${P}-more`, `+${more} more`));
  return row;
}

const DISTRICT_STATE = { new: 'new group', existing: 'on the Map', promote: 'becomes a group' };

/**
 * The picture: the Base as a district, each chosen group a district inside it,
 * each song a building. `staff` ({ name, face }) draws the assistant in the
 * Base's crew and on each building; with `crew` ([{ name, face }]) several
 * assistants stand in the crew, `badgeFor(song)` is each building's face and
 * `spoken` says who is on which. Decorative: its words are in the line under
 * it and in its label.
 */
export function renderPlacementPicture(
  doc,
  el,
  picture,
  { homeName = 'this Base', staff = null } = {}
) {
  const map = el(doc, 'div', P);
  map.setAttribute('role', 'img');
  const spoken = staff ? staff.spoken || ` ${staff.name} is on each one.` : '';
  map.setAttribute('aria-label', `${picture.spoken}${spoken}`);
  map.setAttribute('data-map-picture', '');
  const base = el(doc, 'div', `${P}-district is-base`);
  const tag = el(doc, 'span', `${P}-tag`);
  tag.append(el(doc, 'span', null, homeName), el(doc, 'em', null, 'Base'));
  base.append(tag);
  if (staff) {
    const crew = el(doc, 'div', `${P}-crew`);
    for (const member of staff.crew || [{ name: staff.name, face: staff.face }]) {
      const face = el(doc, 'span', `${P}-face`);
      face.setAttribute('aria-hidden', 'true');
      face.innerHTML = member.face || '';
      crew.append(face, el(doc, 'span', null, member.name));
    }
    base.append(crew);
  }
  picture.districts.forEach((district, index) => {
    const box = el(doc, 'div', `${P}-district is-group is-tone-${index % 4}`);
    box.setAttribute('data-map-district', district.label);
    const label = el(doc, 'span', `${P}-tag`);
    label.append(
      el(
        doc,
        'span',
        null,
        district.location ? `${district.label} (/${district.location})` : district.label
      ),
      el(doc, 'em', null, `${district.songs.length} · ${DISTRICT_STATE[district.state]}`)
    );
    box.append(label, tiles(doc, el, district.songs, staff));
    base.append(box);
  });
  if (picture.loose.length) base.append(tiles(doc, el, picture.loose, staff));
  map.append(base);
  return map;
}

/**
 * The placement part of the review: the two-way switch, the picture and one
 * switch per folder that has a group of its own, plus the other explicit
 * places ("Turn workspace into group", another group) where the server offers
 * them. The caller owns `choices`; this never posts, hires or moves anything.
 * onChange() is called after any choice changes; the caller redraws.
 */
export function renderPlacementReview(
  doc,
  el,
  {
    take,
    groups,
    choices,
    homeName = 'this Base',
    staff = null,
    noun = { one: 'project', many: 'projects' },
    onChange = () => {}
  }
) {
  const box = el(doc, 'section', 'ws-map-library-sheet-staffing ws-map-library-placement');
  box.setAttribute('data-sheet-placement', '');
  const groupable = groups.filter(group => groupedTarget(group) !== 'home');
  const mode = placementMode(groups, choices);
  if (groupable.length) {
    box.append(el(doc, 'strong', null, 'How should they sit on the Map?'));
    const seg = el(doc, 'div', `${P}-seg`);
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'How they sit on the Map');
    for (const [value, label] of [
      ['folder', 'Grouped by folder'],
      ['flat', `All directly in ${homeName}`]
    ]) {
      const button = el(doc, 'button', `${P}-seg-option`, label);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(mode === value));
      button.setAttribute('data-placement-mode', value);
      button.addEventListener('click', () => {
        for (const [id, key] of defaultPlacement(groups, value)) choices.set(id, key);
        onChange(`[data-placement-mode="${value}"]`);
      });
      seg.append(button);
    }
    box.append(seg);
  }
  const picture = placementPicture(take, groups, choices, { homeName });
  box.append(renderPlacementPicture(doc, el, picture, { homeName, staff }));
  const line = el(
    doc,
    'p',
    'ws-map-library-sheet-hint',
    `${picture.line} Each building is one new workspace; workspaces already on the Map stay where they are.`
  );
  line.setAttribute('aria-live', 'polite');
  box.append(line);
  // One row per folder, in the order the picture draws them.
  const label = group =>
    group.options.find(o => o.key === groupedTarget(group))?.label || group.songs[0]?.name || '';
  const rows = groups
    .slice()
    .sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  for (const group of rows) {
    const target = groupedTarget(group);
    const current = choices.get(group.id) || 'home';
    const extras = group.options.filter(option => option.key !== target);
    if (target === 'home' && !extras.length) continue;
    const row = el(doc, 'div', `${P}-folder`);
    const names = group.songs.map(s => s.name);
    const own = group.options.find(o => o.key === target);
    if (own) {
      const label = el(doc, 'label', `${P}-switch`);
      const box2 = el(doc, 'input');
      box2.type = 'checkbox';
      box2.checked = current === target;
      box2.setAttribute('role', 'switch');
      box2.setAttribute('data-placement-folder', group.id);
      box2.setAttribute(
        'aria-label',
        `${own.label}: ${group.songs.length} ${group.songs.length === 1 ? noun.one : noun.many} in a group`
      );
      box2.addEventListener('change', () => {
        choices.set(group.id, box2.checked ? target : 'home');
        onChange(`[data-placement-folder="${cssEscape(group.id)}"]`);
      });
      label.append(
        box2,
        el(
          doc,
          'span',
          null,
          `${own.label} · ${group.songs.length}: ${current === target ? (own.new ? 'a new group' : 'in its group') : current === 'home' ? `directly in ${homeName}` : 'elsewhere'}`
        )
      );
      row.append(label);
      if (group.match && group.advice) {
        const hint = el(
          doc,
          'p',
          'ws-map-library-sheet-hint',
          placementReason(group.match, group.advice)
        );
        hint.dataset.placementReason = group.id;
        hint.setAttribute('aria-live', 'polite');
        row.append(hint);
      }
    } else {
      row.append(el(doc, 'span', `${P}-folder-name`, listNames(names)));
    }
    if (extras.length) {
      const select = el(doc, 'select', `${P}-other`);
      select.setAttribute('aria-label', `Another place for ${listNames(names)}`);
      select.setAttribute('data-placement-other', group.id);
      const none = el(doc, 'option', null, own ? 'Or another place…' : `Directly in ${homeName}`);
      none.value = own ? '' : 'home';
      select.append(none);
      for (const option of extras) {
        const choice = el(
          doc,
          'option',
          null,
          `${option.promote ? 'Turn workspace into group' : option.new ? 'Create group' : 'Use group'}: ${option.label}${option.location ? ` (/${option.location})` : ''}`
        );
        choice.value = option.key;
        select.append(choice);
      }
      select.value = extras.some(o => o.key === current) ? current : none.value;
      select.addEventListener('change', () => {
        choices.set(group.id, select.value || (own && current !== target ? 'home' : current));
        onChange(`[data-placement-other="${cssEscape(group.id)}"]`);
      });
      row.append(select);
    }
    box.append(row);
  }
  return box;
}

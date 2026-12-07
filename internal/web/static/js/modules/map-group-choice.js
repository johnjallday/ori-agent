// Only server-offered destinations common to every selected song are choices.
// Section labels and manager prose are display data, never workspace identity.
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

export function placementReason(match, advice) {
  return advice
    ? `${advice.agent_name} suggests ${match.label}: ${advice.group_advice.reason}`
    : `Group by folder: ${match.label} matches the source folder.`;
}

// The caller owns the draft; this control never posts, hires, or moves a row.
export function renderMapPlacement(doc, el, groups, choices, homeName) {
  const box = el(doc, 'section', 'ws-map-library-sheet-staffing ws-map-library-placement');
  box.append(el(doc, 'strong', null, 'Where on the Map?'));
  for (const { id, songs, options, match, advice } of groups) {
    const label = el(doc, 'label');
    label.append(el(doc, 'span', null, songs.map(s => s.name).join(', ')));
    if (match) {
      const hint = el(doc, 'p', 'ws-map-library-sheet-hint', placementReason(match, advice));
      hint.dataset.placementReason = id;
      hint.setAttribute('aria-live', 'polite');
      box.append(hint);
    }
    const select = el(doc, 'select');
    const home = el(doc, 'option', null, `Keep directly in ${homeName}`);
    home.value = 'home';
    select.append(home);
    for (const group of options) {
      const option = el(
        doc,
        'option',
        null,
        `${group.promote ? 'Turn workspace into group' : group.new ? 'Create group' : 'Use group'}: ${group.label}${group.location ? ` (/${group.location})` : ''}${group.match && !advice ? ' (matches source folder)' : ''}`
      );
      option.value = group.key;
      select.append(option);
    }
    // New groups are always opt-in. Preserve existing folder placement when
    // there is a matching group; both it and the Home remain explicit choices.
    const initial = choices.get(id) || (match && !match.new ? match.key : 'home');
    select.value = options.some(o => o.key === initial) ? initial : 'home';
    choices.set(id, select.value);
    select.addEventListener('change', () => choices.set(id, select.value));
    label.append(select);
    box.append(label);
  }
  box.append(
    el(
      doc,
      'p',
      'ws-map-library-sheet-hint',
      'Only these new workspaces are placed. Music files and existing workspaces stay where they are.'
    )
  );
  return box;
}

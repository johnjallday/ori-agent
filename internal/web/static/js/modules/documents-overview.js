import { illustratedFolder } from './documents-folder-art.js';
import { canGroupNames, chooseNames, nameIcon } from './documents-names.js';

const many = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Keep evidence out of the persisted report and its suggestion IDs. A saved
// link or a prior refusal always wins over a new recommendation.
export function reportGroups(data, links) {
  const groups = (data.suggestions || []).map(g => ({
    ...g,
    options: [...g.folders],
    sources: []
  }));
  for (const source of links) {
    const match = group =>
      source.folders.some(name => (group.group?.folders || group.folders).includes(name));
    const group =
      groups.find(g => !g.group && match(g)) ||
      groups.find(
        g => g.group?.collection_id && g.group.action !== 'remove_collection' && match(g)
      );
    if (!group) continue;
    group.sources.push(source);
    for (const name of source.folders) {
      if (
        !group.options.includes(name) &&
        ['unmatched', 'pending'].includes(data.ungrouped_status?.[name])
      )
        group.options.push(name);
    }
  }
  return groups;
}

export function overviewLead(data, groups) {
  if (!groups.length) return data.overview || data.observation;
  const included = new Set(groups.flatMap(g => (g.group ? g.group.folders || [] : g.options)));
  const count = groups.filter(g => !g.group || g.group.folders).length;
  if (!count) return 'You’ve left these folders separate. You can revisit your decisions anytime.';
  const possible = groups.some(g => g.group) ? '' : 'possible ';
  const total = data.folders?.length || 0;
  if (data.names_checked && groups.every(g => !g.local && !g.manual && !g.group))
    return `I’d suggest ${many(count, 'tag')} for ${included.size} of ${total} folders. You can save each suggestion as a Library collection.`;
  return `I see ${many(count, possible + 'collection')} across ${included.size} of ${total} listed folders.`;
}

export function shelf({ node, button, panel }, groups, active, select) {
  const list = node('div', '', 'collection-queue doc-shelf');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'Folder collections');
  for (const [index, item] of groups.entries()) {
    const name = item.group?.name || item.name;
    const action = item.group?.action;
    const state = !action
      ? many(item.options.length, 'folder')
      : action === 'keep'
        ? 'Kept'
        : action === 'remove_collection'
          ? 'Removed'
          : item.group.collection_id
            ? 'Saved'
            : 'Skipped';
    const pick = button('', () => select(item.id));
    pick.className = 'doc-topic';
    pick.setAttribute('aria-pressed', String(active.id === item.id));
    pick.innerHTML = illustratedFolder(index, name);
    pick.append(
      node('strong', name),
      node('span', (!action && item.local ? 'Local · ' : '') + state)
    );
    list.append(pick);
  }
  panel.append(list);
}

export function citation(node, source) {
  const quote = node('blockquote', `“${source.quote}”`);
  quote.append(node('cite', source.name));
  return quote;
}

// Emphasize literal names without treating names or model prose as markup.
export function namedLine(node, text, names, style = '') {
  const line = node('p', '', style);
  let rest = text || '';
  while (rest) {
    let at = rest.length,
      hit = '';
    for (const name of names) {
      const pos = name ? rest.indexOf(name) : -1;
      if (pos >= 0 && (pos < at || (pos === at && name.length > hit.length))) {
        at = pos;
        hit = name;
      }
    }
    line.append(rest.slice(0, at));
    if (hit) line.append(node('strong', hit));
    rest = rest.slice(at + hit.length);
  }
  return line;
}

export function connectionBrief({ node, panel }, active) {
  if (active.group && !active.group.folders) return;
  const body = node('section', '', 'doc-brief');
  body.setAttribute('aria-live', 'polite');
  const name = active.group?.name || active.name;
  const extra = active.options.filter(f => !active.folders.includes(f));
  if (active.sources.length) {
    const [source, ...others] = active.sources;
    body.append(
      namedLine(
        node,
        extra.length
          ? `I’d include ${extra.join(' and ')} in “${name}”.`
          : `This connects “${source.folders[0]}” and “${source.folders[1]}”.`,
        [...extra, ...source.folders]
      ),
      citation(node, source)
    );
    if (others.length) {
      const details = node('details', '');
      details.append(
        node('summary', 'More connections'),
        ...others.map(link => citation(node, link))
      );
      body.append(details);
    }
  } else if (active.group) {
    body.append(
      node(
        'p',
        active.group.collection_id
          ? `You saved “${name}” in Documents Library.`
          : 'You kept this group in First look. You can add it to your Library.'
      )
    );
  } else if (active.local || active.manual) {
    body.append(namedLine(node, active.reason, active.folders));
  } else {
    body.append(
      node('strong', active.folders.join(' · '), 'doc-members'),
      node('p', active.reason)
    );
  }
  panel.append(body);
}

export function evidence({ node, panel, button }, data, shared, back, share) {
  const local = !data.names_checked && !data.suggestions?.length;
  panel.append(
    node(
      'p',
      local
        ? 'These items are directly inside Documents. This list shows their names only.'
        : data.used_inside_names
          ? 'The review also used names you selected inside folders. The counts below cover only items directly in Documents.'
          : 'The first look used top-level names only. Listing more folders or sharing excerpts requires another choice.',
      'doc-lead'
    )
  );
  if (data.overview)
    panel.append(namedLine(node, data.overview, data.folders || [], 'doc-observation'));
  const checked = new Set(data.checked_names);
  const folders = new Set(data.folders);
  const names = [...folders, ...(data.files || []).map(f => f.name)];
  const section = (title, items) => {
    if (!items.length) return;
    const list = node('ul', '', 'doc-evidence');
    for (const item of items) {
      const row = node('li', '');
      row.append(nameIcon(node, folders.has(item)), node('span', item));
      list.append(row);
    }
    panel.append(node('h3', `${title} · ${items.length}`), list);
  };
  section(
    'Names reviewed by the model',
    names.filter(n => checked.has(n))
  );
  section(
    local ? 'Listed on this Mac' : 'Listed locally without a model review',
    names.filter(n => !checked.has(n))
  );
  if (shared.length) {
    panel.append(node('h3', 'Excerpts shared during this visit'));
    for (const row of shared) panel.append(citation(node, { name: row.name, quote: row.text }));
  }
  const previous = button('Back to report', back);
  if (local && canGroupNames(data)) {
    const actions = node('div', '', 'doc-actions doc-intro-actions');
    actions.append(previous, button(chooseNames, share, true));
    panel.append(actions);
  } else panel.append(previous);
}

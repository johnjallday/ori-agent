import { illustratedFolder } from './documents-folder-art.js';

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
  const summary = `I see ${many(count, possible + 'collection')} across ${included.size} of ${total} listed folders.`;
  const separate = data.ungrouped?.filter(
    name => !included.has(name) && data.ungrouped_status?.[name] === 'unmatched'
  );
  if (!groups.some(g => g.sources.length) && data.overview) return summary + ' ' + data.overview;
  if (separate?.length === 1)
    return summary + ` I’m unsure where “${separate[0]}” fits, so I left it out.`;
  return summary;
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

export function connectionBrief({ node, panel }, data, active) {
  const body = node('section', '', 'doc-brief');
  body.setAttribute('aria-live', 'polite');
  const name = active.group?.name || active.name;
  const extra = active.options.filter(f => !active.folders.includes(f));
  body.append(node('h3', 'How they connect'));
  if (active.sources.length) {
    for (const link of active.sources) {
      body.append(
        namedLine(node, `${link.name} connects “${link.folders[0]}” and “${link.folders[1]}”.`, [
          link.name,
          ...link.folders
        ]),
        citation(node, link)
      );
    }
  } else {
    body.append(namedLine(node, active.reason, active.folders));
    if (!active.folders.every(f => active.reason.includes(f)))
      body.append(node('p', active.folders.join(' · '), 'doc-members'));
  }
  body.append(node('h3', 'Where I’d start'));
  let start = `I’d save links to these folders on one “${name}” shelf in Documents Library. You can leave out anything you prefer to keep separate.`;
  if (active.group) {
    start = active.group.folders
      ? active.group.collection_id
        ? `You saved “${name}” in Documents Library. You can review its links there.`
        : 'You kept this group in First look. You can add it to your Library.'
      : 'You left these folders separate. You can undo that decision in review.';
  } else if (extra.length) {
    start = `I’d include ${extra.join(' and ')} in “${name}”. Review the links before saving them to your Library.`;
  } else if (data.readable?.length && !active.sources.length) {
    start = `I’d link these folders in “${name}”. If you’re unsure, you can check a short excerpt for a connection first.`;
  }
  body.append(namedLine(node, start, extra));
  panel.append(body);
}

export function evidence({ node, panel, button }, data, shared, back) {
  panel.append(
    node(
      'p',
      'The first look used top-level names only. Listing more folders or sharing excerpts requires another choice.',
      'doc-lead'
    )
  );
  const checked = new Set(data.checked_names);
  const names = [...(data.folders || []), ...(data.files || []).map(f => f.name)];
  const section = (title, items) => {
    if (!items.length) return;
    const list = node('ul', '', 'doc-evidence');
    for (const item of items) list.append(node('li', item));
    panel.append(node('h3', `${title} · ${items.length}`), list);
  };
  section(
    'Names reviewed by the model',
    names.filter(n => checked.has(n))
  );
  section(
    'Listed locally without a model review',
    names.filter(n => !checked.has(n))
  );
  if (shared.length) {
    panel.append(node('h3', 'Excerpts shared during this visit'));
    for (const row of shared) panel.append(citation(node, { name: row.name, quote: row.text }));
  }
  panel.append(button('Back to report', back));
}

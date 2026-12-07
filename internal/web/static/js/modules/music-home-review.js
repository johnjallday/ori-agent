// A decision card, not a second trust report. Always keep the complete host
// disclosure; only purely descriptive contributions may sit behind Details.
export function renderHomeChoice(doc, copy, choice, lifecycle) {
  const make = (tag, text, cls = '') => {
    const node = doc.createElement(tag);
    node.className = cls;
    node.textContent = text || '';
    return node;
  };
  const details = name => {
    const node = make('details', '', 'music-choice-details');
    node.append(make('summary', name));
    copy.append(node);
    return node;
  };
  if (choice.notice && choice.sections)
    copy.append(make('small', choice.notice, 'music-choice-ready'));
  for (const line of choice.lines || []) copy.append(make('p', line));
  for (const section of choice.sections || []) {
    const row = make('section', '', 'music-choice-row');
    row.append(make('h4', section.heading));
    for (const line of section.lines || []) row.append(make('p', line));
    for (const person of section.people || []) {
      const member = make('div', '', 'music-choice-person');
      member.append(
        make('span', person.name),
        make('small', person.change, person.lead ? 'music-choice-lead' : '')
      );
      row.append(member);
    }
    copy.append(row);
  }
  if (choice.details?.length) {
    const more = details('Setup details');
    for (const line of choice.details) more.append(make('p', line));
  }
  if (choice.plugin_disclosure) {
    if (typeof lifecycle?.renderTrustReport !== 'function')
      throw new Error('The plugin review could not load. Reopen setup to try again.');
    const model = lifecycle.trustModel?.(choice.plugin_disclosure);
    const columns = model?.dashboard?.fileTree?.columns;
    if (columns?.length) {
      copy.append(make('p', 'Adds a song sheet to your Music Production Home.'));
      const preview = make('div', '', 'music-choice-preview');
      const table = make('table');
      const header = make('tr');
      const example = make('tr');
      const examples = { 'Last saved': 'Yesterday', Tempo: '92 BPM', Length: '3:41', Tracks: '14' };
      for (const [i, column] of ['Song', ...columns].entries()) {
        header.append(make('th', column));
        example.append(make('td', i ? examples[column] || '—' : 'Example song'));
      }
      table.append(make('caption', 'Song sheet preview'), header, example);
      preview.append(table);
      copy.append(preview);
    }
    let source = '';
    try {
      const url = new URL(choice.source);
      source =
        url.hostname === 'github.com' ? `GitHub · ${url.pathname.split('/')[1]}` : url.hostname;
    } catch (_) {
      /* The full reviewed source remains in details. */
    }
    if (choice.version)
      copy.append(
        make(
          'p',
          [`Version ${choice.version}`, source].filter(Boolean).join('  ·  '),
          'music-choice-meta'
        )
      );
    const more = details('Plugin details');
    if (choice.source) more.append(make('p', `Reviewed source: ${choice.source}`));
    const report = lifecycle.renderTrustReport(choice.plugin_disclosure, { summary: false });
    // A page of the plugin's own reads workspace data, so its disclosure is
    // never folded away, with or without the song sheet's columns beside it.
    const plain =
      model &&
      (!model.dashboard || (columns && !model.dashboard.label)) &&
      [
        'mcpCommands',
        'services',
        'artifacts',
        'scopes',
        'unsupported',
        'warnings',
        'surfaces',
        'capabilities'
      ].every(key => model[key]?.length === 0);
    (plain ? more : copy).append(report);
  }
  if (choice.next) copy.append(make('p', choice.next, 'music-choice-next'));
}

import { button, icon, node } from './personal-vault.js';

// Some models finish with a useful interpretation but omit the optional
// list. Offer a clearly identified local template without another model call.
export function localPreview(category, answer) {
  const template = (title, description, field, choices) => ({ title, description, field, choices });
  switch (category.toLowerCase().trim().replace(/\s+/g, ' ')) {
    case 'music':
      if (answer === 'My own music')
        return template('Track your songs', 'Choose a stage for each recording.', 'Song stage', [
          'Recording',
          'Editing',
          'Mixing',
          'Ready to release'
        ]);
      if (answer === 'Client work')
        return template(
          'Track mix approvals',
          'Choose which mixes need revisions or feedback.',
          'Review status',
          ['In production', 'Awaiting feedback', 'Revisions due', 'Approved']
        );
      return template(
        'Organize your music',
        'Choose what you want to listen to next.',
        'Listening list',
        ['Listen next', 'Favorite', 'Revisit later']
      );
    case 'music production':
      if (answer === 'No')
        return template(
          'Organize past projects',
          'Choose what to keep handy for each project.',
          'Archive status',
          ['Keep handy', 'Revisit later', 'Archived']
        );
      if (answer === 'Yes' || answer === 'Some of them')
        return template(
          'Track your recording projects',
          'Choose where each project stands.',
          'Stage',
          ['Recording', 'Mixing', 'On hold', 'Released']
        );
      return template(
        'Group your recordings',
        'Choose where each project or mix belongs.',
        'Project type',
        ['My songs', 'Client work', 'Shared audio']
      );
    case 'video':
    case 'video production':
      return template(
        'Follow each video to release',
        'Choose a stage for each video and set shared assets aside.',
        'Production stage',
        ['Planning', 'Editing', 'In review', 'Published', 'Shared asset']
      );
    case 'photography':
    case 'photos':
      return template(
        'Organize your shoots',
        'Group originals, edits and finished work.',
        'Photo group',
        ['Originals', 'Edits', 'Selected images', 'Exports']
      );
    case 'finance':
    case 'tax':
      return template(
        'Make records easier to find',
        'Give each folder a purpose without opening any documents.',
        'Record type',
        ['Statements', 'Receipts', 'Invoices', 'Other']
      );
    case 'travel':
      return template(
        'Group your travel records',
        'Separate plans from documents you want to keep.',
        'Purpose',
        ['Planning', 'Bookings', 'Reference', 'Memories']
      );
    case 'writing':
      return template(
        'Organize your writing',
        'Choose how each folder fits into your writing process.',
        'Material',
        ['Drafts', 'Research', 'Feedback', 'Published work']
      );
    default:
      return template('Group related material', 'Choose how you use each folder.', 'Purpose', [
        'Current work',
        'Reference',
        'Archive',
        'Leave out'
      ]);
  }
}

// Older reviews can have a marker without a count. Never infer a count
// from the number of folders.
function findingStats(row) {
  const reasons = row.reasons || [];
  const counts = new Map();
  for (const reason of reasons) {
    for (const [, n, type] of reason.matchAll(/(\d+) × (\.\w+)/g)) counts.set(type, Number(n));
  }
  for (const reason of reasons) {
    const marker = reason.match(/^(.+) \(\*(\.\w+)\)$/);
    if (!marker) continue;
    return { label: marker[1], total: counts.get(marker[2]) };
  }
  return { counts };
}

const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');

function findingSummary(row) {
  const { label, total, counts } = findingStats(row);
  if (label) return total ? count(total, label) : label;
  if (row.main) return 'Verified linked checkout';
  if (row.git) return row.git === 'directory' ? 'Git repository' : 'Possible linked checkout';
  const audio = ['.wav', '.mp3', '.m4a', '.aiff', '.aif', '.flac', '.ogg'].reduce(
    (n, type) => n + (counts.get(type) || 0),
    0
  );
  if (audio) return count(audio, 'audio file');
  return (
    [row.files && count(row.files, 'file'), row.folders && count(row.folders, 'folder')]
      .filter(Boolean)
      .join(' · ') || 'No visible items'
  );
}

// Ground the question in the host's counts for the cited projects. A parent
// can be named only if it was itself part of the shared outline.
export function questionContext(matches, shared, nameOf) {
  const stats = matches.map(findingStats);
  if (stats.every(item => item.total && item.label === stats[0].label)) {
    const total = stats.reduce((n, item) => n + item.total, 0);
    const parent = row => row.path.slice(0, -nameOf(row).length - 1);
    const container = shared.find(row => row.path === parent(matches[0]));
    const where =
      container && matches.every(row => parent(row) === container.path)
        ? ' in ' + nameOf(container)
        : '';
    return 'I found ' + count(total, stats[0].label) + where + '.';
  }
  const examples = matches.slice(0, 3).map(row => nameOf(row) + ' · ' + findingSummary(row));
  if (matches.length > 3) examples.push('and ' + (matches.length - 3) + ' more');
  return examples.join('  •  ');
}

// The proposal is a temporary view over cited local rows. Its only editable
// values are local selections. Model text is never markup, a URL or a command.
export function showGuideReview({
  category,
  goal,
  step,
  look,
  shared,
  answer,
  revise,
  portrait,
  nameOf,
  details,
  screen,
  body,
  actions,
  localButton,
  finish
}) {
  const draft = new Map();
  const rows = (step.folders || []).map(i => look.rows[i]);
  const proposal = rows.length ? step.preview || localPreview(category, answer) : null;

  function section(title) {
    const part = node('section', '', 'hc-review-section');
    part.append(node('h3', title));
    body.append(part);
    return part;
  }

  function privacy(text) {
    const note = node('small', text, 'hc-guide-note');
    note.prepend(icon('locked'));
    body.append(note);
  }

  function results() {
    screen(goal || category, '', 'Your Assistant’s review');
    const found = section('What I found');
    found.firstChild.append(
      node('small', shared + (shared === 1 ? ' folder shared' : ' folders shared'))
    );
    for (const row of rows) {
      const item = node('details', '', 'hc-source');
      const caption = node('summary');
      caption.append(
        icon('folder'),
        node('strong', nameOf(row)),
        node('small', findingSummary(row)),
        icon('down')
      );
      item.append(caption, node('small', details(row)), node('small', row.path, 'hc-full-path'));
      found.append(item);
    }
    if (!rows.length)
      found.append(node('p', 'I couldn’t identify a clear match in the folders I checked.'));
    if (look.omitted || shared !== look.rows.length)
      found.append(
        node(
          'small',
          'Some items were skipped. Check the local findings for details.',
          'hc-warning'
        )
      );
    const context = section('What I understand');
    const speaker = node('div', '', 'hc-speaker');
    const message = node('div');
    message.append(node('p', step.text));
    if (answer) {
      const response = node('div', '', 'hc-bar hc-answer');
      response.append(node('small', 'You said “' + answer + '”'));
      if (revise) {
        const change = button('Change answer', () => revise(results));
        change.className = 'hc-link';
        response.append(change);
      }
      message.append(response);
    }
    speaker.append(portrait(), message);
    context.append(speaker);
    const help = section('How I can help');
    if (proposal) {
      const suggestion = node('div', '', 'hc-invite hc-proposal');
      const text = node('div');
      if (!step.preview) text.append(node('small', 'Ori suggestion'));
      text.append(node('strong', proposal.title), node('small', proposal.description));
      const open = button('Preview', preview);
      open.append(icon('arrow'));
      suggestion.append(text, open);
      help.append(suggestion);
    } else {
      help.append(node('p', 'Try a folder closer to the projects you want to explore.'));
    }
    privacy('Ori saves only local findings. Files and Assistant memory stay unchanged.');
    actions.append(localButton(), button('Done', finish, true));
  }

  function preview() {
    screen(proposal.title, proposal.description, 'Preview · ' + category);
    const list = node('div', '', 'hc-preview');
    const headings = node('div', '', 'hc-preview-row');
    headings.append(node('strong', 'Folder'), node('strong', proposal.field));
    list.append(headings);
    const groups = node('div', '', 'hc-preview-groups');
    groups.setAttribute('aria-live', 'polite');
    function update() {
      groups.replaceChildren();
      for (const value of proposal.choices) {
        const names = rows.filter(row => draft.get(row) === value).map(nameOf);
        if (!names.length) continue;
        const line = node('div');
        line.append(node('strong', value), node('span', names.join(' · ')));
        groups.append(line);
      }
      if (!draft.size) groups.append(node('small', 'Choose a value above to preview your list.'));
    }
    for (const row of rows) {
      const label = node('label', '', 'hc-preview-row');
      const caption = node('span');
      caption.append(node('strong', nameOf(row)), node('small', findingSummary(row)));
      const menu = node('select');
      menu.setAttribute('aria-label', nameOf(row) + ' · ' + proposal.field);
      for (const value of ['', ...proposal.choices]) {
        const option = node('option', value || 'Choose…');
        option.value = value;
        menu.append(option);
      }
      menu.value = draft.get(row) || '';
      menu.addEventListener('change', () => {
        if (menu.value) draft.set(row, menu.value);
        else draft.delete(row);
        update();
      });
      label.append(caption, menu);
      list.append(label);
    }
    body.append(list, groups);
    update();
    privacy(
      'Preview only. Your choices stay here and are discarded when you leave the review. No files or categories will change.'
    );
    actions.append(button('Back to review', results), button('Done', finish, true));
  }

  results();
}

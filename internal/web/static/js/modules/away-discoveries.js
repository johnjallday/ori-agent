import { node, button } from './away-file.js';
import { roomLink } from './away-report.js';

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };

function choice(parent, label, key) {
  const line = node('label');
  const field = node('input');
  field.type = 'checkbox';
  field.setAttribute('aria-label', `${label} from ${names[key]}`);
  line.append(field, label);
  parent.append(line);
  return field;
}

function workspace(d, key) {
  const name = d.workspaces?.[key];
  return name && name !== names[key] ? `${names[key]} (${name})` : names[key];
}

function scope(d, key, fields) {
  const labels = ['labeled references'];
  if (fields.category) labels.push('categories');
  if (fields.filename) labels.push('filenames');
  return `${workspace(d, key)} · ${labels.join(', ')}`;
}

export function connectionCards(view, submit) {
  const editable = !['waiting', 'running'].includes(view.state);
  return (view.discovery.connections || []).map(card => {
    const decide = (action, remove) =>
      submit({
        action: 'connection',
        review: view.review,
        connection: { action, remove, proof: card.proof }
      });
    const section = node('section');
    section.className = 'away-section away-connection';
    section.setAttribute('aria-label', `Connection ${card.reference}`);
    const why = node('details');
    why.append(
      node('summary', 'Why are these connected?'),
      node(
        'p',
        `Each source labels ${card.reference} as a project or reference number. A shared number alone doesn’t prove these belong together.`
      )
    );
    const removals = [];
    for (const source of card.sources) {
      const line = node('article');
      line.append(node('strong', workspace(view.discovery, source.key)));
      if (source.category) line.append(node('span', source.category));
      if (source.filename) line.append(node('bdi', source.filename));
      const link = roomLink(source, source);
      if (link) line.append(link);
      if (editable) {
        const remove = button(`Remove ${names[source.key]}`, () =>
          decide('remove', source.ref.stamp)
        );
        remove.hidden = true;
        removals.push(remove);
        line.append(remove);
      }
      why.append(line);
    }
    const title = card.confirmed ? 'Confirmed connection' : 'Possible connection';
    section.append(node('h3', `${title} · ${card.reference}`), why);
    if (editable) {
      const actions = node('div');
      if (!card.confirmed)
        actions.append(button('Confirm connection', () => decide('confirm'), true));
      const edit = button('Edit', () => {
        const editing = edit.getAttribute('aria-expanded') !== 'true';
        edit.setAttribute('aria-expanded', String(editing));
        why.open = true;
        for (const remove of removals) remove.hidden = !editing;
        edit.textContent = editing ? 'Cancel edit' : 'Edit';
        if (editing) removals[0].focus();
      });
      edit.setAttribute('aria-expanded', 'false');
      actions.append(
        edit,
        button('Not related', () => decide('reject'))
      );
      section.append(actions);
    } else section.append(node('p', 'Pause or finish the review to make changes.'));
    return section;
  });
}

export function sharingOptions(view, submit, label = 'Connected discoveries') {
  const d = view.discovery;
  const panel = node('details');
  panel.className = 'away-section away-sharing';
  panel.append(node('summary', label));
  const recipient = `${d.assistant} · Personal Assistant in My HQ`;
  if (!d.assistant) {
    panel.append(node('p', 'Sharing unavailable. Check your Personal Assistant and My HQ.'));
  } else if (!d.eligible?.length) {
    panel.append(node('p', 'Finish a review with local reading on to compare labeled references.'));
  } else {
    panel.append(
      node('strong', recipient),
      node('p', 'Only for this review. Local comparison, no AI, file access or learning.')
    );
    const choices = node('div');
    choices.className = 'sharing-choices';
    const preview = node('div');
    preview.className = 'sharing-preview';
    preview.hidden = true;
    const rows = [];
    for (const key of d.eligible) {
      const fieldset = node('fieldset');
      choices.append(fieldset);
      const active = d.shared?.[key];
      if (active) {
        fieldset.append(node('strong', `Shared: ${scope(d, key, active)}`));
        continue;
      }
      fieldset.append(node('strong', workspace(d, key)));
      const ref = choice(fieldset, 'Project or reference numbers', key);
      const category = choice(fieldset, 'Document categories', key);
      const filename = choice(fieldset, 'Filenames', key);
      category.disabled = filename.disabled = true;
      ref.onchange = () => {
        category.disabled = filename.disabled = !ref.checked;
        if (!ref.checked) category.checked = filename.checked = false;
        check.disabled = !rows.some(r => r.ref.checked);
      };
      rows.push({ key, ref, category, filename });
    }
    const check = button('Preview sharing', () => {
      const add = {};
      preview.replaceChildren(node('strong', `What ${recipient} may see`));
      for (const [key, fields] of Object.entries(d.shared || {}))
        preview.append(node('p', `Already shared: ${scope(d, key, fields)}`));
      for (const { key, ref, category, filename } of rows) {
        if (!ref.checked) continue;
        add[key] = { category: category.checked, filename: filename.checked };
        preview.append(node('p', scope(d, key, add[key])));
      }
      const confirm = button(
        'Confirm sharing',
        () => submit({ action: 'share', sharing: { proof: d.proof, add }, review: view.review }),
        true
      );
      preview.append(
        node('p', 'No folder paths, passages or file contents. Managers see only their own files.'),
        confirm,
        button('Cancel', () => {
          preview.hidden = true;
          choices.hidden = false;
          check.focus();
        })
      );
      choices.hidden = true;
      preview.hidden = false;
      confirm.focus();
    });
    check.disabled = true;
    if (rows.length) choices.append(check);
    panel.append(choices, preview);
  }
  if (d.withdraw?.length) {
    panel.append(node('p', 'Withdraw from all reports, including earlier reviews:'));
    for (const key of d.withdraw)
      panel.append(
        button(`Withdraw ${names[key]}`, () => submit({ action: 'withdraw', withdraw: key }))
      );
  }
  return panel;
}

export function showConnections(view, submit, results, status, openSharing) {
  const d = view.discovery;
  const shared = Object.keys(d.shared || {});
  const options = sharingOptions(view, submit, 'Review sharing');
  options.open = openSharing;
  const cards = connectionCards(view, submit);
  status.textContent = shared.length
    ? `Sharing with ${d.assistant} · ${shared.map(key => workspace(d, key)).join(', ')}`
    : 'Private to you · No workspaces sharing in this review';
  results.append(options, ...cards);
  if (!cards.length) {
    const message = !d.assistant
      ? 'Sharing unavailable. You can still inspect references privately.'
      : shared.length < 2
        ? 'Compare references by approving at least two workspaces for this review.'
        : 'No connections to show for these workspaces.';
    results.append(node('p', message));
  }
  if (openSharing) options.querySelector('summary').focus();
}

import { node, button } from './away-file.js';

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

function scope(key, fields) {
  const labels = ['labeled references'];
  if (fields.category) labels.push('categories');
  if (fields.filename) labels.push('filenames');
  return `${names[key]} · ${labels.join(', ')}`;
}

export function connectionCards(discovery) {
  return (discovery.connections || []).map(card => {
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
    for (const source of card.sources) {
      const line = node('article');
      line.append(node('strong', names[source.key]));
      if (source.category) line.append(node('span', source.category));
      if (source.filename) line.append(node('bdi', source.filename));
      why.append(line);
    }
    section.append(node('h3', `Possible connection · ${card.reference}`), why);
    return section;
  });
}

export function sharingOptions(view, submit) {
  const d = view.discovery;
  const panel = node('details');
  panel.className = 'away-section away-sharing';
  panel.append(node('summary', 'Connected discoveries'));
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
    const preview = node('div');
    const rows = [];
    for (const key of d.eligible) {
      const fieldset = node('fieldset');
      choices.append(fieldset);
      const active = d.shared?.[key];
      if (active) {
        fieldset.append(node('strong', `Shared: ${scope(key, active)}`));
        continue;
      }
      fieldset.append(node('strong', names[key]));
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
      for (const { key, ref, category, filename } of rows) {
        if (!ref.checked) continue;
        add[key] = { category: category.checked, filename: filename.checked };
        preview.append(node('p', scope(key, add[key])));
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

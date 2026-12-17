// A private interview on the Base profile. Neither opening nor answering a
// question runs a detection, reads a folder or enables song learning.
const steps = ['daws', 'templates', 'resources', 'workflow', 'goal'];
const questions = [
  'Which DAWs do you work in?',
  'How do you start a song?',
  'What do you reach for?',
  'How do you like to work?',
  'What would you like to accomplish?',
  'Does this sound right?'
];

export function resumeStep(draft = {}) {
  const missing = steps.findIndex(step => !draft[step]);
  return missing < 0 ? steps.length : missing;
}

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function action(text, click, primary = false) {
  const button = node('button', text, `modern-btn modern-btn-${primary ? 'primary' : 'secondary'}`);
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

export function studioButton(host, panel) {
  host.hidden = !panel.view.studio_apps;
  host.replaceChildren();
  if (host.hidden || panel.view.read_only) return;
  const launch = action(
    panel.view.profile?.studio_draft ? 'Resume studio setup' : 'Set up your studio',
    async () => {
      launch.disabled = true;
      try {
        await panel.openStudio();
      } catch (_) {
        panel.status('Studio setup is unavailable. Try again.');
      } finally {
        launch.disabled = false;
      }
    }
  );
  launch.disabled = panel.busy;
  host.append(launch);
}

function check(parent, label, checked, type = 'checkbox') {
  const row = node('label', '', 'studio-choice');
  const input = node('input');
  input.type = type;
  input.checked = Boolean(checked);
  row.append(input, node('span', label));
  parent.append(row);
  return input;
}

function field(parent, label, control) {
  const row = node('label', label, 'studio-field');
  row.append(control);
  parent.append(row);
  return control;
}

function option(value, label) {
  const opt = node('option', label);
  opt.value = value;
  return opt;
}

function daws(body, panel, saved, run) {
  const { profile, studio_apps: apps } = panel.view;
  const main = profile?.main_app;
  body.append(
    node(
      'p',
      'Pick the ones you use, then choose your main DAW. You can continue without a supported DAW.'
    )
  );
  const detect = action(profile?.detected_at ? 'Detect again' : 'Detect DAWs', () =>
    run(async () => {
      const picked = selected();
      const value = primary.value;
      panel.view = await panel.post('/detect', { studio_revision: panel.view.revision });
      return { apps: picked, primary: value, no_preference: value === 'none' };
    })
  );
  body.append(
    detect,
    node(
      'p',
      'Checks the Applications folders on this Mac. Suggestions only; no songs or templates are read.',
      'studio-note'
    )
  );
  if (profile?.detected_at && !profile.apps?.some(a => a.detected && !a.hidden))
    body.append(node('p', 'No supported DAWs found. You can still pick yours below.'));
  const grid = node('div', '', 'studio-grid');
  const primary = node('select', '', 'form-select');
  const choices = new Map();
  const update = value => {
    primary.replaceChildren(option('', 'Choose a primary DAW…'));
    for (const app of apps) {
      if (choices.get(app.value).checked) primary.append(option(app.value, app.label));
    }
    primary.append(option('none', 'No preference'));
    primary.value = value || '';
  };
  for (const app of apps) {
    const current = profile?.apps?.find(a => a.id === app.value);
    const picked = saved
      ? saved.apps?.includes(app.value)
      : current?.confirmed_at || (main?.confirmed_at && main.id === app.value);
    const hint =
      main?.id === app.value && !main.confirmed_at
        ? main.reason === 'library_majority'
          ? 'Suggested · most songs'
          : 'Suggested'
        : 'Detected';
    const input = check(grid, app.label, picked);
    if (current?.detected)
      input.parentElement.append(node('em', current.confirmed_at ? 'Confirmed' : hint));
    input.addEventListener('change', () => update(primary.value));
    choices.set(app.value, input);
  }
  const selected = () => apps.filter(a => choices.get(a.value).checked).map(a => a.value);
  update(saved ? (saved.no_preference ? 'none' : saved.primary) : main?.confirmed_at && main.id);
  body.append(grid);
  field(body, 'Primary DAW', primary);
  return () => {
    if (!primary.value) throw Error('Choose a primary DAW or No preference.');
    return {
      apps: selected(),
      ...(primary.value === 'none' ? { no_preference: true } : { primary: primary.value })
    };
  };
}

export function stalePicks(answer, listing) {
  return answer?.picks?.some(p => !listing?.projects?.some(item => item.key === p.key)) || false;
}

function templates(body, panel, saved, run) {
  const { studio_listing: listing, studio_read: read, profile } = panel.view;
  const row = panel.studioRead();
  const selected = profile?.studio_draft?.daws?.apps?.includes(read?.app_id);
  const catalog = listing.source === 'catalog';
  const projects = selected ? listing.projects || [] : [];
  if (!selected)
    body.append(
      node(
        'p',
        `Template listing is only available for ${read?.app_name || 'a supported DAW'}. You can finish without it.`
      )
    );
  else if (catalog) {
    body.append(
      node(
        'p',
        listing.unavailable
          ? 'Studio catalog unavailable or access withdrawn. No earlier list will be substituted.'
          : `From your approved Studio catalog · ${projects.length} project templates.${listing.partial ? ' Partial listing — some names may be missing.' : ''}`
      )
    );
  } else {
    body.append(node('p', row.note));
    if (row.canReview || row.canReadAgain) {
      body.append(
        action(row.canReview ? 'Review template access' : 'Review another read', () =>
          run(async () => {
            const rev = { studio_revision: panel.view.revision };
            const review = await panel.post('/templates/review', rev);
            if (!(await panel.confirmTemplatesRead(review, true))) return false;
            panel.view = await panel.post('/templates/commit', {
              ...rev,
              review_id: review.review_id
            });
          })
        )
      );
    }
  }
  if (selected && listing.tracks?.length) {
    const details = node('details');
    details.append(
      node('summary', `Track templates · ${listing.tracks.length}`),
      node('p', listing.tracks.join(', '))
    );
    body.append(details);
  }
  if (stalePicks(saved, { projects }))
    body.append(
      node(
        'p',
        'A previous pick is unavailable or changed. Choose again; nothing will replace it automatically.',
        'studio-message'
      )
    );
  const grid = node('div', '', 'studio-grid');
  const modes = new Map();
  const picks = node('div', '', 'studio-picks');
  for (const [mode, label] of [
    ['scratch', 'I start from scratch'],
    ['none', 'No preference'],
    ['preferred', 'Choose project templates']
  ]) {
    if (mode === 'preferred' && !projects.length) continue;
    const input = check(grid, label, saved?.mode === mode, 'radio');
    input.name = 'studio-template';
    input.addEventListener('change', () => {
      picks.hidden = mode !== 'preferred';
    });
    modes.set(mode, input);
  }
  picks.hidden = !modes.get('preferred')?.checked;
  const rows = projects.map(item => {
    const old = saved?.picks?.find(p => p.key === item.key);
    const input = check(picks, item.name, old);
    const use = field(picks, 'Use for', node('input', '', 'form-control'));
    use.placeholder = 'e.g. tracking lead vocals';
    use.maxLength = 120;
    use.value = old?.use || '';
    use.parentElement.hidden = !old;
    input.addEventListener('change', () => {
      use.parentElement.hidden = !input.checked;
      if (input.checked) use.focus();
    });
    return { key: item.key, input, use };
  });
  body.append(grid, picks);
  return () => {
    const mode = [...modes].find(([, input]) => input.checked)?.[0];
    if (!mode) throw Error('Choose how to start, or select No preference.');
    if (mode !== 'preferred') return { mode };
    const picks = rows
      .filter(r => r.input.checked)
      .map(r => ({ key: r.key, use: r.use.value.trim() }));
    if (!picks.length || picks.length > 8 || picks.some(p => !p.use))
      throw Error('Choose up to eight project templates and describe when to use each one.');
    return { mode, picks };
  };
}

const screens = [daws, templates];

export function interview(panel) {
  const dialog = node('dialog', '', 'studio-interview');
  dialog.setAttribute('aria-labelledby', 'studioQuestion');
  const draft = () => panel.view.profile?.studio_draft;
  let index = resumeStep(draft());
  let busy = false;
  function draw(override) {
    const form = node('form');
    const track = node('progress');
    track.max = steps.length;
    track.value = Math.min(index + 1, steps.length);
    track.setAttribute('aria-label', 'Studio setup');
    const title = node('h2', questions[index]);
    title.id = 'studioQuestion';
    title.tabIndex = -1;
    const body = node('div', '', 'studio-answer');
    const info = node('p', '', 'studio-message');
    info.setAttribute('role', 'alert');
    const step = steps[index];
    const run = async work => {
      if (busy) return;
      busy = true;
      form.inert = true;
      try {
        const result = await work();
        if (result !== false) draw(result);
      } catch (error) {
        info.textContent = error.message;
        if (error.code === 'home_profile_changed')
          footer.replaceChildren(action('Close and reload', () => location.reload()));
      } finally {
        form.inert = false;
        busy = false;
      }
    };
    const read = screens[index]?.(body, panel, override || draft()?.[step], run);
    const footer = node('footer');
    let dirty = false;
    body.addEventListener('input', () => {
      dirty = true;
    });
    const go = async direction => {
      if (busy) return;
      try {
        if (read && (direction === 1 || dirty)) {
          const answer = read();
          busy = true;
          form.inert = true;
          panel.view = await panel.post('/studio', {
            if_revision: panel.view.revision,
            [step]: answer
          });
        }
        if (!direction) dialog.close();
        else {
          index += direction;
          draw();
        }
      } catch (error) {
        info.textContent = error.message;
        if (error.status === 409) {
          footer.replaceChildren(action('Close and reload', () => location.reload()));
        }
      } finally {
        form.inert = false;
        busy = false;
      }
    };
    if (index) footer.append(action('Back', () => go(-1)));
    footer.append(action('Finish later', () => go(0)));
    if (read) {
      const next = node('button', 'Next', 'modern-btn modern-btn-primary');
      next.type = 'submit';
      footer.append(next);
    }
    form.addEventListener('submit', e => {
      e.preventDefault();
      void go(1);
    });
    const progress = step ? `${index + 1} / ${steps.length}` : 'Review';
    form.append(
      node('small', `Music Manager · Studio setup · ${progress}`),
      track,
      title,
      body,
      node('p', 'Answers stay in this Base as a draft until you confirm.', 'studio-note'),
      info,
      footer
    );
    dialog.replaceChildren(form);
    title.focus();
  }
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  document.body.append(dialog);
  draw();
  dialog.showModal();
  return new Promise(resolve =>
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(draft() ? 'resume' : 'start');
      },
      { once: true }
    )
  );
}

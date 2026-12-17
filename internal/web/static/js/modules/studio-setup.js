// A private interview on the Base profile. Neither opening nor answering a
// question runs a detection, reads a folder or enables song learning.
const steps = ['daws', 'templates', 'resources', 'workflow', 'goal'];
const questions = [
  'Which DAWs do you work in?',
  'Do you use project templates?',
  'What do you reach for?',
  'How do you like to work?',
  'What would you like to accomplish?',
  'Does this sound right?'
];

// Music-specific fallback copy. The current profile declaration supplies
// settings labels, not interview questions or choices.
const templateAnswers = {
  uses_templates: 'Yes, I use templates',
  wants_to_try_templates: 'Not yet, but I’d like to',
  scratch: 'No, I start from scratch'
};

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
  host.hidden = !panel.view.studio_listing;
  host.replaceChildren();
  if (host.hidden) return;
  const saved = panel.view.studio_answers;
  if (saved) host.append(summary(panel.view, saved));
  if (panel.view.read_only) return;
  const launch = action(
    panel.view.profile?.studio_draft
      ? 'Resume studio setup'
      : saved
        ? 'Edit studio setup'
        : 'Set up your studio',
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
  const { profile, studio_apps: apps = [] } = panel.view;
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

function availableProjects(view, daws) {
  return daws?.apps?.includes(view.studio_read?.app_id) ? view.studio_listing.projects || [] : [];
}

function templates(body, panel, saved, run) {
  const { studio_listing: listing, studio_read: read, profile } = panel.view;
  const row = panel.studioRead();
  const daws = (profile?.studio_draft || panel.view.studio_answers)?.daws;
  const selected = daws?.apps?.includes(read?.app_id);
  const catalog = listing.source === 'catalog';
  const projects = availableProjects(panel.view, daws);
  const unavailable = (saved?.picks || []).filter(p => !projects.some(item => item.key === p.key));
  body.append(
    node(
      'p',
      'A project template lets you start with your usual tracks, instruments and routing already in place.'
    )
  );
  const choices = node('div', '', 'studio-answer');
  const followUp = node('div');
  const picker = node('div', '', 'studio-answer');
  const interest = node(
    'p',
    'I’ll remember you’d like to try templates. Nothing will be created or changed in your DAW.'
  );
  let mode = saved?.mode === 'preferred' ? 'uses_templates' : saved?.mode;
  const choose = value => {
    mode = value;
    followUp.replaceChildren();
    if (mode === 'uses_templates') followUp.append(picker);
    if (mode === 'wants_to_try_templates') followUp.append(interest);
    followUp.hidden = !followUp.childElementCount;
  };
  const options = Object.entries(templateAnswers);
  // Keep earlier neutral answers editable without treating them as a “no”.
  if (mode === 'none') options.push(['none', 'No preference']);
  for (const [value, label] of options) {
    const input = check(choices, label, mode === value, 'radio');
    input.name = 'studio-template';
    input.addEventListener('change', () => choose(value));
  }
  body.append(choices, followUp);
  choose(mode);
  if (!selected)
    picker.append(
      node(
        'p',
        `I can only list templates for ${read?.app_name || 'a supported DAW'}. You can save your answer without listing them.`
      )
    );
  else if (catalog) {
    picker.append(
      node(
        'p',
        listing.unavailable
          ? 'Studio catalog unavailable or access withdrawn. No earlier list will be substituted.'
          : `From your approved Studio catalog · ${projects.length} project templates.${listing.partial ? ' Partial listing — some names may be missing.' : ''}`
      )
    );
  } else {
    const note = row.canReview
      ? `Want to choose your favorites? I can list template names from ${read.app_name} with your permission, or you can continue without sharing them.`
      : row.note;
    picker.append(node('p', note));
    if (row.canReview || row.canReadAgain) {
      picker.append(
        action(row.canReview ? 'Review template access' : 'Review another read', () =>
          run(async () => {
            const rev = { studio_revision: panel.view.revision };
            const review = await panel.post('/templates/review', rev);
            if (!(await panel.confirmTemplatesRead(review, true))) return false;
            const current = selection();
            panel.view = await panel.post('/templates/commit', {
              ...rev,
              review_id: review.review_id
            });
            // Only exact keys can repopulate the new listing.
            return current;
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
    picker.append(details);
  }
  const clearMissing = unavailable.length
    ? check(picker, 'Remove unavailable or changed templates from my preferences', false)
    : null;
  if (projects.length)
    picker.append(
      node(
        'p',
        'Which project templates do you use? Choose up to eight, or leave this blank for now.'
      )
    );
  const picks = node('div', '', 'studio-picks');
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
  if (projects.length) picker.append(picks);
  function selection() {
    const chosen = rows.filter(r => r.input.checked).map(r => ({ key: r.key, use: r.use.value }));
    if (!clearMissing?.checked) chosen.push(...unavailable);
    return { mode, picks: chosen };
  }
  return () => {
    if (!mode) throw Error('Choose whether you use project templates.');
    if (mode !== 'uses_templates') return { mode };
    if (clearMissing && !clearMissing.checked)
      throw Error('Remove the unavailable choices before saving, or go back to keep them.');
    const picks = selection().picks.map(p => ({ ...p, use: p.use.trim() }));
    if (!picks.length) return { mode };
    if (picks.length > 8 || picks.some(p => !p.use))
      throw Error('Choose up to eight project templates and describe when to use each one.');
    return { mode: 'preferred', picks };
  };
}

const materials = {
  samples: 'Samples',
  kits: 'Kits',
  loops: 'Loops',
  references: 'References',
  exports: 'Exports'
};

function resources(body, panel, saved) {
  body.append(
    node(
      'p',
      'I’ll use these to tailor suggestions. This does not link or scan folders. Review each folder separately in Team and settings.'
    )
  );
  const grid = node('div', '', 'studio-grid');
  const items = Object.entries(materials).map(([id, label]) => ({
    id,
    input: check(grid, label, saved?.items?.includes(id))
  }));
  const none = check(grid, 'No preference', saved?.no_preference);
  none.addEventListener('change', () => {
    if (none.checked)
      items.forEach(({ input }) => {
        input.checked = false;
      });
  });
  items.forEach(({ input }) =>
    input.addEventListener('change', () => {
      if (input.checked) none.checked = false;
    })
  );
  body.append(grid);
  return () => {
    const picked = items.filter(item => item.input.checked).map(item => item.id);
    if (!picked.length && !none.checked)
      throw Error('Pick your resources or choose No preference.');
    return none.checked ? { no_preference: true } : { items: picked };
  };
}

function textField(parent, label, value, example, limit = 120) {
  const input = field(parent, label, node('input', '', 'form-control'));
  input.maxLength = limit;
  input.value = value || '';
  input.placeholder = example;
  return input;
}

function optional(body, group, saved, read) {
  const none = check(body, 'No preference', saved?.no_preference);
  const update = () => {
    group.disabled = none.checked;
  };
  none.addEventListener('change', update);
  update();
  return () => (none.checked ? { no_preference: true } : read());
}

function workflow(body, panel, saved) {
  body.append(
    node(
      'p',
      'Tell me how you usually start. New-song defaults never replace an individual song’s settings.'
    )
  );
  const group = node('fieldset', '', 'studio-answer');
  const grid = node('div', '', 'studio-grid');
  const approach = textField(
    group,
    'Workflow',
    saved?.approach,
    'Sketch the chorus, then record live drums',
    240
  );
  const genres = textField(group, 'Genres', saved?.genres, 'Indie rock, ambient');
  const { choices } = panel.view;
  const defaults = saved || panel.view.profile?.defaults || {};
  const tempo = textField(grid, 'Tempo (BPM)', defaults.tempo_bpm, 'Not set');
  tempo.type = 'number';
  tempo.min = choices.min_tempo;
  tempo.max = choices.max_tempo;
  function select(label, key, options) {
    const input = field(grid, label, node('select', '', 'form-select'));
    input.append(option('', 'Not set'), ...options.map(o => option(o.value, o.label)));
    if (defaults[key] && !options.some(o => o.value === defaults[key]))
      input.append(option(defaults[key], `${defaults[key]} · saved`));
    input.value = defaults[key] || '';
    return input;
  }
  const signature = select('Time signature', 'time_signature', choices.time_signatures);
  signature.disabled = !choices.time_signatures.length && !signature.value;
  if (signature.disabled)
    signature.parentElement.append(node('span', 'No options from a project plugin.'));
  const rate = select(
    'Sample rate',
    'sample_rate_hz',
    choices.sample_rates.map(value => ({ value, label: `${value / 1000} kHz` }))
  );
  const depth = select(
    'Bit depth',
    'bit_depth',
    choices.bit_depths.map(value => ({ value, label: `${value}-bit` }))
  );
  const naming = textField(grid, 'Naming convention', saved?.naming, 'Title – take number');
  const location = textField(grid, 'Project location (label only)', saved?.location, 'Album drive');
  group.append(grid);
  body.append(group, node('p', 'A location is a reminder, not folder access.', 'studio-note'));
  return optional(body, group, saved, () => {
    const answer = {
      approach: approach.value.trim(),
      genres: genres.value.trim(),
      tempo_bpm: Number(tempo.value),
      time_signature: signature.value,
      sample_rate_hz: Number(rate.value),
      bit_depth: Number(depth.value),
      naming: naming.value.trim(),
      location: location.value.trim()
    };
    if (!Object.values(answer).some(Boolean))
      throw Error('Set at least one preference or choose No preference.');
    if (/[\\/]/.test(answer.location)) throw Error('Use a label, not a folder path.');
    if (!tempo.checkValidity())
      throw Error(`Choose a whole tempo from ${tempo.min} to ${tempo.max} BPM.`);
    return answer;
  });
}

function goal(body, panel, saved) {
  body.append(
    node(
      'p',
      'I’ll use this goal when suggesting what to focus on next. A song’s own next step comes first.'
    )
  );
  const input = textField(
    body,
    'My goal',
    saved?.text,
    'Finish the vocal harmonies for my EP',
    240
  );
  return optional(body, input, saved, () => {
    const text = input.value.trim();
    if (!text) throw Error('Enter your goal or choose No preference.');
    if (new TextEncoder().encode(text).length > 500)
      throw Error('Shorten the goal to fit the 500-byte session limit.');
    return { text };
  });
}

const screens = [daws, templates, resources, workflow, goal];

export function summaryRows(view, answers) {
  const { daws, templates, resources, workflow: w, goal } = answers;
  const apps = (daws.apps || []).map(id => {
    const label = view.studio_apps?.find(a => a.value === id)?.label || 'Unavailable DAW';
    return id === daws.primary ? `${label} · primary` : label;
  });
  if (!daws.primary) apps.push('Primary: No preference');
  const projects = availableProjects(view, daws);
  const picks = (templates.picks || []).map(p => {
    const item = projects.find(i => i.key === p.key);
    const source = view.studio_listing.source === 'catalog' ? 'Studio catalog' : 'profile listing';
    return `${item ? `${item.name} (${source})` : 'Unavailable — choose again'}: ${p.use}`;
  });
  const defaults = [
    w.approach,
    w.genres,
    w.tempo_bpm && `${w.tempo_bpm} BPM`,
    w.time_signature?.replace(' ', '/'),
    w.sample_rate_hz && `${w.sample_rate_hz / 1000} kHz`,
    w.bit_depth && `${w.bit_depth}-bit`,
    w.naming && `Naming: ${w.naming}`,
    w.location && `Location: ${w.location}`
  ].filter(Boolean);
  return [
    ['DAWs', apps.join(', ')],
    ['Templates', picks.join('; ') || templateAnswers[templates.mode] || 'No preference'],
    ['Resources', resources.items?.map(id => materials[id]).join(', ')],
    ['Workflow', defaults.join(' · ')],
    ['Goal', goal.text]
  ];
}

function summary(view, answers, edit) {
  const root = node('div', '', 'studio-summary');
  summaryRows(view, answers).forEach(([label, value], i) => {
    const row = node('div');
    const content = node('div');
    content.append(node('strong', label), node('div', value || 'No preference'));
    row.append(content);
    if (edit) {
      const button = action('Edit', () => edit(i));
      button.setAttribute('aria-label', `Edit ${label}`);
      row.append(button);
    }
    root.append(row);
  });
  const access = view.templates?.consented
    ? 'Template listing already approved. Forget it in Your studio to withdraw access.'
    : 'No profile template access.';
  const catalog =
    view.studio_listing?.source === 'catalog'
      ? ' Studio catalog permissions are managed separately.'
      : '';
  root.append(
    node('p', `${access}${catalog} These answers don’t grant folder or song access.`, 'studio-note')
  );
  return root;
}

export function interview(panel) {
  const dialog = node('dialog', '', 'studio-interview');
  dialog.setAttribute('aria-labelledby', 'studioQuestion');
  const draft = () => panel.view.profile?.studio_draft;
  const answers = () => draft() || panel.view.studio_answers;
  let index = resumeStep(answers());
  let editing = false;
  let busy = false;
  function draw(override, dirty = false) {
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
        if (result !== false) draw(result, dirty);
      } catch (error) {
        info.textContent = error.message;
        if (error.code === 'home_profile_changed')
          footer.replaceChildren(action('Close and reload', () => location.reload()));
      } finally {
        form.inert = false;
        busy = false;
      }
    };
    const read = screens[index]?.(body, panel, override || answers()?.[step], run);
    if (!step)
      body.append(
        summary(panel.view, answers(), target => {
          editing = true;
          index = target;
          draw();
        })
      );
    const footer = node('footer');
    body.addEventListener('input', () => {
      dirty = true;
    });
    const go = direction =>
      run(async () => {
        const confirming = !step && direction === 1;
        if (confirming && !draft()) return false;
        if (
          confirming &&
          stalePicks(draft().templates, { projects: availableProjects(panel.view, draft().daws) })
        ) {
          throw Error('Edit Templates to replace the unavailable choice or start from scratch.');
        }
        if (confirming || (read && (direction === 1 || (direction === 0 && dirty)))) {
          let answer;
          try {
            answer = confirming ? { confirm: true } : { [step]: read() };
          } catch (error) {
            if (!direction) {
              info.replaceChildren(
                error.message + ' ',
                action('Leave without this edit', () => dialog.close())
              );
              return false;
            }
            throw error;
          }
          panel.view = await panel.post('/studio', { if_revision: panel.view.revision, ...answer });
        }
        if (confirming) {
          panel.defaultsDraft = null;
          panel.status('Studio preferences confirmed.');
        }
        if (confirming || !direction) {
          dialog.close();
          return false;
        }
        index = editing ? resumeStep(answers()) : index + direction;
        editing = false;
        dirty = false;
      });
    if (index || editing) footer.append(action('Back', () => go(-1)));
    footer.append(action(!step && !draft() ? 'Close' : 'Finish later', () => go(0)));
    if (read || draft()) {
      const next = node(
        'button',
        !step ? 'Confirm studio' : editing ? 'Review' : 'Next',
        'modern-btn modern-btn-primary'
      );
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
      node(
        'p',
        !step && !draft()
          ? 'Your confirmed preferences.'
          : 'Answers stay in this Base as a draft until you confirm.',
        'studio-note'
      ),
      info,
      footer
    );
    dialog.replaceChildren(form);
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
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
        resolve(draft() ? 'resume' : panel.view.studio_answers ? '' : 'start');
      },
      { once: true }
    )
  );
}

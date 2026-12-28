// A private interview on the Base profile. Neither opening nor answering a
// question runs a detection, reads a folder or enables song learning.
import { currentStudioView, openTemplateFolder } from './studio-template-folder.js';

export const steps = ['main_daw', 'other_daws', 'templates', 'resources', 'workflow', 'goal'];
// Older Music packages predate home_studio_questions_v1. The pinned package
// can replace this copy as a whole, never the order, control types or grants.
const fallback = {
  main_daw: 'What’s your main DAW?',
  other_daws: 'Do you use any other DAWs?',
  templates: 'Do you use project templates?',
  template_picks: 'Which project templates do you use?',
  template_answers: {
    uses_templates: 'Yes, I use templates',
    wants_to_try_templates: 'Not yet, but I’d like to',
    scratch: 'No, I start from scratch'
  },
  resources: 'What do you reach for?',
  workflow: 'How do you like to work?',
  goal: 'What would you like to accomplish?',
  review: 'Does this sound right?'
};

export function questions(view) {
  return view.studio_questions || fallback;
}

// The review rows keep their stable indices even when the owner has already
// described how they start. The server checks each pick against the current list.
function interviewSteps(templateStart) {
  return steps.filter(step => !templateStart || step !== 'workflow');
}

export function resumeStep(draft = {}, templateStart = false) {
  if (!draft.daws) return 0;
  if (draft.daws.pending_others) return 1;
  // Fix a withdrawn start before asking for more answers. A complete
  // interview still opens in review so the owner can see the stale choice.
  if (!templateStart && draft.templates?.mode === 'preferred' && !draft.workflow) return 2;
  const active = interviewSteps(templateStart);
  const missing = steps.findIndex(
    (step, index) => index >= 2 && active.includes(step) && !draft[step]
  );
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

function mainDAW(body, panel, saved, run) {
  const { profile, studio_apps: apps = [] } = panel.view;
  const main = profile?.main_app;
  const previous = saved || {
    primary: main?.confirmed_at ? main.id : '',
    apps: profile?.apps?.filter(a => a.confirmed_at && !a.hidden).map(a => a.id)
  };
  body.append(node('p', 'Pick the one you use most. If yours isn’t listed, choose No preference.'));
  const detect = action(profile?.detected_at ? 'Detect again' : 'Detect DAWs', () =>
    run(async () => {
      const picked = selection();
      panel.view = await panel.post('/detect', { studio_revision: panel.view.revision });
      return picked;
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
  const choices = apps.map(app => {
    const current = profile?.apps?.find(a => a.id === app.value);
    const hint =
      main?.id === app.value && !main.confirmed_at
        ? main.reason === 'library_majority'
          ? 'Suggested · most songs'
          : 'Suggested'
        : 'Detected';
    const input = check(grid, app.label, previous.primary === app.value, 'radio');
    input.name = 'studio-main-daw';
    if (current?.detected)
      input.parentElement.append(node('em', current.confirmed_at ? 'Confirmed' : hint));
    return { id: app.value, input };
  });
  const none = check(grid, 'No preference', previous.no_preference, 'radio');
  none.name = 'studio-main-daw';
  body.append(grid);
  function selection() {
    const primary = choices.find(c => c.input.checked)?.id;
    const others = (previous.apps || []).filter(
      id => !previous.pending_others || id !== previous.primary
    );
    // Revisiting a completed answer, including “No other DAWs”, does not
    // invalidate it unless the owner actually changes their main DAW.
    const unchanged =
      saved &&
      !saved.pending_others &&
      saved.primary === primary &&
      Boolean(saved.no_preference) === none.checked;
    return {
      primary,
      no_preference: none.checked,
      apps: choices.map(c => c.id).filter(id => id === primary || others.includes(id)),
      pending_others: !unchanged
    };
  }
  return () => {
    const answer = selection();
    if (!answer.primary && !answer.no_preference)
      throw Error('Choose your main DAW or No preference.');
    return answer;
  };
}

export function otherDAWs(body, panel, saved) {
  const apps = panel.view.studio_apps || [];
  const main = apps.find(app => app.value === saved.primary);
  body.append(
    node(
      'p',
      main
        ? `Main DAW: ${main.label}`
        : 'You can choose the DAWs you use without naming a main one.'
    )
  );
  const grid = node('div', '', 'studio-grid');
  const options = apps
    .filter(app => app !== main)
    .map(app => ({
      id: app.value,
      label: app.label,
      detected: panel.view.profile?.apps?.some(a => a.id === app.value && a.detected)
    }));
  body.append(grid);
  const read = multipleChoice(
    grid,
    options,
    saved.apps,
    main ? 'No other DAWs' : 'None of these',
    !saved.pending_others && !options.some(o => saved.apps?.includes(o.id))
  );
  return () => {
    const others = read();
    if (!main && !saved.no_preference) throw Error('Go back and choose your main DAW again.');
    if (!others) throw Error('Choose any other DAWs you use or select none.');
    return main
      ? { primary: main.value, apps: [main.value, ...others] }
      : { no_preference: true, apps: others };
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
    'You can save that interest for later. Nothing will be created or changed in your DAW.'
  );
  let mode = saved?.mode === 'preferred' ? 'uses_templates' : saved?.mode;
  const choose = value => {
    mode = value;
    followUp.replaceChildren();
    if (mode === 'uses_templates') followUp.append(picker);
    if (mode === 'wants_to_try_templates') followUp.append(interest);
    followUp.hidden = !followUp.childElementCount;
  };
  const copy = questions(panel.view);
  const options = Object.keys(fallback.template_answers).map(key => [
    key,
    copy.template_answers[key]
  ]);
  // Keep earlier neutral answers editable without treating them as a “no”.
  if (mode === 'none') options.push(['none', 'No preference']);
  for (const [value, label] of options) {
    const input = check(choices, label, mode === value, 'radio');
    input.name = 'studio-template';
    input.addEventListener('change', () => choose(value));
  }
  body.append(choices, followUp);
  choose(mode);
  const folder = selected && panel.view.studio_folder;
  if (folder && !catalog) picker.append(node('strong', 'Where do you keep your templates?'));
  if (!selected)
    picker.append(
      node(
        'p',
        `Template listing is only available for ${read?.app_name || 'a supported DAW'}. You can save your answer without listing them.`
      )
    );
  else if (catalog) {
    picker.append(
      node(
        'p',
        listing.unavailable
          ? 'Studio catalog unavailable or access withdrawn. No earlier list will be substituted.'
          : `From your approved Studio catalog · ${projects.length} project template${projects.length === 1 ? '' : 's'}.${listing.partial ? ' Partial listing — some names may be missing.' : ''}`
      )
    );
  } else {
    let note = row.note;
    if (row.canReview)
      note = `Review access to the default ${read.app_name} folders or continue without sharing template names.`;
    else if (folder && read.state === 'detect_first')
      note = `To list the default folders, go back and detect ${read.app_name} first.`;
    else if (folder && read.state === 'other_app')
      note = `Default folders require ${read.app_name} as your detected main DAW.`;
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
  if (folder) {
    const reload = async target => {
      const current = selection();
      panel.view = await currentStudioView(panel, target);
      return current;
    };
    picker.append(
      action('Choose a custom folder…', () =>
        run(async () => {
          const target = await openTemplateFolder(panel, { node, action });
          return target ? reload(target) : false;
        })
      )
    );
    if (folder.studio_id && folder.url) {
      const links = node('div', '', 'studio-folder-links');
      const catalogLink = node('a', `Manage folders in ${folder.label} ↗`);
      catalogLink.href = `${folder.url}/catalog`;
      catalogLink.target = '_blank';
      catalogLink.rel = 'noopener';
      links.append(
        catalogLink,
        action('Update list', () => run(() => reload(folder)))
      );
      picker.append(links);
    }
    if (!row.canReview && !projects.length)
      picker.append(node('p', 'You can continue without sharing a folder.'));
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
      node('p', `${copy.template_picks} Choose up to eight, or leave this blank for now.`)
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

export const materials = {
  samples: 'Samples',
  kits: 'Kits',
  loops: 'Loops',
  references: 'References',
  exports: 'Exports'
};

export function resources(body, panel, saved) {
  body.append(
    node(
      'p',
      'These choices help tailor suggestions. This does not link or scan folders. Review each folder separately in Team and settings.'
    )
  );
  const grid = node('div', '', 'studio-grid');
  const options = Object.entries(materials).map(([id, label]) => ({ id, label }));
  const read = multipleChoice(grid, options, saved?.items, 'No preference', saved?.no_preference);
  body.append(grid);
  return () => {
    const items = read();
    if (!items) throw Error('Pick your resources or choose No preference.');
    return items.length ? { items } : { no_preference: true };
  };
}

// An empty list is an explicit refusal; null means no answer yet.
function multipleChoice(grid, options, saved, noneLabel, noneSelected) {
  const items = options.map(({ id, label, detected }) => {
    const input = check(grid, label, saved?.includes(id));
    if (detected) input.parentElement.append(node('em', 'Detected'));
    return { id, input };
  });
  const none = check(grid, noneLabel, noneSelected);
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
  return () => {
    if (none.checked) return [];
    const picked = items.filter(item => item.input.checked).map(item => item.id);
    return picked.length ? picked : null;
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

export function workflow(body, panel, saved) {
  body.append(
    node(
      'p',
      panel.view.studio_template_start
        ? 'Your template choices describe how you start. Add any other preferences here. No settings are read from templates.'
        : 'Describe your usual first steps. New-song defaults never replace an individual song’s settings.'
    )
  );
  const group = node('fieldset', '', 'studio-answer');
  const grid = node('div', '', 'studio-grid');
  const approach = textField(
    group,
    panel.view.studio_template_start ? 'Other workflow notes' : 'Workflow',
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
    node('p', 'Your goal helps guide session suggestions. A song’s own next step comes first.')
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

const screens = [mainDAW, otherDAWs, templates, resources, workflow, goal];

export function summaryRows(view, answers) {
  const { daws, templates, resources, goal } = answers;
  // No answer on the short path means keep the existing profile defaults.
  const w = answers.workflow || view.profile?.defaults || {};
  const appName = id => view.studio_apps?.find(a => a.value === id)?.label || 'Unavailable DAW';
  const others = (daws.apps || []).filter(id => id !== daws.primary).map(appName);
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
    ['Main DAW', daws.primary ? appName(daws.primary) : 'No preference'],
    ['Other DAWs', others.join(', ') || 'None'],
    [
      'Templates',
      picks.join('; ') || questions(view).template_answers[templates.mode] || 'No preference'
    ],
    ['Resources', resources.items?.map(id => materials[id]).join(', ')],
    ['Workflow and defaults', defaults.join(' · ') || (!answers.workflow ? 'Optional' : '')],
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
  const resume = () =>
    !draft() && panel.view.studio_answers
      ? steps.length
      : resumeStep(draft(), panel.view.studio_template_start);
  let index = resume();
  let editing = false;
  let busy = false;
  function draw(override, dirty = false) {
    const form = node('form');
    const track = node('progress');
    const active = interviewSteps(panel.view.studio_template_start);
    const position = active.indexOf(steps[index]);
    track.max = active.length;
    track.value = position < 0 ? active.length : position + 1;
    track.setAttribute('aria-label', 'Studio setup');
    const heading =
      steps[index] === 'workflow' && panel.view.studio_template_start
        ? 'Workflow and defaults'
        : questions(panel.view)[steps[index] || 'review'];
    const title = node('h2', heading);
    title.id = 'studioQuestion';
    title.tabIndex = -1;
    const body = node('div', '', 'studio-answer');
    const info = node('p', '', 'studio-message');
    info.setAttribute('role', 'alert');
    // Both DAW screens edit the same canonical answer. The pending marker
    // distinguishes a paused first question from an older complete DAW choice.
    const step = index < 2 ? 'daws' : steps[index];
    const run = async work => {
      if (busy) return;
      busy = true;
      const opener = document.activeElement;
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
        if (form.isConnected && form.contains(opener)) opener.focus({ preventScroll: true });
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
        // While correcting the main DAW, review both halves of the answer.
        if (editing && index === 0 && direction === 1) index = 1;
        else if (editing && index === 1 && direction === -1 && answers().daws.pending_others)
          index = 0;
        else {
          if (editing || (direction === 1 && step === 'workflow' && answers().goal)) {
            index = resume();
          } else {
            index += direction;
            if (steps[index] === 'workflow' && panel.view.studio_template_start) index += direction;
          }
          editing = false;
        }
        dirty = false;
      });
    if (index || editing) footer.append(action('Back', () => go(-1)));
    footer.append(action(!step && !draft() ? 'Close' : 'Finish later', () => go(0)));
    if (read || draft()) {
      const next = node(
        'button',
        !step ? 'Confirm studio' : editing && index !== 0 ? 'Review' : 'Next',
        'modern-btn modern-btn-primary'
      );
      next.type = 'submit';
      footer.append(next);
    }
    form.addEventListener('submit', e => {
      e.preventDefault();
      void go(1);
    });
    const progress = !step
      ? 'Review'
      : position < 0
        ? 'Optional'
        : `${position + 1} / ${active.length}`;
    const manager = panel.view.studio_manager;
    const context = manager ? `Studio setup for ${manager}` : 'Self-guided studio setup';
    form.append(
      node('small', `${context} · ${progress}`),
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
        resolve(draft() ? 'resume' : panel.view.studio_answers ? 'edit' : 'start');
      },
      { once: true }
    )
  );
}

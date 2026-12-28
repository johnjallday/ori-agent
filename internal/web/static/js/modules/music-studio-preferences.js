import { node, button } from './personal-vault.js';
import { HomeProfilePanel } from './home-profile.js';
import {
  materials,
  questions,
  summaryRows,
  workflow,
  resources,
  otherDAWs,
  resumeStep,
  steps
} from './studio-setup.js';

const noPreference = { no_preference: true };

// Start from confirmed values only. A detected app is a suggestion, never
// an answer. Older profiles can have song defaults without a studio interview.
function workflowDefaults(profile) {
  const defaults = {};
  for (const key of ['tempo_bpm', 'time_signature', 'sample_rate_hz', 'bit_depth']) {
    if (profile.defaults?.[key]) defaults[key] = profile.defaults[key];
  }
  return Object.keys(defaults).length ? defaults : noPreference;
}

export function studioDefaults(view) {
  const profile = view.profile || {};
  const main = profile.main_app;
  const primary = main?.confirmed_at ? main.id : '';
  const apps = (profile.apps || []).filter(a => a.confirmed_at && !a.hidden).map(a => a.id);
  if (primary && !apps.includes(primary)) apps.push(primary);
  const saved = profile.studio_draft || view.studio_answers || {};
  const previous = primary ? { primary } : noPreference;
  return {
    daws: saved.daws || (apps.length ? { apps, ...previous } : previous),
    templates: saved.templates || { mode: 'none' },
    resources: saved.resources || noPreference,
    workflow:
      saved.workflow ||
      (saved.templates?.mode === 'preferred' ? undefined : workflowDefaults(profile))
  };
}

// The profile service accepts one field per revision. A partial save is
// resumable. Never continue over a write made by another tab.
export async function saveStudioAnswers(panel, answers, current, guide, guideRevision) {
  for (const [field, value] of Object.entries(answers)) {
    if (!current()) return;
    const draft = panel.view.profile?.studio_draft;
    if (!value || JSON.stringify(draft?.[field]) === JSON.stringify(value)) continue;
    const revision = panel.view.revision;
    const next = await panel.post('/studio', {
      if_revision: revision,
      [field]: value,
      ...(field === 'confirm' && guide ? { guided_by: guide, guide_revision: guideRevision } : {})
    });
    if (next.revision !== revision + 1 || next.read_only || !next.studio_listing) {
      throw Object.assign(Error('Your studio changed. Reopen setup to see the latest answers.'), {
        code: 'home_profile_changed'
      });
    }
    panel.view = next;
  }
}

function selectChoice(body, label, options, value, guided) {
  const field = node('label');
  field.append(node('span', label, guided ? 'visually-hidden' : ''));
  const select = node('select');
  for (const item of options) select.append(new Option(item.label, item.value));
  select.value = value;
  field.append(select);
  body.append(field);
  return select;
}

function checks(group, options, saved) {
  const grid = node('div', '', 'studio-grid');
  const inputs = options.map(({ value, label }) => {
    const row = node('label', '', 'studio-choice');
    const input = node('input');
    input.type = 'checkbox';
    input.value = value;
    input.checked = saved?.includes(value) || false;
    row.append(input, label);
    grid.append(row);
    return input;
  });
  group.append(grid);
  return inputs;
}

export function withdrawnTemplate(view, templates) {
  return templates?.mode === 'preferred' && !view.studio_template_start;
}

function mainChoice(body, view, saved, library, guided = false) {
  const apps = view.studio_apps || [];
  const copy = questions(view);
  const primary = selectChoice(
    body,
    copy.main_daw,
    [{ value: '', label: 'No preference' }, ...apps],
    saved.daws.primary || '',
    guided
  );
  const suggestion =
    apps.find(a => a.value === view.profile?.main_app?.id) ||
    apps.find(a =>
      library.projects?.some(p => p.app === a.label && p.availability === 'available')
    );
  if (suggestion && !saved.daws.primary && !view.profile?.studio_draft?.daws) {
    const use = button('Use ' + suggestion.label, () => {
      primary.value = suggestion.value;
      primary.dispatchEvent(new Event('change', { bubbles: true }));
      primary.focus();
    });
    const hint = node('div', '', 'studio-suggestion');
    hint.append(
      node(
        'small',
        library.projects?.some(p => p.app === suggestion.label)
          ? 'From your song list'
          : 'From your profile'
      ),
      use
    );
    body.append(hint);
  }
  return primary;
}

function templateChoice(body, view, saved, guided = false) {
  const copy = questions(view);
  const options = Object.entries(copy.template_answers).map(([value, label]) => ({ value, label }));
  if (saved.templates.mode === 'preferred')
    options.unshift({ value: 'preferred', label: 'Keep my saved templates' });
  const templates = selectChoice(
    body,
    copy.templates,
    [{ value: 'none', label: 'No preference' }, ...options],
    saved.templates.mode,
    guided
  );
  body.append(
    node('small', 'This won’t read any templates. Manage template access in Team and settings.')
  );
  if (withdrawnTemplate(view, saved.templates)) {
    const notice = node(
      'p',
      'A saved template is unavailable. Choose another answer above to replace the saved picks, or finish later and review them in Team and settings.',
      'home-review-hint'
    );
    notice.id = 'studio-template-unavailable';
    templates.setAttribute('aria-describedby', notice.id);
    body.append(notice);
  }
  return templates;
}

function studioFields(body, panel, library) {
  const view = panel.view;
  const copy = questions(view);
  const saved = studioDefaults(view);
  const apps = view.studio_apps || [];
  const primary = mainChoice(body, view, saved, library);
  const templates = templateChoice(body, view, saved);
  const details = node('details');
  details.append(
    node('summary', 'Other DAWs, resources and workflow'),
    node('h3', copy.other_daws)
  );
  const others = checks(details, apps, saved.daws.apps);
  const updateMain = () => {
    for (const input of others) input.parentElement.hidden = input.value === primary.value;
  };
  primary.addEventListener('change', updateMain);
  updateMain();
  details.append(node('h3', copy.resources));
  const resources = checks(
    details,
    Object.entries(materials).map(([value, label]) => ({ value, label })),
    saved.resources.items
  );
  details.append(node('h3', copy.workflow));
  const workflowFields = node('div');
  details.append(workflowFields);
  let workflowChanged = false;
  workflowFields.addEventListener('input', () => {
    workflowChanged = true;
  });
  const readWorkflow = workflow(
    workflowFields,
    panel,
    view.profile?.studio_draft?.workflow || view.studio_answers?.workflow
  );
  body.append(details);
  return () => {
    const items = resources.filter(i => i.checked).map(i => i.value);
    const ids = others.filter(i => i.checked || i.value === primary.value).map(i => i.value);
    if (primary.selectedIndex < 0 || saved.daws.apps?.some(id => !apps.some(a => a.value === id))) {
      throw Error('A saved DAW is unavailable. Review your apps in Team and settings.');
    }
    if (templates.value === 'preferred' && !ids.includes(view.studio_read?.app_id))
      throw Error('Keep the DAW for your saved templates or change your template choice.');
    return {
      daws: {
        ...(ids.length ? { apps: ids } : {}),
        ...(primary.value ? { primary: primary.value } : noPreference)
      },
      templates: templates.value === 'preferred' ? saved.templates : { mode: templates.value },
      resources: items.length ? { items } : noPreference,
      workflow: workflowChanged
        ? readWorkflow()
        : saved.workflow ||
          (templates.value === 'preferred' ? undefined : workflowDefaults(view.profile || {}))
    };
  };
}

function goalFields(body, view) {
  const label = node('label', 'Session goal');
  const input = node('input');
  input.maxLength = 240;
  input.value = view.profile.studio_draft.goal?.text || '';
  input.placeholder = 'What would you like to work on next?';
  label.append(input);
  const suggestions = node('div', '', 'studio-goals');
  const first = view.profile.studio_draft.resources?.items?.includes('loops')
    ? 'Build a loop into a verse'
    : 'Finish an arrangement';
  for (const text of [first, 'Record a vocal take', 'Prepare a rough mix']) {
    suggestions.append(
      button(text, () => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      })
    );
  }
  body.append(
    node('p', 'This becomes your editable session suggestion when a song has no next step.'),
    label,
    suggestions
  );
  return () => {
    const text = input.value.trim();
    if (new TextEncoder().encode(text).length > 500)
      throw Error('Shorten your goal to fit the session limit.');
    return { goal: text ? { text } : noPreference };
  };
}

// An explicit Back or Edit can revisit an earlier question. On resume the
// owner-only server draft wins over any old navigation hint in this browser.
export function guidedPage(step, view) {
  const draft = view.profile?.studio_draft || {};
  let missing = resumeStep(draft, view.studio_template_start);
  if (withdrawnTemplate(view, draft.templates))
    missing = Math.min(missing, steps.indexOf('templates'));
  const requested = steps.indexOf(step);
  if (requested >= 0 && requested <= missing) return step;
  return steps[missing] || 'review';
}

function previousQuestion(page, view) {
  const visible = steps.filter(s => s !== 'workflow' || !view.studio_template_start);
  return page === 'review' ? 'goal' : visible[visible.indexOf(page) - 1] || 'folders';
}

export function skipQuestion(page, view) {
  const saved = studioDefaults(view);
  switch (page) {
    case 'main_daw':
      return { daws: view.profile?.studio_draft?.daws || { ...saved.daws, pending_others: true } };
    case 'other_daws': {
      const daws = { ...saved.daws };
      delete daws.pending_others;
      return { daws };
    }
    case 'workflow':
      return { workflow: saved.workflow || workflowDefaults(view.profile || {}) };
    case 'goal':
      return { goal: view.profile?.studio_draft?.goal || noPreference };
    default:
      return { [page]: saved[page] };
  }
}

function guidedFields(body, panel, library, page) {
  const view = panel.view;
  const draft = view.profile?.studio_draft || {};
  const saved = studioDefaults(view);
  switch (page) {
    case 'main_daw': {
      body.append(node('p', 'Choose the app you use most. If it’s missing, choose No preference.'));
      const picker = mainChoice(body, view, saved, library, true);
      return () => {
        const primary = picker.value;
        const previous = saved.daws;
        if (
          picker.selectedIndex < 0 ||
          previous.apps?.some(id => !view.studio_apps.some(app => app.value === id))
        )
          throw Error('A saved DAW is unavailable. Review your apps in Team and settings.');
        if (draft.daws && (previous.primary || '') === primary) return { daws: previous };
        const apps = (previous.apps || []).filter(id => id !== previous.primary && id !== primary);
        if (primary) apps.unshift(primary);
        return { daws: { ...(primary ? { primary } : noPreference), apps, pending_others: true } };
      };
    }
    case 'other_daws': {
      const read = otherDAWs(body, panel, draft.daws);
      return () => ({ daws: read() });
    }
    case 'templates': {
      const app = view.studio_apps?.find(a => a.value === draft.daws.primary);
      body.append(
        node(
          'p',
          app
            ? 'A template in ' + app.label + ' can give each song a familiar starting point.'
            : 'A template can start a song with tracks and instruments already in place.'
        )
      );
      const select = templateChoice(body, view, saved, true);
      const hint = node('p', '', 'home-review-hint');
      hint.setAttribute('role', 'status');
      const update = () => {
        hint.textContent =
          select.value === 'wants_to_try_templates'
            ? 'I’ll remember you want to try templates. Nothing will be created.'
            : select.value === 'scratch'
              ? 'We’ll start from a blank session.'
              : select.value === 'uses_templates' &&
                  draft.daws.apps?.includes(view.studio_read?.app_id)
                ? 'You can review template folders separately in Your studio.'
                : '';
        hint.hidden = !hint.textContent;
      };
      select.addEventListener('change', update);
      body.append(hint);
      update();
      return () => ({
        templates: select.value === 'preferred' ? saved.templates : { mode: select.value }
      });
    }
    case 'resources': {
      const read = resources(body, panel, draft.resources);
      return () => ({ resources: read() });
    }
    case 'workflow': {
      const read = workflow(body, panel, draft.workflow);
      return () => ({ workflow: read() });
    }
    case 'goal':
      return goalFields(body, view);
    default:
      throw Error('Studio question unavailable.');
  }
}

export function studioPage(step, view) {
  const draft = view.profile?.studio_draft;
  if (
    !draft?.daws ||
    draft.daws.pending_others ||
    !draft.templates ||
    !draft.resources ||
    withdrawnTemplate(view, draft.templates) ||
    (!draft.workflow && !view.studio_template_start)
  )
    return 'studio';
  if (step === 'review' && draft.goal) return 'review';
  return step === 'goal' || step === 'review' ? 'goal' : 'studio';
}

export async function openStudioPreferences({ id, step, journey, current, read, library }) {
  const panel = new HomeProfilePanel({ workspaceId: id });
  panel.view = await panel.request();
  if (!current() || document.querySelector('dialog.home-review[open]')) return;
  if (
    (panel.view.studio_manager || undefined) !== journey.guide ||
    !panel.view.studio_listing ||
    panel.view.read_only ||
    (panel.view.studio_answers && !panel.view.profile?.studio_draft)
  )
    return journey.leave('Studio setup changed. Check your preferences in Team and settings.');
  const dialog = node('dialog', '', 'home-review studio-preferences');
  dialog.setAttribute('aria-labelledby', 'studio-preferences-title');
  const guided = Boolean(journey.guide);
  const page = guided ? guidedPage(step, panel.view) : studioPage(step, panel.view);
  const review = page === 'review';
  const studio = !review && page !== 'goal';
  const stage = studio ? 'studio' : page;
  journey.remember(stage);
  const header = node('header'),
    form = node('form'),
    body = node('section'),
    footer = node('footer');
  const copy = questions(panel.view);
  const title = node('h2', page === 'studio' ? 'How do you make music?' : copy[page]);
  title.id = 'studio-preferences-title';
  title.tabIndex = -1;
  body.append(title);
  if (journey.guide) body.append(journey.help(page, () => run('ask')));
  if (journey.message) body.append(node('p', journey.message, 'home-review-hint'));
  const status = node('p');
  status.setAttribute('role', 'alert');
  const draft = panel.view.profile?.studio_draft;
  let dirty = false,
    busy = false;
  let fields;
  const pause = button('Finish later', () => run('later'));
  dialog.append(header, form);
  journey.header(header, pause, stage);

  if (review) {
    const row = (label, value, step) => {
      const line = node('div', '', 'studio-review-row');
      const content = node('div');
      content.append(node('strong', label), node('div', value || 'No preference'));
      const edit = button('Edit', () => run(step));
      edit.setAttribute('aria-label', 'Edit ' + label);
      line.append(content, edit);
      body.append(line);
    };
    body.append(
      node(
        'small',
        'Confirming saves these preferences only. Folder access, song details and plugins are separate choices.'
      )
    );
    body.append(node('h3', 'Already saved'));
    const n = library.listed || 0;
    row(
      'Linked folders',
      (library.linked_folders || 0) + ' · ' + n + (n === 1 ? ' song' : ' songs') + ' listed',
      'folders'
    );
    body.append(node('h3', 'Studio draft'));
    for (const [index, [label, value]] of summaryRows(panel.view, draft).entries()) {
      const editStep = guided ? steps[index] : label === 'Goal' ? 'goal' : 'studio';
      if (label === 'Workflow and defaults' && draft.workflow?.no_preference) {
        row(
          label,
          workflowDefaults(panel.view.profile).no_preference
            ? 'No preference'
            : 'No preference · clears saved song defaults',
          editStep
        );
        continue;
      }
      if (
        guided ||
        (value && !(label === 'Other DAWs' && value === 'None')) ||
        ['Main DAW', 'Templates', 'Goal'].includes(label)
      )
        row(label, value, editStep);
    }
  } else {
    fields = guided
      ? guidedFields(body, panel, library, page)
      : studio
        ? studioFields(body, panel, library)
        : goalFields(body, panel.view);
    for (const event of ['input', 'change'])
      body.addEventListener(event, () => {
        dirty = true;
      });
    body.append(node('small', 'Answers stay in this Base as a draft until you confirm.'));
  }

  const active = () => current() && dialog.open;
  const abandon = () => dialog.close('abandon');
  async function run(target) {
    if (!active()) return abandon();
    if (busy) return;
    busy = form.inert = pause.disabled = true;
    status.textContent = '';
    try {
      if (target === 'confirm') {
        const fresh = await read();
        if (!active()) return abandon();
        if (fresh?.lead?.name !== journey.guide || fresh?.guide_revision !== journey.guideRevision)
          throw Object.assign(
            Error('Your manager changed. Close setup and reopen it from Overview.'),
            { code: 'home_profile_changed' }
          );
        if (!fresh || fresh.library.revision !== library.revision)
          throw Object.assign(
            Error('Your song list changed. Review the latest setup before confirming.'),
            { code: 'home_profile_changed' }
          );
        await saveStudioAnswers(
          panel,
          { confirm: true },
          active,
          journey.guide,
          journey.guideRevision
        );
        if (active()) journey.remember('');
      } else if (!review && (dirty || target === 'next' || target === 'skip')) {
        const data =
          target === 'skip'
            ? guided
              ? skipQuestion(page, panel.view)
              : studio
                ? studioDefaults(panel.view)
                : { goal: draft.goal || noPreference }
            : fields();
        if (withdrawnTemplate(panel.view, data.templates))
          throw Error('Choose another template answer or finish later to keep your current draft.');
        if (!guided && data.daws?.pending_others)
          data.daws = { ...data.daws, pending_others: false };
        await saveStudioAnswers(panel, data, active);
      }
      if (!active()) return abandon();
      dialog.close(target);
    } catch (error) {
      status.textContent = error.message || 'Couldn’t save. Check your draft and try again.';
      if (error.code === 'home_profile_changed') {
        for (const field of body.querySelectorAll('input,select,button')) field.disabled = true;
        form.onsubmit = e => e.preventDefault();
        dirty = false;
        footer.replaceChildren(button('Reopen setup', () => dialog.close(page)));
      } else if (target === 'later')
        status.append(button('Leave without this edit', () => dialog.close('later')));
      // The sticky footer can cover the last line of a long review.
      title.after(status);
      status.tabIndex = -1;
      status.scrollIntoView({ block: 'center' });
    } finally {
      busy = form.inert = pause.disabled = false;
      if (dialog.open && status.textContent) status.focus({ preventScroll: true });
    }
  }
  const back = guided
    ? previousQuestion(page, panel.view)
    : studio
      ? 'folders'
      : review
        ? 'goal'
        : 'studio';
  footer.append(button('Back', () => run(back)));
  if (!review)
    footer.append(
      button(studio ? (guided ? 'Skip' : 'Skip studio') : 'Skip goal', () => run('skip'))
    );
  const submit = node('button', review ? 'Confirm studio' : studio ? 'Continue' : 'Review setup');
  submit.type = 'submit';
  footer.append(submit);
  body.append(status);
  form.append(body, footer);
  form.onsubmit = e => {
    e.preventDefault();
    void run(review ? 'confirm' : 'next');
  };
  dialog.oncancel = e => {
    e.preventDefault();
    void run('later');
  };
  // History navigation can change the underlying workspace view without
  // unloading the page. Stop remaining draft writes and release the modal.
  window.addEventListener('popstate', abandon);
  dialog.onclose = () => {
    window.removeEventListener('popstate', abandon);
    dialog.remove();
    const target = dialog.returnValue;
    if (target === 'abandon' || !current()) return;
    if (target === 'ask') void journey.ask();
    else if (target === 'confirm') void journey.leave('Studio preferences saved.');
    else if (target === 'later') void journey.leave('You can continue setup anytime.');
    else if (target === 'next' || target === 'skip')
      void journey.go(guided ? 'studio' : studio ? 'goal' : 'review');
    else void journey.go(target);
  };
  document.body.append(dialog);
  dialog.showModal();
  title.focus({ preventScroll: true });
}

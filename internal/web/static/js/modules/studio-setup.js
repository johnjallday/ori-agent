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

function daws(body, panel, saved) {
  const { profile, studio_apps: apps } = panel.view;
  const main = profile?.main_app;
  body.append(
    node(
      'p',
      'Pick the ones you use, then choose your main DAW. You can continue without a supported DAW.'
    )
  );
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
    const input = check(grid, app.label, picked);
    input.addEventListener('change', () => update(primary.value));
    choices.set(app.value, input);
  }
  update(saved ? saved.primary || 'none' : main?.confirmed_at && main.id);
  body.append(grid);
  field(body, 'Primary DAW', primary);
  return () => {
    if (!primary.value) throw Error('Choose a primary DAW or No preference.');
    const ids = apps.filter(a => choices.get(a.value).checked).map(a => a.value);
    return {
      apps: ids,
      ...(primary.value === 'none' ? { no_preference: true } : { primary: primary.value })
    };
  };
}

const screens = [daws];

export function interview(panel) {
  const dialog = node('dialog', '', 'studio-interview');
  dialog.setAttribute('aria-labelledby', 'studioQuestion');
  const draft = () => panel.view.profile?.studio_draft;
  let index = resumeStep(draft());
  let busy = false;
  function draw() {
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
    const read = screens[index]?.(body, panel, draft()?.[step]);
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

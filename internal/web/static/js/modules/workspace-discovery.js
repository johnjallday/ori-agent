import { musicAction, musicCard, musicPlan, setUpMusic, rememberSurvey } from './first-music.js';
import { workspaceRootURL } from './workspace-routes.js';
import { checkDestination, destination, destinationKey } from './workspace-destination.js';

// The survey and optional assistant supply evidence, never a workspace name,
// path, grant or creation payload. Keep all suggested destinations host-owned.
const interests = new Map([
  ['audio', ['Music Production', 'music-note-beamed']],
  ['code', ['Software Development', 'code-slash']],
  ['notes', ['Personal Knowledge', 'journal-bookmark']],
  ['manuscript', ['Writing', 'pen']],
  ['corpus', ['Research', 'search']],
  ['finance', ['Personal Finance', 'wallet2']],
  ['learning', ['Learning', 'book']],
  ['travel', ['Travel', 'compass']]
]);

export function workspaceIdeas(hints = [], rows = []) {
  const result = new Map();
  function add(id, evidence) {
    if (!interests.has(id) || !evidence || result.has(id)) return;
    result.set(id, { id, name: interests.get(id)[0], evidence });
  }
  for (const hint of hints) add(hint.interest, hint.evidence);
  for (const row of rows) {
    if (row.suggested && !row.problem && row.why)
      add(row.interest, 'Assistant suggestion · ' + row.why);
  }
  return [...result.values()];
}

export function namedInterest(value) {
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60) return null;
  for (const [id, [title]] of interests) {
    if (title.toLowerCase() === name.toLowerCase()) return { id, name: title };
  }
  return { name };
}

// Store only explicit choices in this browser, scoped to the current HQ.
// Rebuild display names from the catalogue. Never persist paths or evidence.
const disabledAway = new Set();

export function interestPreferences(hq, storage) {
  const key = 'ori.interests.v1.' + hq;
  const read = () => {
    try {
      return hq ? JSON.parse((storage || window.localStorage).getItem(key)) || {} : {};
    } catch {
      return {};
    }
  };
  const write = fn => {
    if (!hq) return false;
    try {
      const choices = read();
      fn(choices);
      (storage || window.localStorage).setItem(key, JSON.stringify(choices));
      return true;
    } catch {
      return false;
    }
  };
  return {
    duringAway: () => !disabledAway.has(key) && read().duringAway === true,
    setDuringAway(value) {
      if (!value) disabledAway.add(key);
      const ok = write(state => {
        if (value) state.duringAway = true;
        else delete state.duringAway;
      });
      if (ok) disabledAway.delete(key);
      return ok;
    },
    saved() {
      const state = read();
      return [...interests].map(([id, [name]]) => ({
        id,
        name,
        remembered: state[id]?.remembered === true,
        disposition: ['later', 'hidden'].includes(state[id]?.disposition)
          ? state[id].disposition
          : ''
      }));
    },
    change(id, changes) {
      if (!interests.has(id)) return false;
      return write(state => {
        const old = state[id];
        const remembered = changes.remembered ?? old?.remembered === true;
        const disposition = changes.disposition ?? old?.disposition;
        if (!remembered && !disposition) delete state[id];
        else state[id] = { remembered, disposition };
      });
    }
  };
}

export function activeIdeas(ideas, saved) {
  const visible = saved.filter(item => !item.disposition);
  return [
    ...ideas.filter(idea => visible.some(item => item.id === idea.id)),
    ...visible
      .filter(item => item.remembered && !ideas.some(idea => idea.id === item.id))
      .map(item => ({ ...item, evidence: 'An interest you saved on this device.' }))
  ];
}

export function interestIcon(id) {
  const glyph = document.createElement('i');
  glyph.className = 'bi bi-' + (interests.get(id)?.[1] || 'stars') + ' discovery-icon';
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

// Reuse the ordinary creation dialog. Its existing operation guard decides if
// the draft can be accepted. Leave the caller open if the request is blocked.
export function openWorkspaceDraft(trigger) {
  const form = document.getElementById('nameWorkspaceModal');
  const dialog = window.bootstrap.Modal.getOrCreateInstance(form);
  let opening;
  const onShow = event => (opening = event);
  form.addEventListener('show.bs.modal', onShow);
  dialog.show(trigger);
  form.removeEventListener('show.bs.modal', onShow);
  return Boolean(opening && !opening.defaultPrevented);
}

export function discoveryView({
  title,
  status,
  choices,
  actions,
  access,
  element,
  control,
  button,
  present,
  close,
  owner,
  verify,
  finish
}) {
  function screen(heading, description) {
    choices.replaceChildren();
    actions.replaceChildren();
    if (access) access.hidden = true;
    title.textContent = heading;
    status.textContent = description;
  }

  function preferences() {
    return interestPreferences(owner());
  }
  function save(idea, change, after) {
    if (preferences().change(idea.id, change)) after();
    else status.textContent = 'Browser storage is unavailable. Your preference was not saved.';
  }
  function preview(idea, back, survey) {
    const hq = owner();
    screen('Set up ' + idea.name + '?', 'Checking your map…');
    const line = element('div', '', 'discovery-idea');
    const body = element('div');
    line.append(interestIcon(idea.id), body);
    choices.append(line);
    const current = () => owner() === hq && choices.isConnected && choices.contains(line);
    let music,
      busy = false;
    const start = button(
      'Review workspace',
      async () => {
        if (busy) return;
        busy = true;
        start.disabled = true;
        try {
          const latest = await resolve();
          if (!current() || !latest) return;
          if (latest.url) {
            window.location.assign(latest.url);
            return;
          }
          if (idea.id === 'audio') {
            if (!music) return;
            const home = await setUpMusic(hq, music, current, (title, detail) => {
              status.textContent = title + ' ' + detail;
            });
            if (!current()) return;
            rememberSurvey(home.id, survey);
            finish();
            window.location.assign(workspaceRootURL(home.slug, { search: '?mode=details' }));
            return;
          }
          const accepted = openWorkspaceDraft(start);
          if (accepted) finish();
          else
            status.textContent =
              'Check the previous request in Add workspace first. Nothing was created.';
        } catch (e) {
          if (current()) {
            if (idea.id === 'audio') {
              shown = undefined;
              music = null;
              start.textContent = 'Review again';
              status.textContent = e.message;
            } else
              status.textContent =
                'Couldn’t open setup. Check your current request in Add workspace.';
          }
        } finally {
          busy = false;
          start.disabled = false;
        }
      },
      true
    );
    start.dataset.projectName = idea.name;
    start.dataset.discovery = 'blank';
    if (idea.id) start.dataset.discoveryInterest = idea.id;
    start.disabled = true;
    button('Back', back);
    if (idea.id) {
      const label = element('label', '', 'everyday-include');
      const remember = element('input');
      remember.type = 'checkbox';
      remember.checked = preferences()
        .saved()
        .find(item => item.id === idea.id)?.remembered;
      remember.onchange = async () => {
        if (verify) {
          remember.disabled = true;
          if (!(await verify(idea)) || !current()) return;
          remember.disabled = false;
        }
        if (!preferences().change(idea.id, { remembered: remember.checked })) {
          remember.checked = !remember.checked;
          status.textContent = 'Browser storage is unavailable. Your preference was not saved.';
        }
      };
      label.append(remember, 'Remember this interest on this device');
      choices.append(label);
    }
    let shown;
    async function resolve() {
      try {
        const target = await checkDestination(idea, hq);
        if (verify && !(await verify(idea))) return;
        if (!current()) return;
        const key = destinationKey(target);
        if (key === shown) return target;
        shown = key;
        const existing = Boolean(target.url);
        title.textContent = existing ? target.name : 'Set up ' + idea.name + '?';
        status.textContent = existing
          ? target.sameName
            ? 'A workspace on your map already uses this name.'
            : 'Already on your map.'
          : 'Start with an empty workspace on your map.';
        if (!existing && idea.id === 'audio') {
          status.textContent = 'Checking Music Project Management…';
          const plan = await musicPlan(hq);
          if (!current()) return;
          const card = musicCard(plan);
          music = plan;
          body.replaceChildren(
            element('strong', plan.name + ' Base'),
            element('small', '0 songs · 0 linked folders'),
            card
          );
          status.textContent =
            'Start with an empty Base. Choose folders or invite a manager later.';
          start.textContent = musicAction(plan);
          return;
        }
        const heading = existing
          ? target.sameName
            ? 'Check this workspace'
            : 'Continue in your workspace'
          : 'Nothing linked';
        const copy = existing
          ? 'Open it to work with your team. No folders will be added.'
          : 'Create solo or meet a manager. Add projects, folders and goals later inside your workspace.';
        body.replaceChildren(element('strong', heading), element('small', copy));
        start.textContent = existing ? 'Open workspace' : 'Review workspace';
        // If the map changed between preview and confirmation, let the person
        // see the new destination before taking any action.
      } catch (error) {
        if (!current()) return;
        shown = undefined;
        body.replaceChildren(element('small', 'No changes made.'));
        status.textContent = error.message || 'Couldn’t check your map.';
        start.textContent = 'Retry';
      } finally {
        if (current() && !busy) start.disabled = false;
      }
    }
    present();
    void resolve();
  }

  function tray(back) {
    for (const [key, label] of [
      ['later', 'For later'],
      ['hidden', 'Hidden']
    ]) {
      const saved = preferences()
        .saved()
        .filter(idea => idea.disposition === key);
      if (!saved.length) continue;
      const section = element('details', '', 'everyday-more');
      section.append(element('summary', label + ' (' + saved.length + ')'));
      for (const idea of saved) {
        const row = element('div', '', 'discovery-controls');
        row.append(element('strong', idea.name));
        if (key === 'later') row.append(control('Set up', () => preview(idea, back)));
        const restore = control('Restore', () => save(idea, { disposition: '' }, back));
        restore.setAttribute('aria-label', 'Restore ' + idea.name);
        row.append(restore);
        section.append(row);
      }
      choices.append(section);
    }
  }

  function keepDiscovering() {
    const box = element('div', '', 'discovery-setting');
    const label = element('label', 'Keep discovering?', 'everyday-project-field');
    const select = element('select', '', 'form-select form-select-sm');
    select.add(new Option('Only when I ask', 'ask'));
    select.add(new Option('When I enable Away Mode', 'away'));
    select.value = preferences().duringAway() ? 'away' : 'ask';
    const help = element(
      'small',
      'This sets the default on this device. Every Away review still asks you to confirm the folders. No automatic scans.'
    );
    select.onchange = () => {
      if (!preferences().setDuringAway(select.value === 'away')) {
        select.value = preferences().duringAway() ? 'away' : 'ask';
        help.textContent = 'Browser storage unavailable. The default is unchanged.';
      }
    };
    label.append(select);
    box.append(label, help);
    choices.append(box);
  }

  function choose(back, draft = '') {
    screen(
      'Choose a workspace to preview',
      'Pick an area or name your own. You can review it before creating anything.'
    );
    const grid = element('div', '', 'discovery-interests');
    const again = () => choose(back, input.value);
    const saved = preferences().saved();
    for (const [id, [name]] of interests) {
      const pref = saved.find(item => item.id === id);
      const item = control(name, () => preview({ id, name }, again));
      if (pref?.remembered) item.append(element('small', 'Remembered'));
      item.prepend(interestIcon(id));
      grid.append(item);
    }
    const form = element('form', '', 'discovery-custom');
    const label = element('label', 'Something else?', 'everyday-project-field');
    const input = element('input', '', 'form-control form-control-sm');
    input.placeholder = 'e.g. Gardening';
    input.maxLength = 60;
    input.value = draft;
    label.append(input);
    const submit = control('Preview', null, true);
    submit.type = 'submit';
    submit.disabled = !namedInterest(draft);
    input.addEventListener('input', () => {
      submit.disabled = !namedInterest(input.value);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const idea = namedInterest(input.value);
      if (idea) preview(idea, again);
    });
    form.append(label, submit);
    choices.append(grid, form);
    tray(again);
    keepDiscovering();
    button('Back', back);
    present();
  }

  function results(options) {
    const { ideas, details, folders, again, notice, away } = options;
    const saved = preferences().saved();
    // A private report shows only fresh ideas from the opted-in scope.
    const visible = away
      ? ideas.filter(idea => saved.some(item => item.id === idea.id && !item.disposition))
      : activeIdeas(ideas, saved);
    screen(
      away ? 'Workspace ideas' : 'Workspaces for you',
      [
        notice,
        away
          ? visible.length
            ? 'Based on this review. Your files stay private.'
            : 'No new workspace ideas from this review.'
          : visible.length
            ? 'Which of these would you like on your map? Each new workspace starts empty.'
            : 'No other suggestions right now. You can choose an interest yourself.'
      ]
        .filter(Boolean)
        .join(' ')
    );
    const back = away?.refresh || (() => results(options));
    for (const idea of visible) {
      const card = element('article', '', 'discovery-idea');
      const body = element('div');
      const controls = element('div', '', 'discovery-controls');
      const action = (label, run, quiet = false) => {
        const btn = control(label, async () => {
          if (verify) {
            btn.disabled = true;
            if (!(await verify(idea)) || !choices.contains(card)) return;
            btn.disabled = false;
          }
          run();
        });
        btn.setAttribute('aria-label', label + ' ' + idea.name);
        if (quiet) btn.classList.add('discovery-quiet');
        controls.append(btn);
      };
      let onMap;
      try {
        onMap = destination(idea, owner(), window.OriHomeCockpit?.getState()?.flattened || []).url;
      } catch {
        // The map may still be loading. The preview always checks live data.
      }
      action(onMap ? 'View workspace' : 'Set up', () => preview(idea, back, options.survey));
      action('Not now', () => save(idea, { disposition: 'later' }, back), true);
      action('Not relevant', () => save(idea, { disposition: 'hidden' }, back), true);
      body.append(element('strong', idea.name), element('small', idea.evidence), controls);
      card.append(interestIcon(idea.id), body);
      choices.append(card);
    }
    if (away) {
      button('Stop suggestions for this review', away.stop);
      return;
    }
    tray(back);
    keepDiscovering();
    if (details.length) {
      const more = element('details', '', 'everyday-more everyday-scan');
      more.append(
        element('summary', 'Scan details'),
        ...details.map(text => element('small', text))
      );
      choices.append(more);
    }
    button(
      visible.length ? 'Add another interest' : 'Choose interests',
      () => choose(back),
      !visible.length
    );
    button('Review folders', folders);
    button('Look again', again);
    button('Done', close);
    present();
  }
  return { choose, results, preview };
}

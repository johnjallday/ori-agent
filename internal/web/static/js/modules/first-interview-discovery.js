import { button, node } from './personal-vault.js';
import { scanWorkspaceHints } from './everyday-folders.js';
import { interestPreferences, interestIcon } from './workspace-discovery.js';
import {
  checkDestination,
  checkDestinations,
  destinationKey,
  reviewBase
} from './workspace-destination.js';
import { activityOptions, checklist } from './first-checklist.js';
import { blanks, createReviewed } from './first-workspaces.js';
import { firstTeam, reviewTeam } from './first-team.js';
import { replyPicker, styleDraft } from './first-reply-style.js';

function assistant() {
  return window.PersonalAssistantPanel?._state?.personalAssistant;
}
const artwork = {
  audio: 'recording',
  code: 'github',
  notes: 'notebook',
  manuscript: 'documents',
  corpus: 'research',
  finance: 'depot',
  learning: 'briefing',
  travel: 'travel'
};
const count = n => n + ' workspace' + (n === 1 ? '' : 's');

export function discoveryStep(surface, hq, info, finish) {
  const { dialog, heading, body, actions, error } = surface;
  const computer = /Mac/.test(navigator.platform) ? 'Mac' : 'computer';
  const pa = assistant();
  const name = pa?.display_name || 'Your assistant';
  const team = firstTeam(hq);
  const drafts = new Map();
  const draft = styleDraft(hq);
  const resumed = draft.read();
  const state = resumed || { index: null };
  const chosen = new Map(),
    excluded = new Set(),
    custom = [];
  let hints = [],
    notice = '',
    controller;
  const active = () =>
    dialog.open && assistant()?.state === 'active' && assistant().hq_workspace_id === hq;
  function stop() {
    controller?.abort();
    controller = null;
  }
  function checkOwner(event) {
    const current = event.detail?.personalAssistant;
    if (current?.state !== 'active' || current.hq_workspace_id !== hq) {
      stop();
      dialog.close();
    }
  }
  document.addEventListener('personal-assistant:status', checkOwner);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    stop();
    document.removeEventListener('personal-assistant:status', checkOwner);
  });

  const banner = node('div', '', 'first-banner');
  const avatar = node('span');
  avatar.setAttribute('aria-hidden', 'true');
  if (window.AgentAvatar?.markup)
    avatar.innerHTML = window.AgentAvatar.markup(
      { name, appearance: pa?.appearance || {} },
      { size: 44 }
    );
  const byline = node('div');
  byline.append(node('strong', name), node('small', 'Personal assistant'));
  const progress = node('span', 'First steps', 'pv-eyebrow');
  const step = node('span');
  progress.append(step);
  banner.append(avatar, byline, progress);
  dialog.classList.add('first-discovery');
  dialog.querySelector('.pv-eyebrow').replaceWith(banner);
  const content = node('div', '', 'first-content');
  const art = node('div', '', 'first-art');
  art.setAttribute('aria-hidden', 'true');
  const status = node('p', '', 'first-status');
  status.setAttribute('role', 'status');
  const summary = node('div', '', 'first-summary');
  summary.setAttribute('aria-live', 'polite');
  const footer = node('div', '', 'first-footer');
  const left = node('span');
  footer.append(left, button('Skip interview', done));
  // sheet.run locks the body and the main actions. Keep the secondary actions
  // out of keyboard reach for the same interval, including during confirmation.
  function run(operation) {
    return surface.run(async () => {
      footer.inert = true;
      try {
        await operation();
      } finally {
        footer.inert = false;
      }
    });
  }
  dialog.append(content, summary, error, actions, footer);
  content.append(art, heading, status, body);
  heading.tabIndex = -1;
  function done() {
    if (!active()) return;
    stop();
    draft.clear();
    team.save('choices');
    finish();
  }
  function screen(kind, title, description) {
    stop();
    dialog.dataset.step = kind;
    step.textContent =
      kind === 'style'
        ? '3 of 3 · Working style'
        : kind === 'team'
          ? '2 of 3 · Team'
          : '1 of 3 · Discovery';
    art.hidden = kind !== 'welcome';
    heading.textContent = title;
    status.textContent = description;
    body.replaceChildren();
    actions.replaceChildren();
    summary.replaceChildren();
    summary.hidden = true;
    footer.hidden = kind === 'style';
    left.textContent = 'Optional interview';
    error.textContent = '';
    content.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function welcome() {
    screen(
      'welcome',
      'Let’s find a starting point.',
      'I can look for projects on your ' + computer + ', then you can pick the workspaces you want.'
    );
    const scope = node('p', '', 'first-scope');
    scope.append(
      node('strong', 'One local scan. '),
      'I’ll check folder names, file types and familiar apps. I won’t read file contents, send data to a model, link folders or save interests.'
    );
    body.append(scope);
    actions.append(
      button('Discover on my ' + computer, scan, true),
      button('Choose without scanning', manual)
    );
  }
  function manual() {
    hints = [];
    notice = '';
    pick();
  }
  function style(back = pick, joined = 0) {
    if (team.data.refs.length) team.save('style');
    screen(
      'style',
      'Which reply do you prefer?',
      'Pick how you’d like me to respond, whatever the topic.'
    );
    if (joined)
      body.append(
        node(
          'p',
          joined === 1 ? 'One manager joined your map.' : joined + ' managers joined your map.',
          'first-joined'
        )
      );
    replyPicker(
      { ...surface, summary, run },
      {
        name,
        draft,
        state,
        version: info.state_version,
        active,
        finish: done,
        back,
        skip: done
      }
    );
  }
  function pick() {
    draft.clear();
    screen(
      'check',
      'Which workspaces would help?',
      notice ||
        'Pick any activities you want a space for. You’ll review the suggestions before I create anything.'
    );
    const options = activityOptions(hints, interestPreferences(hq).saved());
    const next = button('Review workspaces', () => run(() => preview()), true);
    const total = node('span');
    total.setAttribute('aria-live', 'polite');
    const skip = button('Skip to working style', () => style());
    function update() {
      const n = chosen.size;
      total.textContent = n ? n + ' selected' : '';
      skip.hidden = Boolean(n);
      next.disabled = !n;
      next.textContent = n ? 'Review ' + count(n) : 'Review workspaces';
      for (const key of excluded) if (!chosen.has(key)) excluded.delete(key);
    }
    checklist(body, options, custom, chosen, update);
    update();
    actions.append(total, skip, next);
    left.replaceChildren(button('Back', welcome));
  }

  function row(name, text, id) {
    const entry = node('div', '', 'first-workspace');
    const artKit = window.OriWorkspaceBuildingArt;
    const icon = node('span');
    icon.setAttribute('aria-hidden', 'true');
    if (artKit)
      icon.innerHTML = artKit.svgForVariant(artwork[id] || artKit.journeyVariant(name), {
        context: 'catalog'
      });
    else icon.append(interestIcon());
    const copy = node('div');
    copy.append(node('b', name), node('span', text));
    entry.append(icon, copy);
    body.append(entry);
    return entry;
  }

  async function preview(message = '') {
    screen('preview', 'Your workspace ideas', 'Checking your map…');
    const entries = [...chosen.values()];
    let rows;
    try {
      rows = await checkDestinations(entries, hq);
    } catch (e) {
      if (!active()) return;
      error.textContent = message;
      status.textContent = e.message;
      actions.append(
        button('Back', pick),
        button('Try again', () => run(() => preview(message)), true)
      );
      left.replaceChildren(button('Continue without creating', () => style()));
      return;
    }
    if (!active()) return;
    status.textContent =
      'Leave out any spaces you don’t need. Your choices won’t be added to assistant memory.';
    error.textContent = message;
    const create = button(
      'Create',
      () =>
        run(async () => {
          const { added, problem } = await createReviewed(
            rows,
            excluded,
            hq,
            active,
            title => {
              status.textContent = 'Creating ' + title + '…';
            },
            created => team.save('team', [created])
          );
          if (added.length) {
            void window.OriHomeCockpit?.refreshQuietly?.();
          }
          if (!active()) return;
          if (problem)
            return preview(
              (added.length ? 'Added ' + added.map(ws => ws.name).join(', ') + '. ' : '') + problem
            );
          await ready();
        }),
      true
    );
    const nextStep = () => (team.data.refs.length ? run(ready) : style(() => run(() => preview())));
    const next = button(team.data.refs.length ? 'Meet your team' : 'Working style', nextStep, true);
    actions.append(button('Back', pick), create, next);
    const alone = button('Continue without creating', nextStep);
    left.replaceChildren(alone);
    const update = () => {
      const n = blanks(rows, excluded).length;
      create.textContent = 'Create ' + count(n);
      create.hidden = alone.hidden = n === 0;
      next.hidden = n > 0;
    };
    for (const { idea, target, problem } of rows) {
      if (problem) {
        row(idea.name, problem, idea.id).append(button('Retry', () => run(() => preview())));
        continue;
      }
      if (target.url) {
        row(
          target.name,
          target.sameName ? 'A workspace already uses this name' : 'Already on your map',
          idea.id
        );
        continue;
      }
      if (target.base) {
        const review = button('Review Music Base', () =>
          run(async () => {
            const fresh = await checkDestination(idea, hq);
            if (!active()) return;
            if (destinationKey(target) !== destinationKey(fresh))
              return preview('Your map changed. Review the updated choices.');
            if (!reviewBase(fresh.base, review))
              throw new Error('Check the previous request in Add workspace first.');
            draft.save(state.index);
            dialog.close();
          })
        );
        row(idea.name, 'Music Base requires a separate review.', idea.id).append(review);
        continue;
      }
      const entry = row(idea.name, '', idea.id);
      const toggle = button('', () => {
        if (excluded.has(idea.name)) excluded.delete(idea.name);
        else excluded.add(idea.name);
        paint();
        update();
      });
      function paint() {
        const held = excluded.has(idea.name);
        toggle.textContent = held ? 'Include' : 'Leave out';
        toggle.setAttribute('aria-label', toggle.textContent + ' ' + idea.name);
        entry.classList.toggle('first-held', held);
        entry.querySelector(':scope > div > span').textContent = held
          ? 'Left off the map'
          : 'New empty workspace';
      }
      entry.append(toggle);
      paint();
    }
    body.append(
      node(
        'p',
        'Each new workspace starts empty. Invite agents and add projects or folders later.',
        'first-scope'
      )
    );
    update();
  }
  function backToTeam() {
    return run(ready);
  }
  async function ready() {
    draft.save(state.index);
    team.save('team');
    screen(
      'team',
      team.data.refs.length === 1 ? 'Meet your manager' : 'Meet your team',
      'Checking your workspaces…'
    );
    left.replaceChildren(button('View map', () => dialog.close()));
    await reviewTeam({ ...surface, summary, status, run }, hq, team, drafts, active, joined =>
      style(backToTeam, joined)
    );
  }
  async function scan() {
    if (controller || !active()) return;
    screen(
      'scanning',
      'Looking at your ' + computer + '…',
      'Checking names and project types locally.'
    );
    const pending = new AbortController();
    controller = pending;
    const current = () => active() && controller === pending;
    const bar = node('progress');
    bar.setAttribute('aria-label', 'Folders checked');
    body.append(bar);
    actions.append(button('Stop', welcome), button('Choose without scanning', manual));
    try {
      const result = await scanWorkspaceHints(hq, pending.signal, progress => {
        if (!current()) return;
        if (progress.total) {
          bar.max = progress.total;
          bar.value = progress.done;
        }
        status.textContent = progress.waiting
          ? 'Your computer may be asking for permission to open a folder.'
          : 'Checking names and project types locally.';
      });
      if (!current()) return;
      hints = result.end === 'stopped' ? [] : result.ideas;
      notice =
        result.end === 'limit'
          ? 'The scan reached its time limit. These results may be incomplete.'
          : result.end === 'stopped'
            ? 'The scan stopped. You can still choose activities.'
            : !hints.length
              ? 'I didn’t find any projects. You can choose activities below.'
              : '';
    } catch {
      if (!current()) return;
      hints = [];
      notice = 'I couldn’t finish the scan. You can still choose activities.';
    }
    pick();
  }
  if (team.data.stage === 'team') void run(ready);
  else if (resumed) style(team.data.refs.length ? backToTeam : pick);
  else welcome();
}

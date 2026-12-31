import { openCategories } from './home-categories.js';
import { reviewBaseManagers } from './base-manager-review.js';
import { firstSetup } from './first-setup.js';
import { projectStep } from './first-project.js';
import { canCreate } from './discovery-creation.js';
import { button, icon, node, sheet } from './personal-vault.js';
import { scanWorkspaceHints } from './everyday-folders.js';
import { interestPreferences } from './workspace-discovery.js';
import {
  checkDestinations,
  recheckDestination,
  twinWarning,
  placeLabel,
  baseKind
} from './workspace-destination.js';
import {
  musicPlan,
  musicAction,
  musicCard,
  setUpMusic,
  resumeMusic,
  rememberSurvey
} from './first-music.js';
import { folderIdeas, reviewFolders, linkReviewed, links } from './first-folders.js';
import {
  activityOptions,
  checklist,
  building,
  applySuggestions,
  recommended
} from './first-checklist.js';
import { beginBuild, overview } from './first-team-arrival.js';
import { checkMap, newBases, createReviewed } from './first-workspaces.js';
import { goalAction } from './first-suggestion.js';
import { firstTeam, reviewTeam } from './first-team.js';
import { replyPicker, styleDraft } from './first-reply-style.js';

function assistant() {
  return window.PersonalAssistantPanel?._state?.personalAssistant;
}
const count = (n, kind = 'choice') => n + ' ' + kind + (n === 1 ? '' : 's');

// Use the same review and receipts as First steps. A typed Base name never
// authorizes a plugin install or identifies an existing Music Base.
export function addMusicBase(dialog) {
  const pa = assistant();
  const hq = pa?.hq_workspace_id;
  if (pa?.state !== 'active' || !hq)
    throw Error('Set up your personal assistant and Personal HQ before adding Music Production.');
  const team = firstTeam(hq);
  const pending = firstSetup(hq).current;
  const additions = team.additions(pending?.first ?? team.data.adding);
  const refs = additions.data.refs;
  if (
    team.data.stage === 'team' ||
    (pending &&
      (!pending.adding || pending.items.length !== 1 || !pending.items[0].musicRequest)) ||
    (Number.isInteger(team.data.adding) && (refs.length !== 1 || !refs[0].music))
  )
    throw Error('Resume your unfinished setup in First steps before adding another Base.');
  dialog.close();
  const surface = sheet('Music Production');
  surface.fromAddBase = true;
  async function finish() {
    surface.dialog.close();
    const refs = additions.data.refs;
    if (refs.length !== 1 || !refs[0].music) return;
    const [ws] = await additions.rows().catch(() => []);
    if (
      ws?.music &&
      assistant()?.hq_workspace_id === hq &&
      assistant()?.state === 'active' &&
      !document.querySelector('dialog[open]')
    )
      location.assign(overview(ws));
  }
  discoveryStep(surface, hq, null, finish, [], true);
}

export function discoveryStep(surface, hq, info, finish, prior, resume = false, styleOnly = false) {
  const adding = !!prior;
  const { dialog, heading, body, actions, error } = surface;
  const computer = /Mac/.test(navigator.platform) ? 'Mac' : 'computer';
  const pa = assistant();
  const name = pa?.display_name || 'Your assistant';
  const setup = firstSetup(hq);
  const ownerTeam = firstTeam(hq);
  const startAt = setup.current?.first ?? ownerTeam.data.adding ?? ownerTeam.data.refs.length;
  const team = adding ? firstTeam(hq).additions(startAt) : firstTeam(hq);
  const drafts = new Map();
  const draft = adding ? null : styleDraft(hq);
  const resumed = draft?.read();
  const state = resumed || { index: null };
  // Defaults belong to an approved result. Manual choices and opted-out
  // suggestions survive Back independently until this dialog closes.
  const manualChoices = new Map(),
    scanChoices = new Map();
  const omitted = new Set();
  let scanToken;
  let roots,
    chosen = manualChoices;
  const excluded = new Set(),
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
  const progress = node('span', '', 'pv-eyebrow');
  const caption = document.createTextNode('First steps');
  const step = node('span');
  progress.append(caption, step);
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
  footer.append(
    left,
    button(
      surface.fromAddBase ? 'Close setup' : adding ? 'Back to activities' : 'Skip interview',
      done
    )
  );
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
    draft?.clear();
    if (!styleOnly) setup.clear();
    team.save('choices');
    finish();
  }
  function screen(kind, title, description) {
    stop();
    dialog.dataset.step = kind;
    caption.textContent =
      surface.justSelectedVault && kind === 'welcome' ? 'Personal Vault ready' : 'First steps';
    const stages = ['Discovery', 'Your map', 'Your team', 'Working style'];
    const index =
      kind === 'style'
        ? 3
        : kind === 'team'
          ? 2
          : ['check', 'preview', 'project'].includes(kind)
            ? 1
            : 0;
    step.textContent =
      adding || styleOnly || kind === 'style'
        ? stages[index]
        : index + 1 + ' of 3 · ' + stages[index];
    art.replaceChildren();
    art.hidden = !['welcome', 'approval', 'scanning'].includes(kind);
    heading.textContent = title;
    status.textContent = description;
    body.replaceChildren();
    actions.replaceChildren();
    summary.replaceChildren();
    summary.hidden = true;
    footer.hidden = kind === 'style';
    left.textContent = adding ? 'Add workspaces' : 'Optional interview';
    error.textContent = '';
    content.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function projectButton(back) {
    const trigger = button('Start a project', () => {
      projectStep({ body, actions, error, screen, active, run }, hq, () => {
        back();
        body.querySelector('[data-direct-project]')?.focus();
      });
    });
    trigger.dataset.directProject = '';
    const line = node('div', '', 'first-between first-direct');
    line.append(node('strong', 'Already have a project in mind?'), trigger);
    body.append(line);
  }

  function welcome() {
    screen(
      'welcome',
      'Let’s find your first step.',
      pa?.mandate?.trim()
        ? 'You gave me a goal when you hired me. We can start there without scanning, or I can look for a place to start on your ' +
            computer +
            '.'
        : 'I can look for patterns in your files and suggest a place to start. You choose what goes on your map.'
    );
    const note = node('p', 'I’ll ask for permission before scanning.', 'first-reassure');
    note.prepend(icon('shield'));
    body.append(note);
    if (pa?.mandate?.trim()) body.append(goalAction(hq, dialog, name));
    const categories = node('div', '', 'first-between');
    categories.append(
      node('strong', 'See how your folders fit together'),
      button('Categories', () => {
        dialog.close();
        openCategories(hq);
      })
    );
    body.append(categories);
    projectButton(welcome);
    actions.append(
      button('Choose without scanning', manual),
      button('Discover on my ' + computer, approval, !pa?.mandate?.trim())
    );
  }
  function approval() {
    screen(
      'approval',
      'Allow one scan of your ' + computer + '?',
      'I’ll use what I find to suggest Bases and everyday folders. You’ll review them before anything is added.'
    );
    art.append(...folderIdeas().map(building), icon('shield'));
    const scope = node('div', '', 'first-scope');
    function detail(symbol, title, text) {
      const line = node('div'),
        copy = node('div');
      copy.append(node('strong', title), node('p', text));
      line.append(icon(symbol), copy);
      scope.append(line);
    }
    detail(
      'folder',
      'What I’ll check',
      'Names and file types in your home folder, including Downloads, Documents and Desktop, plus installed apps.'
    );
    detail(
      'locked',
      'On this ' + computer + ' only',
      'I won’t read file contents, send anything to a model, save interests, link folders or keep scanning in the background.'
    );
    body.append(scope);
    if (computer === 'Mac')
      body.append(
        node('p', 'macOS may also ask for access to individual folders.', 'first-reassure')
      );
    actions.append(button('Choose without scanning', manual), button('Allow one scan', scan, true));
    left.replaceChildren(button('Back', welcome));
  }
  function manual() {
    scanToken = undefined;
    roots = undefined;
    chosen = manualChoices;
    excluded.clear();
    hints = [];
    notice = '';
    pick();
  }
  function style(back = pick, joined = 0) {
    if (adding) return done();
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
    for (const key of excluded) {
      chosen.delete(key);
      if (roots) omitted.add(key);
    }
    excluded.clear();
    draft?.clear();
    screen(
      'check',
      roots ? 'Here’s what I found.' : 'What belongs on your map?',
      notice ||
        (roots
          ? 'Uncheck anything you’d like to leave off your map. You’ll review your choices next.'
          : 'Choose any that would help. You can add more from Home later.')
    );
    const options = [
      ...folderIdeas(roots),
      ...activityOptions(hints, interestPreferences(hq).saved())
    ];
    if (roots) {
      chosen = scanChoices;
      applySuggestions(chosen, options, custom, omitted);
    }
    const next = button('Review choices', () => run(() => preview()), true);
    const total = node('span');
    total.setAttribute('aria-live', 'polite');
    const skip = button('Skip to working style', () => style());
    function update() {
      const n = chosen.size;
      const linked = [...chosen.values()].filter(item => item.folder).length;
      total.textContent = [
        n > linked ? count(n - linked, 'Base') : '',
        linked ? count(linked, 'folder') : ''
      ]
        .filter(Boolean)
        .join(' · ');
      skip.hidden = adding || Boolean(n);
      next.disabled = !n;
      next.textContent = n ? 'Review ' + count(n) : 'Review choices';
      if (roots)
        for (const { name } of recommended(options)) {
          if (chosen.has(name)) omitted.delete(name);
          else omitted.add(name);
        }
    }
    checklist(body, options, custom, chosen, update, !!roots);
    projectButton(pick);
    actions.append(total, skip, next);
    if (!adding) left.replaceChildren(button('Back', welcome));
  }

  function row(name, text, idea) {
    const entry = node('div', '', 'first-workspace');
    const icon = building(idea);
    const copy = node('div');
    copy.append(node('b', name), node('span', text));
    entry.append(icon, copy);
    body.append(entry);
    return entry;
  }

  function saveReceipt(ref) {
    team.save('team', [ref]);
    setup.record(ref);
  }

  async function preview(message = '') {
    screen('preview', 'Here’s the plan for your map.', 'Checking your map…');
    const entries = [...chosen.values()];
    const places = entries.filter(item => item.folder);
    const interests = entries.filter(item => !item.folder);
    let rows;
    try {
      await setup.observe(saveReceipt);
      if (!active()) return;
      const [folders, spaces] = await Promise.all([
        reviewFolders(hq, places),
        interests.length ? checkDestinations(interests, hq, setup.musicRequest) : []
      ]);
      rows = [...folders, ...spaces];
      setup.reconcile(rows, saveReceipt);
      const music = spaces.find(item => !item.problem && item.target?.kind === 'new-music');
      if (music && active()) {
        status.textContent = 'Checking Music Project Management…';
        try {
          const plan = await musicPlan(hq);
          if (!active()) return;
          music.card = musicCard(plan);
          music.plan = plan;
        } catch (e) {
          music.problem = e.message;
        }
      }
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
    const totals = node('strong');
    status.replaceChildren(totals);
    const musicRow = () => rows.find(item => item.plan && !excluded.has(item.idea.name));
    error.textContent = message;
    const includedMusic = () => musicRow()?.plan;
    const create = button(
      'Create',
      () =>
        run(async () => {
          if (!active()) return;
          const bases = newBases(rows, excluded);
          const music = musicRow();
          if (music) bases.push(music);
          try {
            canCreate(active);
            const combined =
              bases.length > 1 ||
              links(rows, excluded).length ||
              (music && music.plan.step !== 'ready');
            if (
              !(await reviewBaseManagers(bases, active, combined ? create.textContent : undefined))
            )
              return;
          } catch (e) {
            if (active()) error.textContent = e.message;
            return;
          }
          const build = beginBuild(hq, dialog, active);
          const record = ref => {
            const known = team.data.refs.some(previous => previous.id === ref.id);
            saveReceipt(ref);
            const signal = roots?.find(row => row.key === ref.folder)?.observation;
            if (signal && !known) firstTeam(hq).observations.set(ref.id, signal);
            if (!known) build.added(ref.id);
          };
          let issue;
          try {
            canCreate(active);
            await checkMap(rows, excluded, hq);
            canCreate(active);
            const linkRequest = setup.begin(rows, excluded, startAt, adding);
            const folders = links(rows, excluded);
            if (folders.length) {
              status.textContent = 'Linking your folders…';
              build.progress('Setting up your map…', status.textContent);
              try {
                issue = await linkReviewed(hq, folders, record, linkRequest);
              } catch {
                issue =
                  'Couldn’t confirm folder setup. Check the saved links below before continuing.';
              }
              if (issue) setup.failedLinks();
              if (!active()) return;
            }
            if (!issue) {
              const { added, problem, failed } = await createReviewed(
                rows,
                excluded,
                hq,
                active,
                title => {
                  status.textContent = 'Creating ' + title + '…';
                  build.progress('Setting up your map…', status.textContent);
                },
                record,
                setup.pending
              );
              if (failed) setup.failed(failed);
              if (problem)
                issue =
                  (added.length ? 'Added ' + added.map(ws => ws.name).join(', ') + '. ' : '') +
                  problem;
            }
            const plan = includedMusic();
            if (!issue && plan && active()) {
              try {
                const { idea, target } = musicRow();
                await recheckDestination(idea, hq, target);
                const home = await setUpMusic(
                  hq,
                  { ...plan, request: setup.musicRequest, manager: musicRow().manager },
                  active,
                  (title, detail) => {
                    status.textContent = title;
                    build.progress(title, detail);
                  }
                );
                record(home);
                if (active()) rememberSurvey(home.id, scanToken);
              } catch (e) {
                setup.failed(musicRow().idea.name);
                if (active()) resumeMusic(hq, true);
                issue = e.message;
              }
            }
          } catch (e) {
            issue = e.message;
          } finally {
            await build.finish();
          }
          if (!active()) return;
          if (issue) return preview(issue);
          if (surface.fromAddBase && team.data.refs.length === 1 && team.data.refs[0].music)
            return done();
          await ready();
        }),
      true
    );
    const nextStep = () => {
      setup.clear();
      return team.data.refs.length ? run(ready) : style(() => run(() => preview()));
    };
    const next = button(
      team.data.refs.length ? 'Meet your team' : adding ? 'Done' : 'Working style',
      nextStep,
      true
    );
    actions.append(button('Back', pick), create, next);
    const alone = button('Continue without creating', nextStep);
    left.replaceChildren(alone);
    const update = () => {
      const linked = links(rows, excluded).length;
      const plan = includedMusic();
      const bases = newBases(rows, excluded).length + Number(!!plan);
      const n = bases + linked;
      const existing = new Set(
        rows
          .filter(item => !item.problem && (baseKind(item.target?.kind) || item.existing))
          .map(item => item.target?.id || item.existing.workspace_id)
      ).size;
      totals.textContent = [
        bases ? count(bases, 'new Base') : '',
        linked ? count(linked, 'folder link') : '',
        existing ? count(existing, 'existing destination') : '',
        !n ? 'Nothing new selected' : ''
      ]
        .filter(Boolean)
        .join(' · ');
      create.textContent =
        plan && (plan.step !== 'ready' || n === 1)
          ? musicAction(plan, n === 1 ? 'Base' : 'my map')
          : linked
            ? bases
              ? 'Set up my map'
              : 'Link ' + count(linked, 'folder')
            : 'Create ' + count(bases, 'Base');
      create.hidden = alone.hidden = n === 0;
      create.disabled = rows.some(
        row => row.target?.twin && !row.startFresh && !excluded.has(row.idea.name)
      );
      next.hidden = n > 0;
    };
    function visit(idea, target, place) {
      return button('Open ' + placeLabel(place.kind), () =>
        run(async () => {
          const current = await recheckDestination(idea, hq, target);
          if (active()) location.assign(current.matches.find(match => match.id === place.id).url);
        })
      );
    }
    for (const {
      idea,
      target,
      problem,
      folder,
      existing,
      plan,
      card,
      saved,
      pending,
      reviewLocation,
      failed
    } of rows) {
      if (problem) {
        const entry = row(idea.name, 'Needs review · ' + problem, idea);
        entry.append(
          button(reviewLocation ? 'Review location' : 'Retry', () =>
            run(() => {
              if (reviewLocation) {
                setup.reviewLocation(idea.folder);
                chosen.set(
                  idea.name,
                  folderIdeas().find(item => item.folder === idea.folder)
                );
              }
              return preview();
            })
          )
        );
        if (idea.id === 'audio')
          entry.append(
            button('Finish later', () => {
              resumeMusic(hq, true);
              excluded.add(idea.name);
              pick();
            })
          );
        continue;
      }
      if (existing) {
        row(
          idea.name,
          (saved ? 'Saved · Linked in place · ' : 'Already linked · ') + existing.path,
          idea
        );
        continue;
      }
      if (target?.kind === 'conflict' || target?.kind === 'ambiguous') {
        row(
          idea.name,
          target.kind === 'conflict'
            ? 'Name in use. Choose a different name or visit the existing place.'
            : 'Several Bases match. Choose one to visit. Nothing will be added.',
          idea
        );
      }
      for (const place of target?.matches || []) {
        const label =
          place.id === target.id
            ? saved
              ? 'Saved · '
              : 'Already on your map · Existing '
            : 'Visit only · ';
        const entry = row(
          place.name,
          label + placeLabel(place.kind) + ' · ' + place.url.split('?')[0],
          idea
        );
        entry.append(visit(idea, target, place));
      }
      if (target && !['new', 'new-music'].includes(target.kind)) {
        if (target.kind === 'music') resumeMusic(hq, false);
        continue;
      }
      const entry = row(folder ? idea.name : (plan?.name || idea.name) + ' Base', '', idea);
      let trash;
      if (target?.twin) {
        const choice = rows.find(item => item.idea === idea);
        trash = node('div');
        const label = node('label', '', 'first-option');
        const approve = node('input');
        approve.type = 'checkbox';
        approve.onchange = () => {
          choice.startFresh = approve.checked;
          update();
        };
        label.append(approve, node('span', 'Start fresh with ' + idea.name));
        trash.append(node('p', twinWarning(target.twin), 'first-scope'), label);
        body.append(trash);
      }
      if (card) body.append(card);
      const toggle = button('', () => {
        if (excluded.has(idea.name)) excluded.delete(idea.name);
        else excluded.add(idea.name);
        if (plan) resumeMusic(hq, excluded.has(idea.name));
        paint();
        update();
      });
      function paint() {
        const held = excluded.has(idea.name);
        if (card) card.hidden = held;
        if (trash) trash.hidden = held;
        toggle.textContent = held ? 'Include' : plan ? 'Finish later' : 'Leave out';
        toggle.setAttribute('aria-label', toggle.textContent + ' ' + idea.name);
        entry.classList.toggle('first-held', held);
        const detail = held
          ? plan
            ? 'Resume from First steps'
            : 'Left off the map'
          : plan
            ? '0 songs · 0 linked folders'
            : folder
              ? 'Link in place · ' + folder.path
              : 'New Base · Choose a manager next · 0 projects · 0 linked folders';
        entry.querySelector(':scope > div > span').textContent =
          (pending && !held ? (failed ? 'Failed · Review to retry · ' : 'Pending · ') : '') +
          detail;
      }
      entry.append(toggle);
      paint();
    }
    body.append(
      node(
        'p',
        places.length
          ? 'Choose a manager for each new Base. Files stay in place. Managers need separate permission to explore a folder.'
          : musicRow()
            ? 'Meet your Music Portfolio Manager next. You decide which folders to link. No songs or projects will be created.'
            : 'Choose a manager for each new Base before creating it. Guided setup is optional.',
        'first-scope'
      )
    );
    update();
  }
  function backToTeam() {
    return run(ready);
  }
  async function ready() {
    setup.clear();
    draft?.save(state.index);
    team.save('team');
    screen(
      'team',
      team.data.refs.length === 1 ? 'Meet your manager' : 'Meet your team',
      'Checking your workspaces…'
    );
    left.replaceChildren(button('View map', () => dialog.close()));
    await reviewTeam(
      { ...surface, summary, status, run },
      hq,
      team,
      drafts,
      active,
      joined => (team.data.refs.some(ref => ref.folder) ? done() : style(backToTeam, joined)),
      adding
        ? 'Done'
        : team.data.refs.some(ref => ref.folder)
          ? 'See my first step'
          : 'Working style'
    );
  }
  async function scan() {
    if (controller || !active() || dialog.dataset.step !== 'approval') return;
    scanToken = undefined;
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
      const result = await scanWorkspaceHints(
        hq,
        pending.signal,
        progress => {
          if (!current()) return;
          if (progress.total) {
            bar.max = progress.total;
            bar.value = progress.done;
          }
          status.textContent = progress.waiting
            ? 'Your computer may be asking for permission to open a folder.'
            : 'Checking names and project types locally.';
        },
        token => {
          if (current()) scanToken = token;
        }
      );
      if (!current()) return;
      roots = result.end === 'stopped' ? undefined : result.roots;
      if (!roots) chosen = manualChoices;
      hints = result.end === 'stopped' ? [] : result.ideas;
      notice =
        result.end === 'limit'
          ? 'The scan reached its time limit. These results may be incomplete.'
          : result.end === 'stopped'
            ? 'The scan stopped. You can still choose activities.'
            : !hints.length
              ? 'I didn’t find any projects. Uncheck any folders you don’t want, or choose an interest.'
              : '';
    } catch {
      if (!current()) return;
      roots = undefined;
      chosen = manualChoices;
      hints = [];
      notice = 'I couldn’t finish the scan. You can still choose activities.';
    }
    pick();
  }
  if (styleOnly) style(done);
  else if (setup.current && setup.current.adding === adding) {
    for (const idea of setup.choices()) {
      chosen.set(idea.name, idea);
      if (!idea.id && !idea.folder) custom.push(idea);
    }
    void run(() => preview('Setup was interrupted. Review what’s saved and what remains.'));
  } else if (adding && Number.isInteger(ownerTeam.data.adding)) void run(ready);
  else if (adding && resume) {
    const idea = { id: 'audio', name: 'Music Production' };
    chosen.set(idea.name, idea);
    void run(() => preview());
  } else if (adding) manual();
  else if (team.data.stage === 'team') void run(ready);
  else if (resumed) style(team.data.refs.length ? backToTeam : pick);
  else if (surface.automatic) {
    // Only a fresh handoff from the Vault decision starts here. The
    // interrupted interview, setup, team and style branches above win.
    dialog.close();
    openCategories(hq, surface.justSelectedVault);
  } else welcome();
}

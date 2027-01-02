import { filePlans } from './goal-plans.js';
import { musicCopy, previewMusic } from './idea-music.js';
import { projectCopy, projectQuestion, projectActions } from './idea-project.js';
import { categoryRequest, invalidateIdeas } from './category-places.js';
import { button, node } from './personal-vault.js';

// Curated prompts and exercises. Editing stays in this card, outside the
// chat composer, its autosaved draft and the normal model/tool send path.
const general = {
  manage: [
    'Make a short list',
    'Help me pick one priority for today.',
    'List three open items. Circle the one that unblocks someone else. Write down what you can finish in the next 15 minutes.'
  ],
  improve: [
    'Make a routine easier',
    'Help me simplify something I do often.',
    'Write out the last time you did it. Cross out one unnecessary step and turn the next repetitive one into a reusable checklist.'
  ],
  create: [
    'Sketch a small project',
    'Help me turn an idea into a first draft.',
    'Pick one person to make it for. Sketch what they would see first, then build just enough to get their reaction.'
  ]
};
const topics = {
  software: {
    manage: [
      'Plan a release',
      'Help me scope a small software release.',
      'Write the release in one sentence. List one change it needs, one way to test it and one thing that can wait.'
    ],
    improve: [
      'Trace a bug',
      'Help me narrow down a bug.',
      'Note what you expected and what happened. Find the smallest input that repeats it and change one variable at a time.'
    ],
    create: [
      'Build a tiny tool',
      'Help me design a tool for a repetitive job.',
      'Write an example input and the exact output you want. Build a read-only version for one example before adding options.'
    ]
  },
  music: {
    manage: [
      'Rediscover a favorite',
      'Help me organize music I want to revisit.',
      'Choose five tracks you want to hear again. Give the list a name that tells you when to play it.'
    ],
    improve: [
      'Listen for a detail',
      'Help me hear a familiar track differently.',
      'Listen once for the rhythm and once for the space between sounds. Note the moment that changes the mood.'
    ],
    create: [
      'Make a mixtape',
      'Help me put together a playlist for a particular mood.',
      'Pick an opener, two songs that build momentum, one unexpected turn and a quiet closer.'
    ]
  },
  'music production': {
    manage: [
      'Choose a session',
      'Help me prioritize unfinished songs.',
      'List three songs and one missing piece for each. Choose the one you could share after a single session.'
    ],
    improve: [
      'Finish one song',
      'Help me get a rough mix together.',
      'Balance the loudest section, play it quietly, then choose one fix before exporting a rough mix.'
    ],
    create: [
      'Try a new arrangement',
      'Help me sketch an arrangement.',
      'Make two contrasting sections with the same instruments. Change the rhythm in the second and try a short pause between them.'
    ]
  }
};
const titles = { manage: 'Manage', improve: 'Improve', create: 'Create' };
const art = {
  plan: 'calendar-check',
  project: 'folder2-open',
  music: 'music-note-beamed',
  manage: 'collection',
  improve: 'sliders',
  create: 'pencil-square'
};

export function starterCopy(idea) {
  if (idea.goal) {
    const plan = filePlans(idea.category).find(row => row.key === idea.goal);
    return {
      title: plan.title,
      prompt: plan.detail,
      tip: plan.steps.join(' '),
      why: 'A starting plan for ' + idea.category + '.'
    };
  }
  if (idea.music) return musicCopy(idea);
  if (idea.project) return projectCopy(idea.project);
  const name = idea.category;
  let key = name?.toLowerCase().trim().replace(/\s+/g, ' ');
  if (key === 'software development') key = 'software';
  if (key === 'music production' && !idea.confirmed) key = 'music';
  const copy = topics[key]?.[idea.kind];
  const [title, prompt, tip] = copy || general[idea.kind];
  const why = !name
    ? 'A starting point anyone can try.'
    : idea.confirmed
      ? 'You confirmed ' + name + '.'
      : 'You chose to explore ' + name + '. This label was suggested locally.';
  return { title, prompt: !copy && name ? name + ' — ' + prompt : prompt, tip, why };
}

export function starterRows(ideas, category) {
  if (category)
    return ideas.filter(i => i.category === category && (titles[i.kind] || i.kind === 'plan'));
  const starters = ideas.filter(i => titles[i.kind]);
  const confirmed = [...new Set(starters.filter(i => i.confirmed).map(i => i.category))];
  return Object.keys(titles)
    .map((kind, n) =>
      starters.find(
        i =>
          i.kind === kind &&
          i.category === (confirmed.length ? confirmed[n % confirmed.length] : undefined)
      )
    )
    .filter(Boolean);
}

export function savedForCategory(ideas, category) {
  return ideas.filter(
    idea =>
      idea.saved &&
      (!category || idea.category === category || idea.project?.categories.includes(category))
  );
}

export function starterBrowser({
  host,
  hq,
  assistant,
  current,
  category,
  onCategoryChange,
  onDecision,
  filterSlot,
  prepareProject,
  reveal,
  canReview,
  saved,
  hide
}) {
  const active = () => host.isConnected && current();
  let view;
  let productionGoal = false;
  let version = 0;
  const read = (id, review_project, decision) =>
    categoryRequest(hq, 'ideas', {
      revision: view?.revision,
      idea: {
        assistant_id: assistant.assistant_id,
        choices: view?.choices,
        decision,
        id,
        review_project,
        production_goal: productionGoal
      }
    });
  function problem() {
    if (active())
      host.replaceChildren(node('p', 'Couldn’t verify these ideas. Reopen Ideas to try again.'));
  }
  async function check(idea, next, review) {
    if (!active()) return;
    const attempt = ++version;
    try {
      const fresh = await read(idea.id, review);
      if (active() && version === attempt && fresh.id === idea.id) await next(fresh);
    } catch {
      if (version === attempt) problem();
    }
  }
  async function decide(idea, decision) {
    if (!active()) return;
    const attempt = ++version;
    host.replaceChildren(node('p', 'Updating local ideas…'));
    try {
      await read(idea.id, false, decision);
      invalidateIdeas();
      onDecision?.();
      if (active() && attempt === version) await load(true);
    } catch {
      if (attempt === version) problem();
    }
  }
  function controls(idea, title) {
    const actions = node('div', '', 'pa-starter-options');
    const save = button(
      idea.saved ? 'Unsave' : 'Save',
      () => void decide(idea, idea.saved ? 'unsave' : 'save')
    );
    save.prepend(node('i', '', idea.saved ? 'bi bi-bookmark-fill' : 'bi bi-bookmark'));
    const dismiss = button('Dismiss', () => void decide(idea, 'dismiss'));
    for (const b of [save, dismiss]) b.setAttribute('aria-label', b.textContent + ' ' + title);
    actions.append(save, dismiss);
    return actions;
  }
  function focus(el) {
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    reveal(el);
  }
  function edit(idea) {
    if (idea.music)
      return previewMusic({
        host,
        hq,
        idea,
        check,
        active,
        canReview,
        hide,
        focus,
        controls: controls(idea, musicCopy(idea).title),
        back: () => {
          productionGoal = false;
          void load(true);
        }
      });
    const { title, prompt, tip, why } = starterCopy(idea);
    const heading = node('h4', title);
    const label = node('label', 'What would you like help with?');
    const field = node('textarea');
    field.maxLength = 1000;
    field.rows = 3;
    field.value = prompt;
    const help = idea.project && projectQuestion(idea.project, field);
    label.append(field);
    const result = node('div', '', 'pa-starter-result');
    result.setAttribute('aria-live', 'polite');
    const go = button('Show my next step', () => {
      const text = field.value.trim();
      if (!text) return field.focus();
      void check(idea, () => {
        if (field.value.trim() !== text) return;
        const title = node('strong', 'Your next step');
        const plan =
          text + '\n\n' + (help ? projectCopy(idea.project, help.selectedIndex).tip : tip);
        const copy = button('Copy plan', () =>
          check(idea, async () => {
            try {
              await navigator.clipboard.writeText(plan);
              copy.textContent = 'Copied';
            } catch {
              copy.textContent = 'Select the text to copy';
            }
          })
        );
        result.replaceChildren(title, node('p', plan), copy);
        focus(title);
      });
    });
    field.oninput = () => {
      version++;
      result.replaceChildren();
      go.disabled = !field.value.trim();
    };
    const actions = node('div', '', 'pa-ideas-actions');
    actions.append(
      button(saved ? '← Saved ideas' : '← All ideas', () => void load(true)),
      go
    );
    host.replaceChildren(
      heading,
      node('p', why),
      ...(help ? [node('small', idea.project.path), help] : []),
      label,
      node(
        'small',
        'Local exercise with ' +
          assistant.display_name +
          '. Only this card uses your edits. Nothing goes to a model or memory.'
      ),
      actions,
      result
    );
    host.append(controls(idea, title));
    if (idea.project)
      host.append(projectActions({ idea, check, active, canReview, prepareProject, hide, focus }));
    focus(heading);
  }
  function row(idea, sharedReason) {
    const { title, why, prompt } = starterCopy(idea);
    const action = button('', () => void check(idea, edit));
    const icon = node('i', '', 'bi bi-' + art[idea.kind]);
    icon.setAttribute('aria-hidden', 'true');
    const text = node('span');
    const preview = idea.music ? 'Track your songs, sessions and mixes in one place.' : prompt;
    text.append(
      node(
        'small',
        titles[idea.kind] || (idea.goal ? 'Plan' : idea.music ? 'Preview Base' : 'Project')
      ),
      node('strong', title),
      node('small', idea.project ? idea.project.path : sharedReason === why ? preview : why)
    );
    action.className = 'pa-starter ' + idea.kind;
    action.append(icon, text, node('i', '', 'bi bi-chevron-right'));
    const tile = node('div', '', 'pa-starter-tile');
    tile.append(action, controls(idea, title));
    host.append(tile);
  }
  async function load(restore = false) {
    const attempt = ++version;
    host.replaceChildren(node('p', 'Checking local ideas…'));
    try {
      const data = await read();
      if (!active() || attempt !== version) return;
      view = data;
      const filter = node('select');
      filter.setAttribute('aria-label', 'Ideas by category');
      filter.add(new Option(saved ? 'All categories' : 'For you', ''));
      const names = view.categories || [];
      for (const name of names) filter.add(new Option(name, name));
      if (category && !names.includes(category)) return problem();
      filter.value = category || '';
      filter.onchange = () => {
        category = filter.value;
        onCategoryChange(category);
        void load(true);
      };
      const heading = filterSlot
        ? host
        : node('h4', saved ? 'Saved ideas' : 'Explore with ' + assistant.display_name);
      host.replaceChildren();
      if (filterSlot) filterSlot.replaceChildren();
      else host.append(heading);
      if (names.length) (filterSlot || host).append(filter);
      if (saved) {
        host.append(
          node('small', 'Saved on this device. Edits and Assistant memory stay separate.')
        );
        const kept = savedForCategory(view.ideas, category);
        for (const idea of kept) row(idea);
        if (!kept.length)
          host.append(
            node(
              'p',
              'No saved ideas' +
                (category ? ' for ' + category : '') +
                ' yet. Choose Save on a starter to keep it here.'
            )
          );
        if (restore) focus(heading);
        return;
      }
      const base = view.ideas.find(i => i.music);
      const starters = starterRows(view.ideas, category);
      // A category often supplies the same explanation for every starter.
      // In the dialog give it once and show what each exercise does instead.
      const reason = filterSlot && category && starters.length && starterCopy(starters[0]).why;
      if (reason) host.append(node('small', reason));
      if (base && (productionGoal || !category || base.category === category)) row(base, reason);
      if (view.partial && (!category || view.partial.includes(category)))
        host.append(node('small', 'Partial First Look results. Some folders couldn’t be checked.'));
      for (const idea of view.ideas)
        if (idea.project && (!category || idea.project.categories.includes(category))) row(idea);
      for (const [name, links] of Object.entries(view.unverified || {})) {
        if (!category || category === name)
          host.append(
            node('small', 'Links to review in ' + name + ' First Look: ' + links.join(', '))
          );
      }
      for (const idea of starters) row(idea, reason);
      if (category && !host.querySelector('.pa-starter'))
        host.append(node('p', 'No more ideas for ' + category + ' right now.'));
      if (
        !view.music_dismissed &&
        !base &&
        (!category || /^music( production)?$/i.test(category))
      ) {
        const goal = button('I’m making several songs. Help me track them.', () => {
          productionGoal = true;
          void load(true);
        });
        const goals = node('div', '', 'pa-ideas-notice');
        goals.append(node('p', 'Choose a goal for this visit'), goal);
        host.append(goals);
      }
      if (restore) focus(heading);
    } catch {
      if (attempt === version) problem();
    }
  }
  void load();
}

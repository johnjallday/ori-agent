import { categoryRequest } from './category-places.js';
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
const art = { manage: 'collection', improve: 'sliders', create: 'pencil-square' };

export function starterCopy(idea) {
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
  const starters = ideas.filter(i => titles[i.kind]);
  if (category) return starters.filter(i => i.category === category);
  const confirmed = [...new Set(starters.filter(i => i.confirmed).map(i => i.category))];
  return Object.keys(titles)
    .map((kind, n) =>
      starters.find(i => i.kind === kind && i.category === confirmed[n % confirmed.length])
    )
    .filter(Boolean);
}

export function starterBrowser({ host, hq, assistant, current, category, reveal }) {
  const active = () => host.isConnected && current();
  let view;
  let version = 0;
  const read = id =>
    categoryRequest(hq, 'ideas', {
      revision: view?.revision,
      idea: { assistant_id: assistant.assistant_id, id }
    });
  function problem() {
    if (active())
      host.replaceChildren(node('p', 'Couldn’t verify these ideas. Reopen Ideas to try again.'));
  }
  async function check(idea, next) {
    if (!active()) return;
    const attempt = ++version;
    try {
      const fresh = await read(idea.id);
      if (active() && version === attempt && fresh.id === idea.id) next(fresh);
    } catch {
      if (version === attempt) problem();
    }
  }
  function focus(el) {
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    reveal();
  }
  function edit(idea) {
    const { title, prompt, tip, why } = starterCopy(idea);
    const heading = node('h4', title);
    const label = node('label', 'What would you like help with?');
    const field = node('textarea');
    field.maxLength = 1000;
    field.rows = 3;
    field.value = prompt;
    label.append(field);
    const result = node('div', '', 'pa-starter-result');
    result.setAttribute('aria-live', 'polite');
    const go = button('Show my next step', () => {
      const text = field.value.trim();
      if (!text) return field.focus();
      void check(idea, () => {
        if (field.value.trim() !== text) return;
        const title = node('strong', 'Your next step');
        const plan = text + '\n\n' + tip;
        const copy = button('Copy plan', async () => {
          try {
            await navigator.clipboard.writeText(plan);
            copy.textContent = 'Copied';
          } catch {
            copy.textContent = 'Select the text to copy';
          }
        });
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
      button('← All ideas', () => void load(true)),
      go
    );
    host.replaceChildren(
      heading,
      node('p', why),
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
    focus(heading);
  }
  function row(idea) {
    const { title, why } = starterCopy(idea);
    const action = button('', () => void check(idea, edit));
    const icon = node('i', '', 'bi bi-' + art[idea.kind]);
    icon.setAttribute('aria-hidden', 'true');
    const text = node('span');
    text.append(node('small', titles[idea.kind]), node('strong', title), node('small', why));
    action.className = 'pa-starter ' + idea.kind;
    action.append(icon, text, node('i', '', 'bi bi-chevron-right'));
    host.append(action);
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
      filter.add(new Option('For you', ''));
      const names = new Set(view.ideas.map(i => i.category).filter(Boolean));
      for (const name of names) filter.add(new Option(name, name));
      if (!names.has(category)) category = '';
      filter.value = category;
      filter.onchange = () => {
        category = filter.value;
        void load(true);
      };
      const heading = node('h4', 'Explore with ' + assistant.display_name);
      host.replaceChildren(heading);
      if (names.size) host.append(filter);
      for (const idea of starterRows(view.ideas, category)) row(idea);
      if (restore) focus(heading);
    } catch {
      if (attempt === version) problem();
    }
  }
  void load();
}

import { goalsFor, production } from './goal-plans.js';
import { firstLook, portraitFor } from './category-first-look.js';
import { button, icon, node } from './personal-vault.js';

function symbol(name) {
  if (/music|recording/i.test(name)) return 'music-note-beamed';
  if (/design|writing/i.test(name)) return 'pencil';
  if (/software|development/i.test(name)) return 'code-slash';
  if (/social/i.test(name)) return 'chat-dots';
  if (/tax|finance/i.test(name)) return 'receipt';
  if (/trading/i.test(name)) return 'graph-up-arrow';
  return 'bookmark';
}

function intro(hq, copy) {
  const lead = node('div', '', 'hc-speaker');
  lead.append(portraitFor(hq), node('p', copy));
  return lead;
}

function option(title, detail, glyph, open) {
  const row = button('', open);
  row.className = 'hc-option';
  row.setAttribute('aria-label', title);
  const art = node('i', '', 'bi bi-' + glyph);
  art.setAttribute('aria-hidden', 'true');
  const text = node('span');
  text.append(node('strong', title));
  if (detail) text.append(node('small', detail));
  row.append(art, text, icon('next'));
  return row;
}

export function interests({ screen, hq, body, actions, finish }, names, manage, select) {
  screen('What would you like help with first?', '', 'First steps · Categories');
  const grid = node('div', '', 'hc-options hc-interests');
  for (const name of names) grid.append(option(name, '', symbol(name), () => select(name)));
  const note = node('small', 'Choosing an interest won’t scan folders or change Assistant memory.');
  note.prepend(icon('locked'), ' ');
  const copy = names.length === 1 ? 'Your category is saved' : 'Your categories are saved';
  body.append(intro(hq, copy + ' on this device. Choose where to start.'), grid, note);
  const edit = button('Manage categories', manage);
  edit.className = 'hc-link';
  actions.append(edit, button('Skip for now', finish));
}

// Everything here belongs to a single visit. In particular a personal
// goal never enters the chat composer, a provider payload or a bookmark.
export function chooseGoal(settings, name, other) {
  const { screen, body, actions, hq, finish } = settings;
  const section = 'First steps · ' + name;
  const goals = goalsFor(name);
  let draft = '';
  function menu() {
    screen(
      production(name) ? 'What’s next for your music?' : 'What would you like to do?',
      '',
      section
    );
    const list = node('div', '', 'hc-options');
    for (const goal of goals) {
      list.append(
        option(goal.title, goal.detail, goal.glyph, () => {
          if (!goal.files) return plan(goal);
          firstLook({ ...settings, back: menu, goal, plan: () => plan(goal) }, name);
        })
      );
    }
    body.append(intro(hq, 'Choose a starting point or tell me what you have in mind.'), list);
    actions.append(button('Other interests', other), button('I have a different goal', custom));
  }
  function custom() {
    screen(
      'What do you have in mind?',
      'Your draft stays here. Nothing goes to a model or Assistant memory.',
      section
    );
    const label = node('label', 'Your goal');
    const field = node('textarea');
    field.maxLength = 500;
    field.rows = 4;
    field.value = draft;
    field.placeholder = 'I’d love to…';
    const start = button(
      'Outline my next step',
      () =>
        plan({
          key: 'custom',
          title: 'My next step',
          steps: [
            'Describe what “done” looks like in one sentence.',
            'Choose one small action you can finish in 15 minutes.',
            'Write down when you’ll start and what you’ll need.'
          ]
        }),
      true
    );
    field.oninput = () => {
      draft = field.value;
      start.disabled = !draft.trim();
    };
    start.disabled = !draft.trim();
    label.append(field);
    body.append(label);
    actions.append(button('Other goals', menu), start);
    field.focus();
  }
  function plan(goal) {
    const personal = goal.key === 'custom';
    screen(goal.title, '', section);
    const steps = node('ol', '', 'hc-plan');
    for (const text of goal.steps) steps.append(node('li', text));
    body.append(
      intro(
        hq,
        personal ? draft.trim() : 'Here’s a starting plan you can try today. No folders needed.'
      ),
      steps
    );
    if (personal) body.append(button('Edit goal', custom));
    actions.append(button('Other goals', menu), button('Done', finish, true));
  }
  menu();
}

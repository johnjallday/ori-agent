import { api, button, node } from './personal-vault.js';
import { interestIcon } from './workspace-discovery.js';

export const replyStyles = [
  { title: 'Keep it short', line: 'Give me a brief, direct answer with one clear next step.' },
  { title: 'Walk me through it', line: 'Break the work into small steps I can follow in order.' },
  { title: 'Show me options', line: 'Compare a few options and tell me which one you recommend.' },
  {
    title: 'Talk it through',
    line: 'Start with one focused question to help me decide what to do.'
  }
];
const examples = {
  audio: [
    'I have 20 minutes to work on a song. Where should I start?',
    'Record a rough chorus. Mix later.',
    'Warm up for 5 minutes, record for 10, then spend 5 picking your best take.',
    'Tighten the drums or try a new vocal. I’d sing while the melody’s fresh.',
    'Which part feels unfinished to you, the lyrics or the sound?'
  ],
  general: [
    'My to-do list is getting out of hand. Where do I start?',
    'Pick one thing due today and give it ten minutes.',
    'Mark what’s due today, pick the most important item, then set a ten-minute timer.',
    'You could start with a quick win or tackle the biggest deadline. I’d start with the deadline.',
    'Is the hard part deciding what matters or finding time to do it?'
  ],
  code: [
    'I want to improve my app this afternoon. Where do I start?',
    'Try signing up as a new user and fix the first thing that slows you down.',
    'Create a test account, walk through signup, then simplify the most confusing step.',
    'You could fix a bug or simplify signup. I’d improve signup so more people get started.',
    'What’s the biggest complaint you’ve heard from someone using your app?'
  ],
  travel: [
    'I have one free afternoon in a new city. What should I do?',
    'Pick one neighborhood and explore it on foot.',
    'Choose a neighborhood, mark a café and a park, then plan a walk between them.',
    'You could visit a museum or take a food walk. I’d take the walk to see more of the city.',
    'Would you rather explore local food, art, or somewhere quiet outdoors?'
  ],
  manuscript: [
    'I’m stuck on the first paragraph. How do I get going?',
    'Skip the opening and write the scene you can picture.',
    'Jot down the key moment, describe it in three sentences, then write a lead-in.',
    'Start with a scene or a question. I’d try a scene so the reader has something to picture.',
    'What’s the one thing you want the reader to feel at the end?'
  ],
  notes: [
    'My notes are scattered everywhere. How do I find things again?',
    'Start with a single index for your most useful notes.',
    'Pick five notes, give each a clear title, then link them from one index.',
    'Try tags or an index. I’d start with an index so you can browse a short list.',
    'When you look for a note, do you usually remember the topic or the project?'
  ],
  corpus: [
    'I have a pile of papers to read. Where should I start?',
    'Read the abstract of the paper closest to your question.',
    'Write down your question, skim the abstracts, then pick two papers to compare.',
    'Read a survey or go straight to an experiment. I’d start with a survey for context.',
    'What question do you want these papers to answer?'
  ],
  learning: [
    'I have ten minutes a day to learn a language. How should I practice?',
    'Say three useful phrases out loud each day.',
    'Review yesterday’s phrases, learn one new phrase, then use it in a sentence.',
    'Try a short recording or flashcards. I’d use a recording to practice pronunciation.',
    'Do you most want to understand conversations or feel comfortable speaking?'
  ],
  finance: [
    'What’s a simple way to keep track of receipts?',
    'Keep this month’s receipts in one place.',
    'Gather the receipts, sort them by month, then label each group.',
    'Group by month or by shop. I’d start with months so you can find recent purchases.',
    'What do you usually need a receipt for when you go looking for one?'
  ]
};
export function sampleTopics(selected) {
  const related = selected.map(idea => idea.id).filter(id => Object.hasOwn(examples, id));
  return [...new Set([...related, 'general', ...Object.keys(examples)])];
}

// The interview records one reviewed preference for Personal HQ. The example,
// activity names and scan evidence never become rows or global preferences.
export function styleRequest(index, stateVersion) {
  const style = replyStyles[index];
  if (!style) throw new Error('Select a reply first.');
  return {
    state_version: stateVersion,
    request_id: crypto.randomUUID(),
    rows: [
      {
        row_id: 'communication',
        category: 'how_you_work',
        destination: 'personal_hq',
        text: style.line
      }
    ]
  };
}

// Only keep a resume marker and the optional radio choice in this tab.
export function styleDraft(hq) {
  const key = 'ori.firstSteps.style.v1.' + hq;
  return {
    read() {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw === 'start') return { index: null };
        if (raw !== null && replyStyles[Number(raw)]) return { index: Number(raw) };
      } catch {
        /* The interview still works in this tab. */
      }
      return null;
    },
    save(index) {
      try {
        sessionStorage.setItem(key, index == null ? 'start' : String(index));
      } catch {
        /* Session storage is optional. */
      }
    },
    clear() {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* No browser draft to clear. */
      }
    }
  };
}

export function replyPicker(
  { body, actions, summary, run },
  { name, selected, draft, state, version, active, finish, back, skip }
) {
  const topics = sampleTopics(selected);
  let example = 0;
  const section = node('div', '', 'first-sample');
  const header = node('div', '', 'first-between');
  const another = button('Try another', () => {
    example = (example + 1) % topics.length;
    display();
  });
  header.append(node('strong', 'Sample question'), another);
  const question = node('div', '', 'first-question');
  question.setAttribute('aria-live', 'polite');
  section.append(header, question);
  const list = node('fieldset', '', 'first-replies');
  list.append(node('legend', 'Pick a reply style', 'visually-hidden'));
  body.append(section, list);
  const line = node('span');
  summary.append(node('b', name + '’s reply style'), line);
  summary.hidden = false;
  const save = button(
    'Save style',
    () =>
      run(async () => {
        if (!active() || state.index == null) return;
        state.request ??= styleRequest(state.index, version);
        const data = await api('/api/personal-assistant/knowledge/interview/save', state.request);
        if (!active()) return;
        if (
          data.interview?.status !== 'completed' ||
          !data.interview.saved_rows?.includes('communication')
        )
          throw new Error(
            'Couldn’t verify that preference. Check your assistant’s memory before trying again.'
          );
        document.dispatchEvent(new CustomEvent('personal-assistant-knowledge-changed'));
        finish();
      }),
    true
  );
  actions.append(button('Back', back), button('Skip for now', skip), save);
  function preview() {
    line.textContent =
      replyStyles[state.index]?.line || 'Choose a reply to see what I’ll remember.';
    save.disabled = state.index == null;
    draft.save(state.index);
  }
  const replies = replyStyles.map(({ title }, index) => {
    const label = node('label', '', 'first-option');
    const input = node('input');
    input.type = 'radio';
    input.name = 'first-reply';
    input.checked = state.index === index;
    input.onchange = () => {
      state.index = index;
      state.request = null;
      preview();
    };
    const copy = node('span');
    copy.append(node('b', title));
    const response = node('span');
    copy.append(response);
    label.append(input, copy);
    list.append(label);
    return response;
  });
  function display() {
    const id = topics[example];
    const [prompt, ...answers] = examples[id];
    question.replaceChildren(interestIcon(id), node('span', prompt));
    replies.forEach((entry, i) => (entry.textContent = answers[i]));
  }
  display();
  preview();
}

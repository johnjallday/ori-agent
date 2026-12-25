import { api, button, node } from './personal-vault.js';

export const replyStyles = [
  { title: 'Keep it short', line: 'Give me a brief, direct answer with one clear next step.' },
  { title: 'Walk me through it', line: 'Break the work into small steps I can follow in order.' },
  { title: 'Show me options', line: 'Compare a few options and tell me which one you recommend.' },
  {
    title: 'Talk it through',
    line: 'Start with one focused question to help me decide what to do.'
  }
];

// The assistant's default reply style applies across topics. Keep the same
// examples for everyone, independent of the workspaces explored in Discovery.
export const replyExamples = [
  {
    question: 'My to-do list is too long. Where do I start?',
    replies: [
      'Start with the one thing that can’t wait until tomorrow.',
      'Mark what’s due today, pick the most important item, then give it ten minutes.',
      'You could do the easiest thing first or tackle the closest deadline. I’d start with the deadline.',
      'What would you feel most relieved to cross off today?'
    ]
  },
  {
    question: 'I’m running ten minutes late. What should I say?',
    replies: [
      '“Sorry, I’m running about ten minutes late. Thanks for waiting!”',
      'Start with a quick apology, say when you’ll arrive, then check if that still works.',
      'I’d ask, “Can you wait ten minutes?” If they’re in a rush, offer to reschedule.',
      'Who’s waiting for you?'
    ]
  },
  {
    question: 'I keep losing focus. What can I try?',
    replies: [
      'Put your phone out of reach until you finish one thing.',
      'Clear your desk, silence notifications, then work on one thing for 15 minutes.',
      'Try a short break or a quieter spot. I’d take a break first to clear your head.',
      'What usually pulls your attention away?'
    ]
  }
];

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
  { name, draft, state, version, active, finish, back, skip }
) {
  let example = 0;
  const section = node('div', '', 'first-sample');
  const header = node('div', '', 'first-between');
  const another = button('Try another', () => {
    example = (example + 1) % replyExamples.length;
    display();
  });
  header.append(node('strong', 'Sample question'), another);
  const question = node('div', '', 'first-question');
  question.setAttribute('aria-live', 'polite');
  const icon = node('i', '', 'bi bi-chat-dots discovery-icon');
  icon.setAttribute('aria-hidden', 'true');
  const prompt = node('span');
  question.append(icon, prompt);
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
    const sample = replyExamples[example];
    prompt.textContent = sample.question;
    replies.forEach((entry, i) => (entry.textContent = sample.replies[i]));
  }
  display();
  preview();
}

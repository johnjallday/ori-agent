import {
  api,
  button,
  link,
  node,
  sheet,
  progress,
  remember,
  catalog,
  buildingState,
  statusOf,
  setup
} from './personal-vault.js';
import { iconHTML } from './home-tree-icons.js';
import { checkIn } from './private-controls.js';
import { observePanel } from './observe.js';
import { stationLink } from './workspace-station-link.js';

export const activities = [
  ['day', 'Organize my day', 'Review your Daily Brief and its schedule.', 'calendarCheck'],
  ['files', 'Organize my files', 'Choose which folders to show Ori.', 'folder'],
  ['finance', 'Manage my finances', 'Review a private statement form in HQ.', 'wallet'],
  ['thoughts', 'Organize my thoughts', 'Open My Notes or choose a notebook.', 'note'],
  ['email', 'Stay on top of email', 'Review email setup before connecting.', 'envelope'],
  ['projects', 'Manage my projects', 'Show the assistant a project folder.', 'board'],
  ['other', 'Something else', 'Start a conversation with your assistant.', 'chats']
];
const interview = '/api/personal-assistant/knowledge/interview';
const read = path => api(path).catch(() => null);
export function privateRoute(hq, id) {
  return '/workspace-app#' + encodeURIComponent(hq) + '::' + encodeURIComponent(id) + ':first';
}
export function recapLines({ pa, info, state, access }) {
  const lines = [];
  if (pa?.state === 'active')
    lines.push(`${pa.display_name} is your assistant. Personal HQ is ready.`);
  if (access === 'open' || access === 'locked')
    lines.push('Personal storage selected · ' + (access === 'open' ? 'unlocked' : 'locked'));
  else if (state.deferred) lines.push('Vault setup deferred.');
  else if (state.id) lines.push('Selected Vault unavailable.');
  if (info?.status === 'completed' && Array.isArray(info.saved_rows))
    lines.push(`Interview complete · ${info.saved_rows.length} saved`);
  const next = checkIn(pa?.daily_brief);
  if (next) lines.push('Next check-in · Daily Brief: ' + next);
  return lines;
}
export async function recap(hq) {
  const { body, actions, dialog } = sheet('Your setup so far');
  body.textContent = 'Checking saved changes…';
  const state = progress(hq);
  const [assistant, info, list, status] = await Promise.all([
    read('/api/personal-assistant'),
    read(interview),
    catalog().catch(() => []),
    state.id ? statusOf(state.id).catch(() => null) : null
  ]);
  if (!dialog.open) return;
  const pa = assistant?.personal_assistant;
  const lines = recapLines({
    pa: pa?.hq_workspace_id === hq ? pa : null,
    info,
    state,
    access: buildingState(list, state.id, status)
  });
  body.replaceChildren(...lines.map(text => node('p', text, 'pv-result')));
  if (!lines.length) body.textContent = 'Saved changes could not be verified.';
  actions.append(
    button('Done', () => dialog.close(), true),
    button('Choose another activity', () => {
      dialog.close();
      choices(hq);
    }),
    link('Privacy & Controls', '/settings#privacy-controls')
  );
}

async function finance(hq) {
  const { id } = progress(hq);
  const proceed = selected => {
    remember(hq, { step: 'choices' });
    location.assign(privateRoute(hq, selected));
  };
  if (id) {
    const state = buildingState(
      await catalog().catch(() => []),
      id,
      await statusOf(id).catch(() => null)
    );
    if (state === 'open') return proceed(id);
  }
  remember(hq, { step: 'private' });
  setup(hq, proceed);
}

async function start(hq, key, dialog) {
  if (key === 'day') {
    const { status } = await api('/api/personal-hq/status');
    const path = stationLink(status?.workspace?.folder_slug, 'daily-brief');
    if (!status?.valid || status.workspace.id !== hq || !path)
      throw new Error('Daily Brief unavailable. Open Personal HQ to check your schedule.');
    return location.assign(path);
  }
  if (key === 'finance') {
    dialog.close();
    return finance(hq);
  }
  if (key === 'projects') return location.assign('/?quest=show-folder');
  if (key === 'thoughts') return location.assign('/my-notes');
  if (key === 'email') return location.assign('/?setup=email');
  if (key === 'files') {
    const trigger = document.getElementById('cockpitQuickSetup');
    // A completed setup leaves the toolbar but can still be reviewed here.
    const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
    if (!trigger || pa?.state !== 'active' || pa.hq_workspace_id !== hq)
      throw new Error('Quick setup is unavailable. Use Home → Files to choose a folder.');
    dialog.close();
    trigger.click();
    return;
  }
  const panel = window.PersonalAssistantPanel;
  if (!panel?.open) throw new Error('Your assistant is unavailable. Try again from Home.');
  dialog.close();
  panel.open(document.getElementById('personalAssistantLauncher'));
}
export function choices(hq, result) {
  remember(hq, { step: 'choices' });
  const { dialog, heading, body, actions, run } = sheet(
    'Where would you like to start?',
    'First activity'
  );
  const icon = name => iconHTML(name, { size: 20, className: 'pv-activity-icon' });
  heading.classList.add('pv-activity-title');
  heading.insertAdjacentHTML('afterbegin', icon('compass'));
  body.classList.add('pv-choices');
  const activityButtons = new Map();
  for (const [key, label, hint, symbol] of activities) {
    const option = button('', () => run(() => start(hq, key, dialog)));
    option.setAttribute('aria-label', label);
    option.insertAdjacentHTML('afterbegin', icon(symbol));
    option.append(node('strong', label), node('small', hint));
    activityButtons.set(key, option);
    body.append(option);
  }
  void import('./first-team.js')
    .then(({ workspaceStarts }) =>
      workspaceStarts(hq, body, dialog, {
        back: () => choices(hq, result),
        activityButtons,
        result,
        style: async () => {
          const info = await read(interview);
          if (!dialog.open || ['completed', 'deferred'].includes(info?.status)) return;
          actions.append(
            button('Choose reply style', () => {
              dialog.close();
              void firstActivity(hq, { styleOnly: true, result });
            })
          );
        }
      })
    )
    .catch(() => {
      /* Keep the original activities available offline. */
    });
  actions.append(
    button('Optional: Observe in Chrome', () => {
      dialog.close();
      const offer = sheet('Private weekly reflections', 'Optional · Observe');
      const observe = observePanel(hq, 'onboarding');
      offer.body.append(observe);
      offer.actions.append(
        button('Maybe later', () =>
          offer.run(async () => {
            await observe.defer();
            offer.dialog.close();
            choices(hq);
          })
        )
      );
    }),
    button('Review my setup', () => {
      dialog.close();
      void recap(hq);
    })
  );
}
// The priority hint can include a saved focus or mandate. Use a neutral
// example during onboarding without changing the interview in Profile.
export function onboardingQuestions(questions) {
  return questions.map(question =>
    question.id === 'priority'
      ? {
          ...question,
          hint: 'Name one project or goal, for example “Launch my portfolio by March”.'
        }
      : question
  );
}
export async function firstActivity(
  hq,
  { styleOnly = false, result, automatic = false, otherSteps = false } = {}
) {
  if (document.querySelector('.pv-sheet[open], #personalHQInterviewWizard')) return;
  const { step } = progress(hq);
  if (step === 'private')
    return setup(hq, id => {
      remember(hq, { step: 'choices' });
      location.assign(privateRoute(hq, id));
    });
  if (!styleOnly && (step === 'choices' || result)) return choices(hq, result);
  const surface = sheet('First steps', 'Optional interview');
  const { dialog, body, actions } = surface;
  if (!otherSteps) surface.otherSteps = () => firstActivity(hq, { otherSteps: true });
  if (automatic && progress(hq).id) surface.justSelectedVault = true;
  const skip = () => {
    dialog.close();
    choices(hq, result);
  };
  const [info, wizard, discovery] = await Promise.all([
    read(interview),
    import('./personal-assistant-interview-wizard.js'),
    import('./first-interview-discovery.js')
  ]).catch(() => []);
  if (!dialog.open) return;
  if (info?.status === 'completed' || info?.status === 'deferred') return skip();
  if (!info?.questions?.some(q => q.id === 'communication' && q.category === 'how_you_work')) {
    body.append(node('p', 'Interview unavailable. You can return to it in Profile.'));
    actions.append(button('Skip interview', skip));
    return;
  }

  // Preserve a started Profile interview or an interrupted save. A fresh
  // First steps interview never drafts answers to the Profile questions.
  const draft = wizard.loadInterviewDraft(wizard.browserStorage());
  if ((draft && (!draft.hq || draft.hq === hq)) || info.saved_rows?.length) {
    dialog.close();
    await wizard.openInterviewWizard({ ...info, questions: onboardingQuestions(info.questions) });
    const latest = await read(interview);
    if (latest?.status === 'completed' || latest?.status === 'deferred') choices(hq);
    return;
  }
  discovery.discoveryStep(surface, hq, info, skip, undefined, false, styleOnly);
}

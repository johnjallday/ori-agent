import { button, node } from './personal-vault.js';
import { scanWorkspaceHints } from './everyday-folders.js';
import { discoveryView, interestIcon, interestPreferences } from './workspace-discovery.js';

// Evidence is a reason to ask, never an answer. Only these broad, editable
// sentences can enter the interview, after the person confirms the activity.
const prompts = new Map([
  ['audio', ['Are you making music these days?', 'I’m making music.']],
  ['code', ['Are you working on software these days?', 'I’m working on software.']],
  ['notes', ['Are you collecting notes or ideas these days?', 'I’m collecting notes and ideas.']],
  ['manuscript', ['Are you working on a writing project?', 'I’m working on a writing project.']],
  ['corpus', ['Are you doing research these days?', 'I’m doing research.']]
]);

export function discoveryQuestions(ideas, saved) {
  return ideas.flatMap(idea => {
    const prompt = prompts.get(idea.id);
    if (!prompt || saved.some(item => item.id === idea.id && item.disposition)) return [];
    const [question, answer] = prompt;
    return [{ idea, question, answer }];
  });
}

function assistant() {
  return window.PersonalAssistantPanel?._state?.personalAssistant;
}

export function discoveryStep(surface, hq, { interview, skip, handoff }) {
  const { dialog, heading, body, actions } = surface;
  const computer = /Mac/.test(navigator.platform) ? 'Mac' : 'computer';
  const pa = assistant();
  const name = pa?.display_name || 'Your assistant';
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
  progress.append(node('span', '1 of 4 · Discovery'));
  banner.append(avatar, byline, progress);
  dialog.classList.add('first-discovery');
  dialog.querySelector('.pv-eyebrow').replaceWith(banner);
  const art = node('div', '', 'first-art');
  art.setAttribute('aria-hidden', 'true');
  const evidence = node('p', '', 'first-evidence');
  evidence.id = 'first-evidence';
  heading.setAttribute('aria-describedby', evidence.id);
  heading.before(art, evidence);
  heading.tabIndex = -1;
  const status = node('p', '', 'first-status');
  status.setAttribute('role', 'status');
  heading.after(status);
  const footer = node('div', '', 'first-footer');
  footer.append(node('small', 'Optional interview'), button('Skip interview', skip));
  dialog.append(footer);

  let run;
  function stop() {
    run?.abort();
    run = null;
  }
  function owner() {
    const current = assistant();
    return dialog.open && current?.state === 'active' && current.hq_workspace_id === hq ? hq : '';
  }
  function checkOwner(event) {
    const current = event.detail?.personalAssistant;
    if (current?.state !== 'active' || current.hq_workspace_id !== hq) {
      stop();
      dialog.close();
    }
  }
  document.addEventListener('personal-assistant:status', checkOwner);
  dialog.addEventListener(
    'close',
    () => {
      stop();
      document.removeEventListener('personal-assistant:status', checkOwner);
    },
    { once: true }
  );

  function present() {
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
  function screen(title, copy, kind = 'welcome') {
    stop();
    dialog.dataset.step = kind;
    art.replaceChildren();
    evidence.textContent = '';
    heading.textContent = title;
    status.textContent = copy;
    body.replaceChildren();
    actions.replaceChildren();
  }
  function action(label, click, primary) {
    const control = button(label, click, primary);
    actions.append(control);
    return control;
  }
  const manual = () => {
    stop();
    interview();
  };
  function welcome() {
    screen(
      'Let’s find a starting point.',
      'I can look for projects in your home folder, then ask which ones matter to you now.'
    );
    const scope = node('p', '', 'first-scope');
    scope.append(
      node('strong', 'One local scan. '),
      'I’ll check folder names, file types and familiar apps. I won’t read file contents, send data to a model, link folders or save interests.'
    );
    body.append(scope);
    action('Discover on my ' + computer, scan, true);
    action('I’ll tell you', manual);
    present();
  }
  function fallback(message) {
    screen(message, 'You can tell me about a project in your own words or skip the interview.');
    action('I’ll tell you', manual, true);
    action('Back', welcome);
    present();
  }
  function ask(questions, index, limited) {
    const entry = questions[index];
    if (!entry) return fallback('Let’s start with your own words.');
    const { idea, question, answer } = entry;
    screen(
      question,
      limited ? 'The scan reached its time limit. This is a partial result.' : '',
      'finding'
    );
    evidence.textContent = idea.evidence;
    art.append(interestIcon(idea.id));
    action(
      'Yes, I am',
      () => {
        screen('', '', 'preview');
        const artKit = window.OriWorkspaceBuildingArt;
        if (artKit)
          art.innerHTML = artKit.svgForVariant(artKit.journeyVariant(idea.name), {
            context: 'catalog'
          });
        discoveryView({
          title: heading,
          status,
          choices: body,
          actions,
          element: node,
          button: action,
          present,
          owner,
          finish: () => handoff(answer)
        }).preview(
          idea,
          () => ask(questions, index, limited),
          () => interview(answer)
        );
      },
      true
    );
    action('Not right now', () => ask(questions, index + 1, limited));
    action('I’m working on something else', manual).className = 'first-other';
    present();
  }
  async function scan() {
    if (run) return;
    if (!owner())
      return fallback('Your assistant is unavailable. Reopen First steps to try again.');
    screen('Looking at your ' + computer + '…', 'Checking names and project types locally.');
    const controller = new AbortController();
    run = controller;
    const current = () => owner() && run === controller;
    const bar = node('progress');
    bar.setAttribute('aria-label', 'Folders checked');
    body.append(bar);
    action('Stop', welcome);
    action('I’ll tell you', manual);
    present();
    try {
      const result = await scanWorkspaceHints(hq, controller.signal, progress => {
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
      if (result.end === 'stopped') return fallback('The scan stopped.');
      const questions = discoveryQuestions(result.ideas, interestPreferences(hq).saved());
      if (!questions.length)
        return fallback(
          result.end === 'limit'
            ? 'The scan ran out of time.'
            : 'I didn’t find a new starting point.'
        );
      ask(questions, 0, result.end === 'limit');
    } catch {
      if (current()) fallback('I couldn’t finish the scan.');
    }
  }
  welcome();
}

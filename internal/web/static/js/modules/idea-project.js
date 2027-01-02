import { button, node } from './personal-vault.js';
import { workspaceRootURL } from './workspace-routes.js';
import { prepareVisit } from './base-place.js';

const exercises = [
  [
    'Plan the next milestone',
    'Help me choose the next milestone for ',
    'Describe one change someone can try. Write a check that proves it works, then split off the first step you can complete today.'
  ],
  [
    'Triage bugs',
    'Help me prioritize bugs in ',
    'List the steps to reproduce one blocker. Record expected and actual behavior, then choose the smallest failing example as your first check.'
  ],
  [
    'Plan a handoff',
    'Help me hand off ',
    'Write a short handoff with the goal, the last decision and one unresolved question. Ask a teammate to try the first step without help.'
  ]
];

export function projectCopy(project, index = 0) {
  const [choice, prompt, tip] = exercises[index];
  const linked = project.linked
    ? ' · ' +
      project.linked +
      ' verified linked ' +
      (project.linked === 1 ? 'checkout' : 'checkouts')
    : '';
  return {
    title: 'Manage ' + project.name,
    choice,
    prompt: prompt + project.name + '.',
    tip,
    why:
      'First Look found a ' +
      project.marker +
      ' here' +
      linked +
      '. This suggests a project, regardless of when you last worked on it.'
  };
}

export function projectQuestion(project, field) {
  const menu = node('select');
  menu.setAttribute('aria-label', 'Choose project help');
  exercises.forEach(([name], i) => menu.add(new Option(name, String(i))));
  menu.onchange = () => {
    const previous = Number(menu.dataset.choice || 0);
    if (field.value !== projectCopy(project, previous).prompt) {
      menu.value = String(previous);
      field.focus();
      field.setCustomValidity(
        'Keep your edits or restore the original request before switching help.'
      );
      field.reportValidity();
      return;
    }
    menu.dataset.choice = menu.value;
    field.value = projectCopy(project, menu.selectedIndex).prompt;
    field.dispatchEvent(new Event('input'));
  };
  field.addEventListener('input', () => field.setCustomValidity(''));
  return menu;
}

export function projectActions({ idea, check, active, canReview, prepareProject, hide, focus }) {
  const { target, path } = idea.project;
  const box = node('div', '', 'pa-ideas-notice');
  if (target.blocked) {
    box.append(
      node('small', 'Check your map and First Look exclusions before reviewing this project.')
    );
    return box;
  }
  const busy = () => {
    if (canReview()) return false;
    box.replaceChildren(
      node(
        'small',
        'Finish your review, draft or attachment before leaving Ideas. Your chat is unchanged.'
      )
    );
    return true;
  };
  if (target.workspace) {
    box.append(
      button('Open ' + target.name, () => {
        if (!busy())
          void check(idea, fresh => {
            if (busy()) return;
            const now = fresh.project.target;
            if (
              now.workspace !== target.workspace ||
              now.slug !== target.slug ||
              now.name !== target.name
            ) {
              box.replaceChildren(
                node('small', 'The workspace changed. Reopen Ideas to check again.')
              );
              return;
            }
            prepareVisit(now.workspace);
            window.location.assign(workspaceRootURL(now.slug));
          });
      })
    );
    return box;
  }
  const review = button('Review project', () => {
    if (busy()) return;
    void check(idea, fresh => {
      if (fresh.project.target.blocked || fresh.project.target.workspace) {
        box.replaceChildren(node('small', 'Your map changed. Reopen Ideas to check again.'));
        return;
      }
      const heading = node('strong', 'Read project files?');
      const read = button('Read files & review', () => {
        if (busy()) return;
        if (prepareProject && !prepareProject()) {
          box.replaceChildren(
            node('small', 'Finish the current conversation and try again. No files were read.')
          );
          return;
        }
        read.disabled = true;
        void check(
          idea,
          async result => {
            const valid = () => active() && canReview();
            const { revealFolderReview } = await import('./personal-assistant-home.js');
            if (await revealFolderReview(result.offer, valid)) {
              hide();
              // A native dialog keeps the drawer inert until it has closed.
              if (prepareProject)
                document
                  .getElementById('personalAssistantFolderOffer')
                  ?.focus({ preventScroll: true });
            } else if (active())
              box.replaceChildren(
                node('small', 'Check your project review in the Assistant panel.')
              );
          },
          true
        );
      });
      box.replaceChildren(
        heading,
        node('p', path),
        node(
          'p',
          'Ori will read the README, instructions, Git metadata and build files in this folder locally. The review keeps setup details in Ori. Nothing runs or goes to a model. Creating a workspace, linking the folder and hiring require another choice.'
        ),
        button('Not now', () => {
          box.replaceChildren(review);
          review.focus();
        }),
        read
      );
      focus(heading);
    });
  });
  box.append(node('p', 'Optional setup for this project only.'), review);
  return box;
}

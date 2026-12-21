// "When to help": one choice for this person's Downloads, saved by the server
// and the same from every workspace that links the folder. Below it, Chrome's
// connection (downloads-browser.js), which changes none of the modes, then
// this workspace's suggestions: its own switch and list.
import { ARRIVAL, MANUAL, RETURN, downloadsHelp } from './downloads-help.js';
import { chromeSection } from './downloads-browser.js';
import { keptSuggestions } from './downloads-suggestions.js';

export const HELP_MODES = [
  [
    ARRIVAL,
    'As new files arrive',
    'Watch Downloads while Ori is running. Wait for files to finish and skip any I’ve moved.'
  ],
  [
    RETURN,
    'When I return to Ori',
    'Check Downloads once when I come back. No background monitoring.'
  ],
  [
    MANUAL,
    'Only when I ask',
    'No automatic checks or alerts. Open the Downloads inbox to choose a file.'
  ]
];

/**
 * Draws the choice as a Mailroom view. back(message) returns to what was open.
 * `suggestions` ({ base, request }) is the Downloads link of the workspace
 * open now, whose saved suggestions are listed under the choice.
 */
export function chooseWhenToHelp(
  { node, button, view, back, lead = '', suggestions },
  help = downloadsHelp
) {
  const { panel, status, footer, current, busy } = view(
    lead ? `When should ${lead} help?` : 'When should Ori show new files?',
    back,
    '← Back'
  );
  footer.replaceChildren();
  function draw() {
    const answer = help.status();
    if (!answer?.available) {
      status.textContent =
        'Help with new downloads isn’t available here. Check the Downloads link.';
      panel.append(
        button('Try again', async () => {
          await help.refresh();
          if (current()) chooseWhenToHelp({ node, button, view, back, lead, suggestions }, help);
        })
      );
      panel.append(chromeSection({ node, button, current }));
      return;
    }
    status.textContent = 'Choose what brings up new downloads.';
    const form = node('form', '', 'dm-modes');
    const group = node('div');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'When to help');
    for (const [mode, title, detail] of HELP_MODES) {
      const choice = node('label', '', 'dm-mode');
      const input = node('input');
      input.type = 'radio';
      input.name = 'help';
      input.value = mode;
      input.checked = mode === answer.mode;
      const words = node('span');
      words.append(node('strong', title), node('small', detail));
      choice.append(input, words);
      group.append(choice);
    }
    const save = node('button', 'Save', 'dm-primary');
    save.type = 'submit';
    const actions = node('div', '', 'dm-tools');
    actions.append(button('Cancel', back), save);
    form.append(
      group,
      node(
        'p',
        [
          'Files that arrive together share one alert.',
          lead && `${lead} always asks before reading file contents.`,
          answer.links?.length > 1 && 'This is one choice for every workspace that links Downloads.'
        ]
          .filter(Boolean)
          .join(' '),
        'dm-note'
      ),
      actions
    );
    form.onsubmit = async event => {
      event.preventDefault();
      const chosen = form.elements.help.value;
      busy(true);
      status.textContent = 'Saving…';
      try {
        await help.choose(chosen);
        if (current()) back(`Saved: ${HELP_MODES.find(([mode]) => mode === chosen)[1]}.`);
      } catch (error) {
        if (current())
          status.textContent = error.status
            ? error.message
            : 'Couldn’t save that. Check that Ori is running.';
      } finally {
        busy(false);
      }
    };
    panel.append(form);
    panel.append(chromeSection({ node, button, current }));
    if (suggestions) panel.append(keptSuggestions({ node, button, ...suggestions }).box);
  }
  if (help.status()) draw();
  else {
    status.textContent = 'Checking…';
    void help.refresh().then(() => {
      if (current()) draw();
    });
  }
}

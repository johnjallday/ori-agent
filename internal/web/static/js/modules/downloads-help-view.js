// "When to help": one choice for this person's Downloads, saved by the server
// and the same from every workspace that links the folder. Below it, Chrome's
// connection (downloads-browser.js), which only "When the browser finishes"
// listens to, then this workspace's suggestions: its own switch and list.
import {
  ARRIVAL,
  BROWSER,
  MANUAL,
  RETURN,
  browserPaused,
  downloadsHelp
} from './downloads-help.js';
import { chromeSection } from './downloads-browser.js';
import { keptSuggestions } from './downloads-suggestions.js';

export const HELP_MODES = [
  [
    ARRIVAL,
    'As new files arrive',
    'Watch Downloads while Ori is running. Wait for files to finish and skip any I’ve moved.'
  ],
  [
    BROWSER,
    'When the browser finishes',
    'Only show downloads from a connected browser. Leave folder monitoring off.'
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

const WHY_PAUSED = {
  disconnected: 'Chrome isn’t connected',
  unreachable: 'Chrome is paired with a Downloads folder Ori can’t reach now'
};

/**
 * What a paused "When the browser finishes" says, beside the choice or in the
 * Mailroom, or '' when it is not paused. Nothing watches Downloads instead.
 */
export function pausedWords(status, where = 'choice') {
  const why = WHY_PAUSED[browserPaused(status)];
  if (!why) return '';
  return where === 'choice'
    ? `Paused: ${why}. See Chrome below, or choose another way.`
    : `Help when the browser finishes is paused: ${why}. Open When to help to connect it again or choose another way.`;
}

/**
 * How the browser choice stands: shown only with Chrome connected to this
 * Downloads, or while it is the choice; open to choose only when connected.
 */
export function browserChoice(status) {
  const ready = status?.browser === 'ready';
  return {
    shown: ready || status?.mode === BROWSER,
    disabled: !ready,
    detail: pausedWords(status) || HELP_MODES.find(([mode]) => mode === BROWSER)[2]
  };
}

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
  // Redraws the browser choice; set once the choice is drawn.
  let sync = null;
  // Chrome connecting or going away changes whether the browser is offered.
  const chrome = () =>
    chromeSection({
      node,
      button,
      current,
      onChange: () =>
        void help.refresh().then(() => {
          if (current()) sync?.(help.status());
        })
    });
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
      panel.append(chrome());
      return;
    }
    status.textContent = 'Choose what brings up new downloads.';
    const form = node('form', '', 'dm-modes');
    const group = node('div');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'When to help');
    let browser;
    for (const [mode, title, detail] of HELP_MODES) {
      const choice = node('label', '', 'dm-mode');
      const input = node('input');
      input.type = 'radio';
      input.name = 'help';
      input.value = mode;
      input.checked = mode === answer.mode;
      const words = node('span');
      const small = node('small', detail);
      words.append(node('strong', title), small);
      choice.append(input, words);
      group.append(choice);
      if (mode === BROWSER) browser = { choice, input, small };
    }
    sync = next => {
      const { shown, disabled, detail } = browserChoice(next);
      browser.choice.hidden = !shown;
      browser.choice.classList.toggle('dm-paused', disabled);
      browser.input.disabled = disabled;
      browser.small.textContent = detail;
      // A choice that went away while picked falls back to the saved one.
      if (!shown && browser.input.checked) {
        browser.input.checked = false;
        const saved = [...group.querySelectorAll('input')].find(item => item.value === next?.mode);
        if (saved) saved.checked = true;
      }
    };
    sync(answer);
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
      // The paused choice left as it was: nothing to save, and no refusal.
      if (chosen === BROWSER && browser.input.disabled)
        return void back(
          'Still “When the browser finishes”. It resumes once Chrome is connected again.'
        );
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
    panel.append(chrome());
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

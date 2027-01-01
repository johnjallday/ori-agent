import { button, icon, node } from './personal-vault.js';
import { showGuideReview } from './category-look-review.js';

// One visit only. The host validates each numbered request and decides what
// evidence may be returned. No assistant text is interpreted as an action.
export function guideLook({
  look,
  category,
  portrait,
  screen,
  body,
  actions,
  load,
  folderInfo,
  check,
  finish,
  local
}) {
  const title = 'Explore ' + category;
  let modelName, question, answer;
  const selected = new Set();
  const examined = new Set();
  const nameOf = row => row.path.split(row.path.startsWith('/') ? '/' : '\\').at(-1);
  const details = row =>
    [
      row.files + (row.files === 1 ? ' file' : ' files'),
      row.folders + (row.folders === 1 ? ' folder' : ' folders'),
      ...(row.reasons || []),
      row.main
        ? 'Verified linked checkout'
        : row.git === 'directory'
          ? 'Git directory'
          : row.git
            ? 'Git pointer'
            : ''
    ]
      .filter(Boolean)
      .join(' · ');
  const localButton = () => button('View local findings', () => local());
  const stop = () => local('Review stopped. Nothing else will be sent.');

  function preview({ model, review, rows, limit }) {
    modelName = model;
    screen(title, 'The local scan is saved. Choose what your Assistant may investigate this time.');
    const notice = node('section', '', 'hc-provider hc-guide');
    notice.append(
      node('strong', model),
      node(
        'div',
        'This model gets the category and checked folder names first. It can request their counts, file types, project markers and verified links between checked folders, then ask one question and suggest a list to preview. Your answer goes to the same model.'
      ),
      node(
        'small',
        'Up to four requests may use tokens. The provider may retain this data. No paths, file contents, chat history or Assistant memory.'
      )
    );
    body.append(notice);
    if (look.omitted || rows.length !== look.rows.length)
      body.append(
        node('small', 'Some items were skipped or can only be reviewed locally.', 'hc-warning')
      );
    const allow = button('Allow once', () => turn(review, { rows: [...selected] }), true);
    const summary = node('small');
    const bar = node('div', '', 'hc-bar');
    const inputs = new Map();
    const all = button('Select all', () => {
      const clear = selected.size > 0;
      for (const [i, input] of inputs) {
        input.checked = !clear;
        if (clear) selected.delete(i);
        else selected.add(i);
      }
      update();
    });
    all.className = 'hc-link';
    function update() {
      summary.textContent = selected.size + ' selected · Choose up to ' + limit;
      allow.disabled = !selected.size || selected.size > limit;
      all.textContent = selected.size ? 'Clear all' : 'Select all';
      all.hidden = !selected.size && rows.length > limit;
    }
    bar.append(summary, all);
    body.append(bar);
    for (const i of rows) {
      const row = look.rows[i];
      const option = check(nameOf(row), false, on => {
        if (on) selected.add(i);
        else selected.delete(i);
        update();
      });
      const input = option.querySelector('input');
      input.setAttribute('aria-label', row.path);
      inputs.set(i, input);
      option.lastChild.append(node('small', details(row)), node('small', row.path, 'hc-full-path'));
      option.className = 'hc-folder-choice';
      body.append(option);
    }
    update();
    actions.append(localButton(), allow);
  }

  function evidence(indices, parent = body) {
    for (const i of indices) {
      const row = look.rows[i];
      const entry = node('section', '', 'hc-finding');
      entry.append(folderInfo(row.path, details(row)));
      parent.append(entry);
    }
  }

  function ask(review, keep) {
    const { step, focus } = question;
    const comparing = step.action === 'compare';
    const choices = focus
      ? focus.choices.map(value => [value, value])
      : comparing
        ? [
            ['Separate', 'separate'],
            ['Related', 'related']
          ]
        : [
            ['Leave out', 'exclude'],
            ['Include', 'include']
          ];
    const titleText =
      focus?.question ||
      (comparing
        ? 'Are these part of the same project or collection?'
        : step.folders.length === 1
          ? 'Include this folder in this review?'
          : 'Include these folders in this review?');
    screen(keep ? 'Change answer' : 'One question about ' + category);
    const speaker = node('div', '', 'hc-speaker');
    const text = node('div');
    text.append(
      node('strong', titleText),
      node(
        'p',
        keep
          ? 'Choose a different answer to send it and the previously examined details to ' +
              modelName +
              ' for one more response. This replaces your preview.'
          : focus
            ? 'I can see the folder clues. Your answer will help me suggest a useful next step.'
            : comparing
              ? 'The folder clues alone can’t tell me how you group this work.'
              : 'I’m unsure how much of this belongs in my summary.'
      )
    );
    speaker.append(portrait(), text);
    body.append(speaker);
    const sources = node('details', '', 'hc-guide-evidence');
    const summary = node('summary', keep ? 'Details to send again' : 'Folders in this question');
    summary.append(icon('down'));
    sources.append(summary);
    evidence(keep ? [...examined] : step.folders, sources);
    sources.open = !!keep || !focus;
    body.append(sources);
    for (const [label, value] of choices) {
      const choice = button(label, () => {
        if (value === 'exclude' && step.folders.length === selected.size) {
          local('No folders left to explore. Your local findings are unchanged.');
          return;
        }
        answer = label;
        turn(review, { answer: value });
      });
      choice.disabled = !!keep && answer === label;
      choice.className = 'hc-choose-category';
      choice.append(icon('arrow'));
      body.append(choice);
    }
    body.append(
      node(
        'small',
        keep
          ? 'Your files and Assistant memory stay unchanged.'
          : 'Your answer goes to ' +
              modelName +
              ' for this review only. Skip to return to the local findings without sending an answer.',
        'hc-guide-note'
      )
    );
    if (keep) actions.append(button('Keep my answer', keep));
    else actions.append(button('Skip and stop', stop));
  }

  function turn(review, fields, plan) {
    const progress = () => {
      screen(title, plan ? plan.text : 'Your Assistant is choosing what to examine…');
      if (plan) evidence(plan.folders);
      body.append(
        node('small', 'Using the approved local findings only. Stop or close to end this review.')
      );
    };
    void load(
      'look-guide',
      fields,
      ({ step, review: next, focus, revise }) => {
        if (step.action === 'inspect') {
          for (const i of step.folders) examined.add(i);
          turn(next, {}, step);
          return;
        }
        if (step.action !== 'finish') {
          question = { step, focus };
          ask(next);
          return;
        }
        showGuideReview({
          category,
          step,
          look,
          selected: selected.size,
          examined: examined.size,
          answer,
          revise: revise && question ? keep => ask(revise, keep) : null,
          portrait,
          nameOf,
          details,
          screen,
          body,
          actions,
          localButton,
          finish
        });
      },
      local,
      { review, progress }
    );
  }

  void load('look-guide-preview', {}, preview, local, {
    progress: () =>
      screen(
        title,
        'Checking the saved findings and your Assistant’s model. Nothing has been sent.'
      )
  });
}

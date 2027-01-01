import { button, node } from './personal-vault.js';

// One visit only. The host validates each numbered request and decides what
// evidence may be returned. No assistant text is interpreted as an action.
export function guideLook({
  look,
  category,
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
    screen(title, 'The local scan is saved. Choose what your Assistant may investigate this time.');
    const notice = node('section', '', 'hc-provider hc-guide');
    notice.append(
      node('strong', model),
      node(
        'div',
        'This model gets the category and checked folder names first. It can request their counts, file types, project markers and verified links between checked folders, then ask one question. Your answer goes to the same model.'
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

  function evidence(indices) {
    for (const i of indices) {
      const row = look.rows[i];
      const entry = node('section', '', 'hc-finding');
      entry.append(folderInfo(row.path, details(row)));
      body.append(entry);
    }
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
      ({ step, review: next }) => {
        if (step.action === 'inspect') {
          for (const i of step.folders) examined.add(i);
          turn(next, {}, step);
          return;
        }
        if (step.action === 'ask' || step.action === 'compare') {
          const comparing = step.action === 'compare';
          screen(
            'A question about ' + category,
            comparing
              ? 'The folder clues alone can’t tell me how you group this work.'
              : 'I’m unsure how much of this belongs in my summary.'
          );
          body.append(
            node(
              'h3',
              comparing
                ? 'Are these part of the same project or collection?'
                : step.folders.length === 1
                  ? 'Include this folder in this review?'
                  : 'Include these folders in this review?'
            )
          );
          evidence(step.folders);
          body.append(
            node(
              'small',
              'Your answer guides this review only. Skip to return to the local findings without sending an answer.'
            )
          );
          actions.append(button('Skip and stop', stop));
          if (comparing) {
            actions.append(
              button('Separate', () => turn(next, { answer: 'separate' })),
              button('Related', () => turn(next, { answer: 'related' }))
            );
            return;
          }
          actions.append(
            button('Leave out', () =>
              step.folders.length === selected.size
                ? local('No folders left to explore. Your local findings are unchanged.')
                : turn(next, { answer: 'exclude' })
            ),
            button('Include', () => turn(next, { answer: 'include' }), true)
          );
          return;
        }
        screen('Your Assistant’s take on ' + category, step.text);
        body.append(
          node(
            'small',
            'Examined details for ' +
              examined.size +
              ' of ' +
              selected.size +
              ' selected. This interpretation is only shown here.'
          )
        );
        if (step.folders.length) {
          body.append(node('h3', 'Supporting findings'));
          evidence(step.folders);
        }
        if (look.omitted)
          body.append(
            node(
              'small',
              'The local scan was partial. Review skipped items in local findings.',
              'hc-warning'
            )
          );
        actions.append(localButton(), button('Done', finish, true));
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

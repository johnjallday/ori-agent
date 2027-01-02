import { button, icon, node } from './personal-vault.js';
import { showGuideReview, questionContext } from './category-look-review.js';

// One visit only. The host validates each numbered request and decides what
// evidence may be returned. No assistant text is interpreted as an action.
export function guideLook({
  look,
  category,
  goal,
  portrait,
  screen,
  body,
  actions,
  load,
  folderInfo,
  guide,
  finish,
  local
}) {
  const title = goal || 'Explore ' + category;
  const { model: modelName, rows } = guide;
  let question, answer;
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
    if (goal) body.append(node('strong', goal));
    const speaker = node('div', '', 'hc-speaker');
    const text = node('div');
    text.append(
      node(
        'p',
        keep
          ? 'Choose a different answer to send it and the same folder details to ' +
              modelName +
              ' for one more response. This replaces your preview.'
          : focus
            ? questionContext(
                step.folders.map(i => look.rows[i]),
                rows.map(i => look.rows[i]),
                nameOf
              )
            : comparing
              ? 'The folder clues alone can’t tell me how you group this work.'
              : 'I’m unsure how much of this belongs in my summary.'
      ),
      node('strong', titleText)
    );
    speaker.append(portrait(), text);
    body.append(speaker);
    const sources = node('details', '', 'hc-guide-evidence');
    const summary = node('summary', keep ? 'Details to send again' : 'Folders in this question');
    summary.append(icon('down'));
    sources.append(summary);
    evidence(keep ? rows : step.folders, sources);
    sources.open = !keep && !focus;
    body.append(sources);
    for (const [label, value] of choices) {
      const choice = button(label, () => {
        if (value === 'exclude' && step.folders.length === rows.length) {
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
          : 'Your answer and the folder details go to ' +
              modelName +
              ' for this review only. Skip to return to the local findings without sending an answer.',
        'hc-guide-note'
      )
    );
    if (keep) actions.append(button('Keep my answer', keep));
    else actions.append(button('Skip and stop', stop));
  }

  function turn(review, fields) {
    const progress = () => {
      screen(
        title,
        fields.answer
          ? 'Your Assistant is preparing your review…'
          : 'Your Assistant is looking for matches in ' +
              rows.length +
              (rows.length === 1 ? ' folder…' : ' folders…')
      );
      body.append(
        node('small', 'Using the approved local findings only. Stop or close to end this review.')
      );
    };
    void load(
      'look-guide',
      fields,
      ({ step, review: next, focus, revise }) => {
        if (step.action !== 'finish') {
          question = { step, focus };
          ask(next);
          return;
        }
        showGuideReview({
          category,
          goal,
          step,
          look,
          shared: rows.length,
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

  turn(guide.review, {});
}

import { button, node } from './personal-vault.js';
import {
  projectRequest,
  projectCheck,
  itemRef,
  projectField,
  materialPicker
} from './music-project-fields.js';

// Every Ask has its own visible selection. Returning from advice passes
// only a song ID into the same review as a manual choice.
export async function exploreShortlist(actions, previous = {}) {
  const { id, body, footer, status, draw, choose, close, review } = actions;
  const live = draw('Explore shortlist', choose);
  status.textContent = 'Checking your shortlist…';
  let offer;
  try {
    offer = await projectRequest(id, 'advice-options', {});
  } catch (error) {
    if (live()) status.textContent = error.message;
    return;
  }
  if (!live()) return;
  const songs = offer.songs || [];
  if (!songs.length) {
    status.textContent = 'Star songs to get a suggestion, or go back to choose a project yourself.';
    return;
  }
  if (!offer.version) {
    status.textContent = offer.manager
      ? 'The manager needs an available model that can answer without tools. You can still choose a song.'
      : 'You can choose a song yourself. For advice, check the Music Portfolio Manager in your Base team.';
    const list = node('div', '', 'music-project-list');
    for (const song of songs)
      list.append(button(song.name, () => review(song.id, () => exploreShortlist(actions))));
    body.append(list);
    return;
  }
  status.textContent = '';
  const direction = node('select');
  for (const [value, label] of [
    ['finish', 'Finish a song'],
    ['quick win', 'Find a quick win'],
    ['experiment', 'Try something new']
  ])
    direction.add(new Option(label, value));
  direction.value = previous.direction || 'finish';
  const disclosure = node('p', offer.manager, 'music-project-place');
  disclosure.append(node('small', offer.model + ' · ' + offer.provider));
  body.append(
    disclosure,
    projectField('Direction', direction),
    node(
      'p',
      'Send only the direction, checked song names and selected titles, text and addresses. No chat history, tools, file reads or link visits. Copying is a separate choice.'
    )
  );
  if (offer.provider === 'codex')
    body.append(
      node('small', 'Codex CLI uses your subscription and controls transport and the token budget.')
    );
  body.append(node('h3', 'Song names · choose up to 20'));
  const excluded = new Set(previous.excluded);
  const choices = [];
  let ask;
  const update = () => {
    if (!ask) return;
    const count = choices.filter(c => c.input.checked).length;
    ask.disabled = count === 0 || count > 20;
    ask.textContent = 'Ask manager' + (count ? ' · ' + count : '');
  };
  for (const song of songs) {
    const skip = excluded.has(song.id);
    const { row, input } = projectCheck(
      song.name,
      skip ? 'Already suggested' : song.connected ? 'Has a workspace' : ''
    );
    input.disabled = skip;
    input.addEventListener('change', update);
    body.append(row);
    choices.push({ song, input });
  }
  body.append(node('h3', 'Share ideas & references (optional)'));
  const materials = node('div');
  body.append(materials);
  const selected = await materialPicker(id, materials, live);
  if (!live()) return;
  ask = button('Ask manager', async () => {
    const offered = choices.filter(c => c.input.checked).map(c => c.song);
    const input = {
      version: offer.version,
      direction: direction.value,
      songs: offered.map(itemRef),
      material: selected().map(itemRef)
    };
    const checking = draw('Asking ' + offer.manager);
    status.textContent = 'Waiting for a suggestion…';
    try {
      const answer = await projectRequest(id, 'advise', input);
      if (!checking()) return;
      const song = offered.find(s => s.id === answer.id);
      if (!song || !answer.reason) throw new Error('No matching song. Choose a project yourself.');
      excluded.add(song.id);
      const show = () => {
        draw('A suggestion from ' + offer.manager, choose);
        body.append(
          node('h3', song.name),
          node('p', answer.reason),
          node('small', 'This song stays starred. No workspace has been created.')
        );
        const options = node('div', '', 'music-project-starts');
        if (songs.some(s => !excluded.has(s.id)))
          options.append(
            button('Try another', () =>
              exploreShortlist(actions, { direction: input.direction, excluded })
            )
          );
        options.append(button('Keep on shortlist', close), button('Not now', close));
        body.append(options);
        const next = button(song.connected ? 'Open workspace' : 'Review workspace', () =>
          review(song.id, show)
        );
        next.type = 'submit';
        footer.append(next);
      };
      show();
    } catch (error) {
      if (!checking()) return;
      draw('Choose a song', choose);
      status.textContent = error.message;
      body.append(
        button('Review selection', () => exploreShortlist(actions, previous)),
        button('Choose manually', choose)
      );
    }
  });
  ask.type = 'submit';
  update();
  footer.append(ask);
}

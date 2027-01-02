import { starterCopy } from './idea-starters.js';

const studio = [
  {
    key: 'track',
    title: 'Track my recording projects',
    detail: 'Bring sessions together and decide what to work on next.',
    glyph: 'folder',
    files: true,
    steps: [
      'List the songs you’d like to work on, even if you have only a working title.',
      'For each, note where you left off and what you want to hear next.',
      'Pick one song and give the next step a date.'
    ]
  },
  {
    key: 'revisit',
    title: 'Find a song to revisit',
    detail: 'Pick an unfinished session and decide where to resume.',
    glyph: 'soundwave',
    files: true,
    steps: [
      'Play the most recent version once without editing.',
      'Write down one change you want to hear.',
      'Try it for 20 minutes and compare the two versions.'
    ]
  },
  {
    key: 'session',
    title: 'Plan my next studio session',
    detail: 'Make a short plan for one song, even if it’s your first.',
    glyph: 'calendar-check',
    steps: [
      'Choose one song or sketch a new idea. Give it a working title.',
      'Spend 20 minutes on one section. Make one change worth keeping.',
      'Export a rough mix and write down what to tackle next.'
    ]
  },
  {
    key: 'release',
    title: 'Finish a song for release',
    detail: 'Work through a release checklist at your own pace.',
    glyph: 'music-note-beamed',
    steps: [
      'Pick a target date and a version of the song to review.',
      'Listen on headphones and speakers. Note one last mix change.',
      'Check the final export, artwork and credits before scheduling the release.'
    ]
  }
];

const glyphs = { manage: 'collection', improve: 'sliders', create: 'pencil-square' };
export const production = name => /^music\s+production$/i.test(name.trim());

export function goalsFor(category) {
  const goals = production(category)
    ? [...studio]
    : Object.keys(glyphs).map(kind => {
        const { title, prompt, tip } = starterCopy({ category, kind, confirmed: true });
        return { key: kind, glyph: glyphs[kind], title, detail: prompt, steps: [tip] };
      });
  if (!production(category))
    goals.unshift({
      key: 'find',
      title: 'Find related folders',
      detail: 'Check for clues and make a shortlist.',
      files: true,
      glyph: 'folder',
      steps: [
        'Name one thing you would like to find again.',
        'List two places where you would look for it.',
        'Write a short note about which place to try first and why.'
      ]
    });
  return [
    ...goals,
    {
      key: 'surprise',
      files: true,
      title: 'Surprise me',
      glyph: 'stars',
      detail: 'Get an idea based on the folders you choose.',
      steps: goals.at(-1).steps
    }
  ];
}

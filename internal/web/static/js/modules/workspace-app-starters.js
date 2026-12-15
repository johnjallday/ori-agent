// Local examples shared by the creation dialog and the Overview chooser.
// Match whole, familiar names only. Never interpolate a private workspace
// name into a goal or ask a provider to infer one.
export const designStarters = [
  {
    label: 'Personal finances',
    names: /^(?:personal )?finances?$/i,
    goal: 'I want to manage my personal finances.'
  },
  {
    label: 'Library loans',
    names: /^(?:library loans|borrowed books|book loans)$/i,
    goal: 'I want to track library loans with due dates.'
  },
  {
    label: 'Music projects',
    names: /^music (?:production|projects|production projects)$/i,
    goal: 'I want to track music production projects.'
  }
];

export function suggestedDesignGoal(name) {
  const topic = name.trim().replace(/[\s_-]+/g, ' ');
  return designStarters.find(starter => starter.names.test(topic))?.goal || '';
}

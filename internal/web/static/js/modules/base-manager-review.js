import { currentChoice, reviewManager, teamOptions } from './workspace-welcome.js';

function managerProposal(name, music) {
  if (music)
    return {
      name: 'Music Portfolio Manager',
      role: 'Music Portfolio Manager',
      pitch: 'I’ll help set up your song library, studio preferences and first session goal.'
    };
  const short = Array.from(name.replace(/[/\\]/g, ' ')).slice(0, 46).join('').trim();
  return {
    name: (short || 'Base') + ' Manager',
    role: 'Base manager',
    pitch: 'I’ll help you set up this Base, organize resources and decide what to focus on.'
  };
}

// Keep choices in this review only. A cancelled batch, a changed destination
// or a reload always needs a fresh confirmation before creating anything.
export async function reviewBaseManagers(
  rows,
  active,
  action,
  review = reviewManager,
  options = teamOptions
) {
  const reserved = [];
  const choices = [];
  for (const [index, row] of rows.entries()) {
    if (!active()) return false;
    const name = row.plan?.name || row.idea.name;
    const multiple = rows.length > 1;
    const final = index === rows.length - 1;
    let selected;
    await review({
      name,
      creating: true,
      interest: row.plan ? 'audio' : row.idea.id,
      base: {
        heading: multiple
          ? 'Base manager ' + (index + 1) + ' of ' + rows.length
          : 'Meet your Base manager',
        proposal: managerProposal(name, !!row.plan),
        reserved,
        action: final ? action : 'Next manager',
        disclosure:
          (row.plan
            ? 'New hires use the Music plugin’s role and skills. Saved agents must already have its skills. '
            : '') +
          (final
            ? 'Guided setup is optional. Folder access stays separate.'
            : 'Nothing is created until you confirm the last manager.')
      },
      onConfirm: draft => {
        selected = draft;
      }
    });
    if (!selected || !active()) return false;
    if (selected.choice.mode === 'create') reserved.push(selected.choice.name);
    choices.push(selected);
  }
  if (rows.length > 1) {
    const latest = await options();
    if (!choices.every(choice => currentChoice(choice, latest)))
      throw Error('A manager changed. Review the names and connected models again.');
  }
  if (!active()) return false;
  choices.forEach(({ choice, revision }, index) => {
    rows[index].manager = revision ? { ...choice, revision } : choice;
  });
  return true;
}

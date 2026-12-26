import { button, node } from './personal-vault.js';
import { building } from './first-checklist.js';
import { portrait, roles } from './everyday-team.js';

// Use only the local, approved survey. No extra listing to choose a starting
// point. A manual choice or returning tab has no counts to present as current.
export function firstSuggestion(pa, rows, observations) {
  if (pa?.mandate?.trim()) return { kind: 'goal' };
  const candidates = [];
  for (const ws of rows) {
    const signal = observations.get(ws.id);
    const kind = ws.root?.key;
    if (!signal || signal.key !== kind) continue;
    const { files, shots, projects } = signal;
    // Prefer a specific, reviewable cluster over an arbitrary folder order.
    if (kind === 'desktop' && shots >= 10 && shots <= files)
      candidates.push({
        kind,
        ws,
        weight: shots,
        reason: `${shots} of the ${files} loose files looked like screenshots. Let’s start with the older ones.`
      });
    if (kind === 'downloads' && files >= 20)
      candidates.push({
        kind,
        ws,
        weight: files,
        reason: `I found ${files} loose files in Downloads. We can review what’s arrived together.`
      });
    if (kind === 'documents' && projects >= 3)
      candidates.push({
        kind,
        ws,
        weight: projects,
        reason: `I found signs of ${projects} projects in Documents. Let’s take a look at what belongs together.`
      });
  }
  const best = candidates.sort((a, b) => b.weight - a.weight || a.kind.localeCompare(b.kind))[0];
  if (best) return best;
  if (rows.length === 1 && rows[0].root && !observations.has(rows[0].id)) {
    const ws = rows[0];
    return {
      kind: ws.root.key,
      ws,
      reason: 'You chose this workspace. Let’s try one thing together.'
    };
  }
  if (rows.length && !rows.some(ws => !ws.root)) {
    return {
      kind:
        pa?.focus_areas?.length === 1 && pa.focus_areas[0] === 'help_with_email' ? 'email' : 'day'
    };
  }
  return null;
}

export function goalAction(hq, dialog, name) {
  return button(
    'Start with ' + name,
    () => {
      const panel = window.PersonalAssistantPanel;
      const pa = panel?._state?.personalAssistant;
      if (pa?.state !== 'active' || pa.hq_workspace_id !== hq || !pa.mandate?.trim())
        return dialog.close();
      if (!panel.open(document.getElementById('personalAssistantLauncher'))) return;
      dialog.close();
      if (panel.choosePersonal())
        panel.suggestReply('Help me choose the first step toward this goal. ' + pa.mandate.trim());
    },
    true
  );
}

export function screenshotAction(ws, open, remaining) {
  const card = node('div', '', 'first-capture');
  const line = node('div', '', 'first-guide');
  const copy = node('div');
  const who = ws.manager;
  copy.append(
    node('strong', who ? who + ' · ' + roles.desktop.title : 'Desktop workbench'),
    node(
      'small',
      'Check top-level names and dates locally. No images open, no model receives files or names, and nothing moves without your approval.'
    )
  );
  line.append(who ? portrait(who, ws.root.character) : building({ folder: 'desktop' }), copy);
  card.append(
    line,
    button(
      remaining > 0
        ? 'Resume Desktop review · ' + remaining + ' older'
        : who
          ? 'Review screenshots with ' + who
          : 'Review screenshots on Desktop',
      open,
      true
    )
  );
  return card;
}

export function suggestionCard(hq, pa, pick, action, dialog) {
  const name = pa.display_name || 'your assistant';
  const goal = pick.kind === 'goal';
  const lead = node('section', '', 'first-pick');
  const title = goal
    ? 'Let’s start with your goal.'
    : pick.ws
      ? 'I’d start with ' + (pick.kind === 'desktop' ? 'your Desktop' : pick.ws.name) + '.'
      : pick.kind === 'email'
        ? 'Let’s start with email.'
        : 'Let’s plan your day.';
  const heading = dialog.querySelector('.pv-activity-title');
  heading.textContent = title;
  dialog.classList.add('first-guided');
  dialog.querySelector('.pv-eyebrow').textContent = goal
    ? 'Your goal at hire'
    : name + '’s suggestion';
  if (pick.ws) {
    const art = node('div', '', 'first-pick-art');
    art.append(building({ folder: pick.kind }));
    lead.append(art);
  }
  const reason = goal
    ? 'You gave me a goal when we got started. I can draft a question about it for you to review before sending.'
    : pick.reason ||
      (pick.kind === 'email'
        ? 'You asked for help with email. You choose what to connect.'
        : 'Choose one priority for today without opening any files.');
  lead.append(node('p', reason), goal ? goalAction(hq, dialog, name) : action);
  const why = node('details');
  why.append(
    node('summary', 'Why this idea?'),
    node(
      'p',
      goal
        ? 'Your request comes first, even if there are files we could organize.'
        : pick.weight
          ? 'I compared likely screenshots on Desktop, loose files in Downloads and project counts in Documents for the folders you chose. The largest group stood out. Only local names and file types informed this suggestion.'
          : pick.ws
            ? 'This is the folder you chose. The review starts only when you ask.'
            : 'We can start from Personal HQ without another folder check.'
    )
  );
  lead.append(why);
  return lead;
}

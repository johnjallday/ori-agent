import { workspaceRootURL } from './workspace-routes.js';

// These responses lead to the tool that owns the review. They are local,
// never prompts to an agent or claims that a folder has already been read.
const replies = {
  tidy: [
    'Open Downloads mailroom',
    'Open the Mailroom to list your downloads. Similar names are a clue. Select two files and choose Compare contents to check them locally. Nothing will be deleted.'
  ],
  summarize: [
    'Choose a download',
    'Open the Mailroom to list your downloads. Choose a PDF, then Summarize. You’ll see what the model would receive before you allow it.'
  ],
  library: [
    'Review Documents',
    'Start with folder names in Documents. You can edit a suggested collection and save links in Ori. Your folders stay where they are.'
  ],
  resume: [
    'Open Desktop workbench',
    'Look for related files on the workbench. You can browse locally or review a first look with your manager.'
  ],
  shots: [
    'Review Desktop screenshots',
    'Open Screenshots on the workbench to review older captures. Choose what to keep before making any changes.'
  ],
  pin: [
    'Open Desktop workbench',
    'Choose a file in Ungrouped files and keep it visible on your workbench. The original stays on your Desktop.'
  ],
  together: [
    'Choose folders',
    'Choose who takes a first look. You can check exactly what each manager would share and leave any folder out.'
  ]
};

// A review can outlive a rename, an unlinked directory, or a new hire.
export function samePlace(before, now) {
  const link = before?.shared_data?.anchor_directory_reference_id;
  return Boolean(
    link &&
    before.id &&
    before.entry_agent_name &&
    before.id === now?.id &&
    before.entry_agent_name === now.entry_agent_name &&
    link === now.shared_data?.anchor_directory_reference_id &&
    now.folder_slug
  );
}

export function reviewIdea(idea, text, { team, current, reviewTeam }) {
  const [label, explanation] = replies[idea.id];
  const transcript = window.PersonalAssistantTranscript;
  transcript?.send?.();
  window.OriAskRouting.appendMessage('user', text);
  window.OriAskRouting.appendMessage('assistant', explanation);
  const row = document.createElement('div');
  row.className = 'pa-idea-review';
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'modern-btn modern-btn-primary modern-btn-sm';
  entry.textContent = label;
  const notice = document.createElement('span');
  notice.setAttribute('role', 'status');
  row.append(entry, notice);
  window.OriAskRouting.appendContextEvent(row);
  transcript?.revealControl(row);
  entry.focus({ preventScroll: true });
  entry.onclick = async () => {
    if (entry.disabled || !entry.isConnected) return;
    const ready = () => (entry.isConnected ? current() : null);
    const busy = 'Finish your draft, attachment or current review before opening this one.';
    if (!ready()) {
      notice.textContent = busy;
      return;
    }
    entry.disabled = true;
    notice.textContent = 'Checking…';
    try {
      if (!idea.area) {
        await reviewTeam();
        return;
      }
      const ok = await window.OriHomeCockpit.refreshQuietly();
      const check = () => {
        const now = ready();
        if (!now) {
          notice.textContent = busy;
          return null;
        }
        const ws = now.get(idea.area);
        if (ok && samePlace(team.get(idea.area), ws)) return ws;
        notice.textContent =
          'I couldn’t verify the same folder and manager. Reopen Ideas to check what’s available.';
        return null;
      };
      const ws = check();
      if (!ws) return;
      if (idea.area === 'downloads') {
        const { openMailroom } = await import('./downloads-mailroom.js');
        if (!check()) return;
        openMailroom({
          workspaceId: ws.id,
          link: ws.shared_data.anchor_directory_reference_id,
          slug: ws.folder_slug,
          anchored: true,
          opener: () => entry,
          backLabel: '← Back to chat',
          openFiles: () =>
            window.location.assign(workspaceRootURL(ws.folder_slug, { search: 'mode=files' }))
        });
      } else {
        const hash = idea.area === 'documents' ? 'documents-first-look' : 'desktop-workbench';
        window.location.assign(workspaceRootURL(ws.folder_slug, { hash }));
      }
    } catch {
      notice.textContent = 'Couldn’t open this review. Try again from the workspace.';
    } finally {
      entry.disabled = false;
      if (notice.textContent === 'Checking…') notice.textContent = '';
    }
  };
}

// Only active offers in this HQ's finished, allowed reviews. A report
// contributes plain text to the hint, never routing, draft or markup.
export function ideaFinding(idea, team, report) {
  if (!report || report.running || !['library', 'resume', 'tidy'].includes(idea.id)) return '';
  const ws = team.get(idea.area);
  if (!ws?.entry_agent_name) return '';
  const matches = row => row.workspace_id === ws.id && row.manager === ws.entry_agent_name;
  if (!report.places?.some(row => matches(row) && row.state === 'done')) return '';
  const offer = [...(report.rows || []), ...(report.more || [])].find(
    row =>
      matches(row) &&
      !row.done &&
      !row.busy &&
      row.found &&
      (idea.id === 'tidy' ||
        (row.kind === 'job' &&
          row.route?.endsWith(
            idea.id === 'library' ? '#documents-first-look' : '#desktop-workbench'
          )))
  );
  if (!offer) return '';
  const text = offer.found.trim().replace(/\s+/g, ' ');
  if (!text) return '';
  return ws.entry_agent_name + ' · “' + (text.length > 120 ? text.slice(0, 117) + '…' : text) + '”';
}

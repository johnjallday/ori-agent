import { workspaceRootURL } from './workspace-routes.js';

// A sent starter offers a local action. Picking or sending it never
// lists a folder or authorizes a change.
const replies = {
  tidy: [
    'Find duplicates',
    'I can compare unreviewed files at the top of Downloads on this Mac. I’ll read only files of matching sizes, up to 32 MiB each. Nothing goes to a model. You’ll choose what moves to Trash.'
  ],
  summarize: [
    'Find PDFs',
    'I can list recent PDFs in your Downloads inbox by name and date. Choose one to review what the model would receive before I read it.'
  ],
  library: [
    'Suggest a collection',
    'I’ll look for a collection in the last approved Documents review. If you haven’t run one, you can decide what to share first.'
  ],
  resume: [
    'Find recent work',
    'I can check Desktop names, dates and your groups locally to find recent work. I won’t open any files.'
  ],
  shots: [
    'Group screenshots',
    'I can group older, unpinned screenshots outside Desktop projects by date on this Mac. No images will be opened or moved.'
  ],
  pin: [
    'Find files to pin',
    'I can check recent ungrouped filenames on your Desktop. Choose one to keep visible before I pin it.'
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

export function reviewIdea(idea, text, { team, current, thread, drafting, reviewTeam }) {
  const [label, explanation] = replies[idea.id];
  const transcript = window.PersonalAssistantTranscript;
  transcript?.send?.();
  window.OriAskRouting.appendMessage('user', text);
  window.OriAskRouting.appendMessage('assistant', explanation);
  const row = document.createElement('div');
  row.className = 'pa-idea-review';
  const panel = document.createElement('fieldset');
  panel.className = 'pa-idea-result';
  panel.setAttribute('aria-label', idea.label);
  panel.hidden = true;
  const notice = document.createElement('span');
  notice.setAttribute('role', 'status');
  const controls = document.createElement('div');
  controls.className = 'pa-idea-controls';
  const entry = button(label, start, true);
  controls.append(entry);
  if (idea.area === 'downloads')
    controls.append(button('Open Downloads mailroom', (ws, opener) => mailroom(ws, opener)));
  if (idea.area === 'documents') controls.append(button('Review Documents', workspace));
  if (idea.area === 'desktop') controls.append(button('Open Desktop workbench', workspace));
  row.append(panel, controls, notice);
  window.OriAskRouting.appendContextEvent(row);
  transcript?.revealControl(row);
  entry.focus({ preventScroll: true });

  // The same check protects each click in a result, including confirm and Undo.
  // Closures only live on this transcript row. Never put selections in history.
  // Starting a new draft stops further actions. An already authorized
  // operation can still report its outcome, without taking focus.
  function live() {
    return row.isConnected && !drafting() && current();
  }
  function matches(ws) {
    return samePlace(ws, live()?.get?.(idea.area));
  }
  let running = false;
  function button(text, run, primary = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.className =
      'modern-btn modern-btn-sm ' + (primary ? 'modern-btn-primary' : 'modern-btn-secondary');
    btn.onclick = async () => {
      if (running || btn.disabled || !btn.isConnected) return;
      // A dismissal discards only this local panel. It works offline,
      // even if the folder is gone or the person has started typing.
      if (!run) {
        notice.textContent = '';
        show();
        if (live()) entry.focus({ preventScroll: true });
        return;
      }
      const busy = 'Finish your draft, attachment or current review before opening this one.';
      if (!live()) {
        notice.textContent = busy;
        return;
      }
      running = true;
      panel.disabled = true;
      controls.inert = true;
      notice.textContent = 'Checking…';
      try {
        if (!idea.area) return await reviewTeam();
        const ok = await window.OriHomeCockpit.refreshQuietly();
        const latest = live();
        if (!latest) {
          notice.textContent = busy;
          return;
        }
        const ws = latest.get(idea.area);
        if (!ok || !samePlace(team.get(idea.area), ws) || !btn.isConnected) {
          notice.textContent =
            'I couldn’t verify the same folder and manager. Reopen Ideas to check what’s available.';
          return;
        }
        notice.textContent = '';
        window.PersonalAssistantFolderContext?.clearRemovalNotice?.();
        await run(ws, btn);
      } catch {
        notice.textContent = 'I couldn’t finish that review. Check folder access and try again.';
      } finally {
        panel.disabled = false;
        controls.inert = false;
        running = false;
        if (notice.textContent === 'Checking…') notice.textContent = '';
        if (row.isConnected && (!btn.isConnected || btn.hidden) && live()) {
          const focus = panel.hidden ? entry : panel.querySelector('h4') || panel;
          if (focus !== entry) focus.tabIndex = -1;
          focus.focus({ preventScroll: true });
          transcript?.revealControl(focus, !panel.hidden);
        }
      }
    };
    return btn;
  }
  function show(...children) {
    const teamNow = row.isConnected && thread();
    if (children.length && !samePlace(team.get(idea.area), teamNow?.get?.(idea.area))) return;
    panel.replaceChildren(...children);
    panel.hidden = !children.length;
    entry.hidden = !panel.hidden;
    if (live()) transcript?.revealControl(panel.hidden ? entry : panel, !panel.hidden);
  }
  async function mailroom(ws, opener, summaryRow) {
    const { openMailroom } = await import('./downloads-mailroom.js');
    if (!matches(ws)) return;
    openMailroom({
      workspaceId: ws.id,
      link: ws.shared_data.anchor_directory_reference_id,
      slug: ws.folder_slug,
      anchored: true,
      opener: () => opener,
      summaryRow,
      backLabel: '← Back to chat',
      openFiles: () =>
        window.location.assign(workspaceRootURL(ws.folder_slug, { search: 'mode=files' }))
    });
  }
  async function start(ws) {
    if (idea.area === 'downloads') {
      const { reviewDownloads } = await import('./assistant-downloads.js');
      if (matches(ws))
        await reviewDownloads(idea.id, ws, {
          button,
          show,
          notice,
          mailroom,
          current: () => matches(ws)
        });
      return;
    }
    const { reviewDesktop, reviewCollection } = await import('./assistant-folder-results.js');
    if (!matches(ws)) return;
    const review = { button, show, workspace, current: () => matches(ws) };
    if (idea.area === 'documents') return reviewCollection(ws, review);
    await reviewDesktop(idea.id, ws, review);
  }
  function workspace(ws) {
    const hash = idea.area === 'documents' ? 'documents-first-look' : 'desktop-workbench';
    window.location.assign(workspaceRootURL(ws.folder_slug, { hash }));
  }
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

import { RECENT_SONGS_QUERY, lastSavedLabel } from './library-open.js';
import { createLibraryClient } from './library-setup.js';
import { previewBlocker, readFinderSelection } from './music-map-finder.js';
import { workspacePageURL } from './workspace-routes.js';
import { mountRecentProjects } from './music-recent-projects.js';

function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

export function recentSaveRows(page) {
  return page.rows.filter(row => lastSavedLabel(row.last_saved_at)).slice(0, 6);
}

// A visit to the desk reads the same bounded library projections as the shelf.
// The command view reattaches this element across its frequent repaints; a new
// visit gets new reads. No shelf setup, scan or one-click workspace creation.
export function createMusicDashboard(cmd) {
  const home = cmd.workspaceId();
  const client = createLibraryClient(home);
  const shelf = hash => workspacePageURL(cmd.workspaceSlug(), ['assistant'], { hash });
  const root = element('section', '', 'ws-music-desk');
  root.setAttribute('aria-label', 'Project dashboard');
  const header = element('header');
  const library = element('a', 'Project shelf');
  library.href = shelf('projectLibraryPanel');
  header.append(element('h2', 'Pick up where you left off'), library);
  const sessions = element('div', 'Loading session notes…');
  const saved = element('div', 'Loading save dates…');
  const recent = element('section');
  root.append(header, sessions, recent, element('h3', 'Recently saved'), saved);
  root.dispose = mountRecentProjects(recent, client, (item, row, app) => {
    item.append(element('strong', row.name));
    if (row.recap) item.append(element('p', `Ori session note: ${row.recap}`));
    if (row.next_action) item.append(element('p', `Next step: ${row.next_action}`));
    if (row.workspace_id) actions(item, { ...row, connection: 'connected' }, false, app);
    else
      void client
        .request(`/projects/${encodeURIComponent(row.id)}`, { cache: 'no-store' })
        .then(detail => {
          if (item.isConnected) actions(item, detail.row, detail.provider_read_only !== false, app);
        })
        .catch(() => item.append(element('small', 'Project setup status is unavailable.')));
  });

  function actions(item, row, readOnly, app) {
    if (!root.isConnected) return;
    const buttons = element('div', '', 'ws-music-actions');
    const status = element('small');
    status.setAttribute('role', 'status');
    const button = (label, act) => {
      const b = element('button', label, 'ws-cmd-nav-btn');
      b.type = 'button';
      b.onclick = async () => {
        b.disabled = true;
        try {
          await act(b);
        } catch (error) {
          status.textContent = error.message || 'This project could not be verified.';
        } finally {
          b.disabled = false;
        }
      };
      buttons.append(b);
    };
    if (row.connection === 'connected' && row.workspace_id) {
      button('Open workspace', async () => {
        const { view } = await readFinderSelection(home, row, client);
        if (!view.workspaceRoute) throw new Error('The linked workspace is unavailable.');
        if (root.isConnected) cmd.navigateTo(view.workspaceRoute);
      });
      if (readOnly) status.textContent = 'The Home is read-only; desktop opening is unavailable.';
      else if (app?.name && (!row.format || row.format === app.format)) {
        button(`Open in ${app.name}`, async () => {
          status.textContent = `Checking the project and ${app.name} on this computer…`;
          const result = await client.post(`/projects/${encodeURIComponent(row.id)}/open-in-app`, {
            workspace_id: row.workspace_id
          });
          status.textContent = result.suppressed
            ? 'Request verified. Desktop launches are disabled in this sandbox.'
            : `Open requested in ${app.name}.`;
        });
      }
    } else {
      const reason = previewBlocker({ row, provider_read_only: readOnly });
      if (reason) status.textContent = reason;
      else
        button('Set up workspace…', trigger =>
          cmd.openLibrarySetupSheet(trigger, null, '', row.id)
        );
    }
    item.append(buttons, status);
  }

  void client
    .request('/resume', { cache: 'no-store' })
    .then(view => {
      sessions.replaceChildren();
      if (!view.cards.length) sessions.textContent = 'No session notes saved yet.';
      for (const card of view.cards.slice(0, 3)) {
        const item = element('article');
        const session = card.session;
        const notes = element('a', 'View session notes');
        notes.href = shelf(`project-session=${encodeURIComponent(card.entry_id)}`);
        const date = new Date(session.updated_at).toLocaleDateString();
        item.append(
          element('small', `Session note · ${date}`),
          element('h3', card.name),
          element('p', session.recap || session.goal),
          notes
        );
        const next = card.project_next_action || session.next_action;
        if (next) notes.before(element('p', `Next step: ${next}`));
        sessions.append(item);
        if (card.workspace_id) {
          actions(
            item,
            {
              id: card.entry_id,
              workspace_id: card.workspace_id,
              connection: 'connected',
              format: card.format
            },
            view.provider_read_only !== false,
            view.project_app
          );
        } else {
          // Session history intentionally carries no setup authority. Only the
          // shelf detail can say whether this record is eligible for review.
          void client
            .request(`/projects/${encodeURIComponent(card.entry_id)}`, { cache: 'no-store' })
            .then(detail => {
              actions(
                item,
                { ...detail.row, workspace_id: detail.workspace_id },
                detail.provider_read_only !== false,
                view.project_app
              );
            })
            .catch(() => item.append(element('small', 'Project setup status is unavailable.')));
        }
      }
    })
    .catch(() => {
      sessions.textContent = 'Session notes could not be loaded.';
    });
  void client
    .request(`/projects?${RECENT_SONGS_QUERY}&folder_sections=1`, { cache: 'no-store' })
    .then(page => {
      const rows = recentSaveRows(page);
      saved.replaceChildren();
      if (!rows.length) saved.textContent = 'No project file save dates yet.';
      for (const row of rows) {
        const item = element('article', '', 'ws-music-save');
        item.append(
          element('strong', row.name),
          element('small', lastSavedLabel(row.last_saved_at))
        );
        if (row.folder_label) item.append(element('small', row.folder_label));
        actions(item, row, page.provider_read_only !== false, page.project_app);
        saved.append(item);
      }
    })
    .catch(() => {
      saved.textContent = 'Project save dates could not be loaded.';
    });
  return root;
}

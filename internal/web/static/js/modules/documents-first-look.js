import { documentsGuide } from './documents-guide.js';
import { askManagerLabel, documentsExplore } from './documents-explore.js';
import { namesToAskAbout } from './documents-chat-names.js';
import { chooseNames, insideDocuments } from './documents-names.js';
import { nameChoices } from './documents-request.js';
import {
  reportGroups,
  overviewLead,
  namedLine,
  connectionBrief,
  shelf,
  evidence
} from './documents-overview.js';
import { collectionContext } from './documents-library-history.js';
import { tagIntroduction } from './document-tags.js';
import {
  collectionEditor,
  discoveryActions,
  discoveryProgress,
  focusSuggestion,
  documentsChoice
} from './documents-library-folders.js';

// The owner sees the saved listing, never a live directory browser. Keep the
// revision with the controls that showed it; a map repaint is not a refresh.
// `chat` continues in the manager's chat, where the questions are.
export function mountDocumentsFirstLook(host, draft, openLibrary, refresh, chat) {
  const panel = host.querySelector('[data-documents-report]');
  const report = draft.first_look;
  // Teaching needs no first look. One that starts or finishes behind it leaves
  // what is being written alone. The report is there when the dialog reopens.
  if (host.open && !panel.hidden && panel.dataset?.screen === 'teach') return;
  if (!report) {
    panel.hidden = true;
    panel.cancelReview?.();
    panel.replaceChildren?.();
    panel.openGuide = () => {
      panel.hidden = false;
      // Closing brings the first look invitation back.
      panel.cancelReview = () => {
        panel.hidden = true;
        delete panel.dataset.screen;
        delete panel.cancelReview;
      };
      teach(() => host.close());
    };
    return;
  }
  panel.hidden = false;
  if (host.open && panel.dataset.lookTicket === draft.look_ticket && panel.childElementCount)
    return;
  panel.cancelReview?.();
  panel.dataset.folderAgentCard = 'reported';
  panel.dataset.workspaceId = draft.workspace_id;
  panel.dataset.lookTicket = draft.look_ticket;
  function node(tag, text, style = '') {
    const el = host.ownerDocument.createElement(tag);
    el.className = style;
    el.textContent = text;
    return el;
  }
  function teach(back) {
    documentsGuide({
      node,
      button,
      panel,
      start,
      back,
      id: draft.workspace_id,
      manager: draft.manager.name,
      talk: chat.open,
      drafts: chat.drafts,
      saved() {
        host.close();
        chat.refreshed();
        globalThis.Toast?.success('BASE.md saved in the Documents workspace.');
      }
    });
  }
  const talkLabel = `Talk it through with ${draft.manager.name}`;
  function button(label, fn, primary = false) {
    const control = node(
      'button',
      label,
      `btn btn-sm ${primary ? 'btn-primary' : 'btn-outline-secondary'}`
    );
    control.type = 'button';
    const icon = {
      'More options': 'three-dots',
      'Explore further': 'search',
      'View evidence': 'eye',
      'Back to report': 'arrow-left',
      'Open Library': 'book',
      'Read locally': 'display'
    }[label];
    if (icon) {
      const art = node('i', '', 'bi bi-' + icon + ' me-2');
      art.setAttribute('aria-hidden', 'true');
      control.prepend(art);
    }
    if (
      [chooseNames, talkLabel, askManagerLabel(draft.manager.name), 'Review collections'].includes(
        label
      )
    ) {
      const arrow = node('i', '', 'bi bi-arrow-right ms-2');
      arrow.setAttribute('aria-hidden', 'true');
      control.append(arrow);
    }
    control.onclick = fn;
    return control;
  }

  const request = (fields, signal) => documentsChoice(draft.workspace_id, fields, signal);
  const drafts = new Map();
  const undoDrafts = new Map();
  const excludedExcerpts = new Set();
  // A name left out here stays out in the chat, and the other way round.
  const choices = chat?.choices || nameChoices();
  const ui = { node, button, panel };
  let screen = 'report';
  let activeId = report.suggestions?.find(g => !g.group)?.id;
  let review;
  let shared = [];
  let links = [];
  panel.cancelReview = () => {
    if (review?.cancel()) void recover(draft.first_look.revision, '');
    drafts.clear();
    undoDrafts.clear();
    excludedExcerpts.clear();
    shared = [];
    links = [];
    delete panel.openGuide;
    delete panel.cancelReview;
  };
  function start(label, screen) {
    const title = node('h2', label, 'doc-title');
    title.tabIndex = -1;
    panel.dataset.screen = screen;
    panel.replaceChildren(title);
    host.scrollTop = 0;
    if (host.open) title.focus({ preventScroll: true });
    return title;
  }
  function accept(next, revision) {
    if (draft.first_look?.revision === revision) draft.first_look = next;
    host.ownerDocument.dispatchEvent(
      new CustomEvent('ori:documents-look-changed', { detail: { workspaceID: draft.workspace_id } })
    );
  }
  // A lost reply can hide a committed names review. Only read saved
  // state here, never replay the request or authorize another model call.
  async function recover(revision, message) {
    const heading = host.open && start('Checking saved report…', 'share');
    const latest = await refresh();
    const valid = latest?.first_look && latest.look_ticket === draft.look_ticket;
    if (valid) accept(latest.first_look, revision);
    if (!heading || !host.open || !panel.contains(heading)) return;
    if (!valid) {
      heading.textContent = 'Couldn’t check the saved report';
      panel.append(
        node('p', message),
        button('Reload report', () => location.reload())
      );
      return;
    }
    screen = 'report';
    const changed = latest.first_look.revision !== revision;
    if (changed) activeId = latest.first_look.suggestions?.find(g => !g.group && !g.local)?.id;
    draw(latest.first_look, changed ? 'Restored the latest saved report.' : message);
  }
  function draw(raw, message = '', previous = null) {
    review?.cancel();
    const editing = screen === 'editor';
    const options = screen === 'options';
    const groups = reportGroups(raw, links);
    const active = groups.find(g => g.id === activeId) || groups.find(g => !g.group) || groups[0];
    const data = active
      ? {
          ...focusSuggestion(raw, active),
          members: active.options,
          question: raw.question,
          next: raw.next
        }
      : raw;
    const folders = data.folders || [];
    const title = start(
      options
        ? 'First look options'
        : editing
          ? 'Review collections'
          : groups.length || data.names_checked
            ? 'What I found in Documents'
            : 'Inside Documents',
      screen
    );
    const status = node('p', message, 'doc-status');
    status.setAttribute('role', 'status');
    panel.append(status);
    const back = (text = '') => {
      screen = 'report';
      draw(raw, text);
    };
    const library = draft.library_unavailable ? null : openLibrary;
    const available = (data.readable || []).filter(name => !shared.some(row => row.name === name));
    panel.openGuide = () => teach(() => host.close());
    const onward = () =>
      namesToAskAbout(data).length ? button(talkLabel, () => chat.open(), true) : null;
    review = documentsExplore({
      ...ui,
      host,
      request,
      manager: draft.manager.name,
      data: { ...data, readable: available },
      start,
      back,
      recover: message => recover(data.revision, message),
      excludedExcerpts,
      choices,
      access: library ? () => library({ access: true }) : null,
      complete: (result, chosen) => {
        if (result.report) {
          accept(result.report, data.revision);
          activeId = result.report.suggestions?.find(g => !g.group && !g.local)?.id;
          screen = 'report';
          draw(
            result.report,
            result.omitted ? 'I left out suggestions I couldn’t verify against your selection.' : ''
          );
          return;
        }
        shared.push(...chosen);
        const fresh = (result.connections || []).map(c => ({
          ...c,
          name: chosen[c.document - 1].name
        }));
        links.push(...fresh);
        const match = reportGroups(raw, fresh).find(g => g.sources.length);
        if (match) activeId = match.id;
        back(
          !fresh.length
            ? 'I couldn’t verify a connection in those excerpts. Your Library is unchanged.'
            : !match
              ? 'I found a connection outside the suggested collections. Review the folders in Ungrouped.'
              : ''
        );
      }
    });
    async function choose(action, fields, receipt) {
      const revision = data.revision;
      panel.querySelectorAll('button, input').forEach(el => {
        el.disabled = true;
      });
      status.textContent = 'Checking your selection…';
      try {
        const next = await request({ revision, action, ...fields });
        accept(next, revision);
        if (!panel.contains(title)) return;
        const id = fields?.suggestion_id;
        if (id) {
          if (!data.group && drafts.has(id)) undoDrafts.set(id, drafts.get(id));
          drafts.delete(id);
          if (
            ['undo', 'undo_collection'].includes(action) &&
            !next.suggestions?.find(g => g.id === id)?.group &&
            undoDrafts.has(id)
          ) {
            drafts.set(id, undoDrafts.get(id));
            undoDrafts.delete(id);
          }
        }
        draw(next, receipt, data);
        panel.querySelector('h2').focus();
      } catch {
        status.textContent =
          'I couldn’t confirm that choice. Reload to check the saved report and folder identities.';
        status.append(button('Reload report', () => location.reload()));
      }
    }
    if (options) {
      const bar = node('div', '', 'doc-between');
      bar.append(button('Back to report', () => back()));
      panel.append(bar);
      renderOptions({
        ...ui,
        data,
        draft,
        request,
        choose,
        host,
        library,
        share: () => review.share()
      });
      return;
    }
    const showOptions = () => {
      screen = 'options';
      draw(raw);
    };
    const view = () => {
      start(
        data.names_checked ? 'What ' + draft.manager.name + ' reviewed' : 'Items in Documents',
        'evidence'
      );
      evidence(ui, data, shared, () => back(), onward());
    };
    if (!active && !data.names_checked) {
      insideDocuments(ui, data, {
        view,
        options: showOptions,
        library,
        onward: onward()
      });
      return;
    }
    if (editing) {
      const bar = node('div', '', 'doc-between');
      bar.append(
        button('Back to report', () => back()),
        node('small', `${data.pending} of ${groups.length} left to review`)
      );
      panel.append(bar);
    } else {
      panel.append(
        namedLine(node, overviewLead(data, groups), folders, 'doc-lead documents-observation')
      );
    }
    if (active)
      shelf(ui, groups, active, id => {
        activeId = id;
        draw(raw);
        panel.querySelector('[aria-pressed="true"]').focus();
      });
    if (editing && active) {
      if (!data.group) panel.append(node('p', active.reason, 'form-text'));
      else if (!data.group.folders)
        panel.append(node('p', 'I’ve left the folders separate, as you chose.'));
      const chosen = drafts.get(active.id)?.folders || data.group?.folders;
      const extra =
        chosen && active.options.filter(f => !active.folders.includes(f) && !chosen.includes(f));
      if (extra?.length)
        panel.append(
          node(
            'p',
            `Your excerpt also mentions ${extra.join(' and ')}. Include these folders only if you want them linked.`,
            'doc-note'
          )
        );
      renderGroup({
        panel,
        node,
        button,
        choose: (action, fields, receipt) =>
          choose(action, { ...fields, suggestion_id: data.suggestion?.id }, receipt),
        data,
        openLibrary: draft.library_unavailable ? null : openLibrary,
        close: () => host.close(),
        drafts,
        redraw: () => {
          drafts.delete(active.id);
          draw(raw);
        }
      });
      collectionContext({ body: panel, node, button, id: draft.workspace_id }, data, previous);

      if (data.pending && data.group)
        panel.append(
          button(
            'Review next collection',
            () => {
              activeId = groups.find(g => !g.group)?.id;
              draw(raw);
            },
            true
          )
        );
    } else {
      if (active) connectionBrief(ui, active);
      else if (folders.length)
        panel.append(
          node(
            'p',
            data.can_ask
              ? 'Choose more names to look for folders that go together.'
              : 'No collection suggested yet. You can group folders yourself under More options.'
          )
        );
      const basis = node('div', '', 'doc-between doc-basis');
      const counts = data.names_checked
        ? `${data.names_checked} of ${data.names_listed} ${data.used_inside_names ? 'top-level ' : ''}names reviewed`
        : `${data.names_listed} names listed locally`;
      basis.append(
        node(
          'small',
          counts +
            (data.partial || data.more ? ' · Partial listing' : '') +
            (shared.length
              ? ' · ' + countOf(shared.length, 'excerpt') + ' shared this visit'
              : ' · Names only')
        ),
        button('View evidence', view),
        button('More options', showOptions)
      );
      panel.append(basis);
      const actions = node('div', '', 'doc-actions');
      if (available.length && groups.some(g => !g.group || g.group.collection_id))
        actions.append(button('Explore further', () => review.read()));
      else if (library && (!active || data.names_checked || !data.can_ask))
        actions.append(button('Open Library', () => library({})));
      if (data.names_checked && data.guide_names?.length)
        actions.append(button(talkLabel, () => chat.open()));
      if (!active && !data.can_ask && data.review_names?.length)
        actions.append(button('Choose names again', () => review.share(), true));
      else if (!data.names_checked && onward()) actions.append(onward());
      else if (data.can_ask && !active)
        actions.append(button(chooseNames, () => review.share(), true));
      if (active)
        actions.append(
          button(
            data.pending ? 'Review collections' : 'Revisit collections',
            () => {
              screen = 'editor';
              draw(raw);
            },
            Boolean(data.names_checked || !data.can_ask)
          )
        );
      if (actions.childElementCount) panel.append(actions);
    }
  }
  draw(report);
}

// The optional tools can include thousands of folder controls. Build them
// only on request and leave the active collection and edits in this dialog.
function renderOptions({
  panel,
  node,
  button,
  data,
  draft,
  request,
  choose,
  host,
  library,
  share
}) {
  const folders = data.folders || [];
  const files = data.files || [];
  const pending = folders.filter(name => !Object.hasOwn(data.listed || {}, name));
  const more = node('div', '', 'doc-more');
  more.append(
    node(
      'small',
      `${countOf(folders.length, 'folder')} · ${countOf(files.length, 'loose file')} · ${countOf(pending.length, 'folder')} ${data.used_inside_names ? 'without saved listings' : 'not listed inside'}. The first look read no file contents.`
    )
  );
  if (data.can_ask) more.append(button(data.names_checked ? chooseNames : 'Suggest tags', share));
  if (data.basis) more.append(node('small', data.basis));
  const ungrouped = library ? () => library({ room: 'ungrouped' }) : null;
  discoveryProgress({ node, button, body: more, ungrouped }, data, () => host.close());
  discoveryActions({ node, button, body: more }, { ...data, can_ask: false }, choose);
  panel.append(more);
  if (data.question && draft.organizing_interview) {
    const ask = node('div', '', 'documents-question');
    ask.append(
      node('p', data.question),
      button(
        `Answer ${draft.manager.name}`,
        () => host.querySelector('[data-documents-organize]').click(),
        !data.members?.length
      )
    );
    panel.append(ask);
  }
  if (folders.length) {
    const suggested = (data.next || []).filter(name => pending.includes(name));
    const list = node('details', '');
    list.append(
      node(
        'summary',
        suggested.length
          ? `Choose folders to list next · ${suggested.length} suggested`
          : 'Choose folders to list next'
      ),
      node(
        'p',
        'Pick up to three. I’ll list one level of names and dates, not file contents. Nothing is indexed.',
        'form-text'
      )
    );
    const boxes = [];
    const submit = button('List selected folders', () =>
      choose(
        'list',
        { folders: boxes.filter(b => b.checked).map(b => b.value) },
        'Saved the selected listings.'
      )
    );
    submit.disabled = true;
    for (const name of [...suggested, ...folders.filter(f => !suggested.includes(f))]) {
      if (Object.hasOwn(data.listed || {}, name)) {
        const row = data.listed[name];
        list.append(
          node('strong', name),
          node('p', (row.names || []).map(n => n.name).join(' · ') || 'No visible names.')
        );
        if (row.partial) list.append(node('p', 'Partial listing · up to 40 names shown.'));
        continue;
      }
      const label = node('label', '');
      const box = node('input', '');
      box.type = 'checkbox';
      box.value = name;
      boxes.push(box);
      box.onchange = () => {
        const count = boxes.filter(b => b.checked).length;
        submit.disabled = !count;
        for (const b of boxes) b.disabled = !b.checked && count >= 3;
      };
      label.append(box, name);
      if (suggested.includes(name)) label.append(node('small', 'Suggested', 'form-text'));
      list.append(label);
    }
    if (pending.length) list.append(submit);
    panel.append(list);
  }
  if (library) {
    const tags = node('details', '');
    tags.append(node('summary', 'Tags'), tagIntroduction(draft.workspace_id, draft.manager.name));
    panel.append(tags);
  }
  renderShortcuts({
    panel,
    node,
    button,
    choose,
    data,
    request,
    openLibrary: library
  });
}

function countOf(n, label) {
  return `${n} ${label}${n === 1 ? '' : 's'}`;
}

export function savedDocumentNames(data) {
  const rows = [...(data.files || [])];
  for (const [folder, listing] of Object.entries(data.listed || {})) {
    for (const row of listing.names || []) {
      if (!row.folder) rows.push({ ...row, name: `${folder}/${row.name}` });
    }
  }
  return rows;
}

export function weeklyEvidence(data, now = Date.now()) {
  const recent = savedDocumentNames(data)
    .filter(row => {
      const age = now - Date.parse(row.modified);
      return age >= 0 && age < 7 * 86400000;
    })
    .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
  return {
    recent,
    unlisted: (data.folders?.length || 0) - Object.keys(data.listed || {}).length,
    partial: data.partial || Object.values(data.listed || {}).some(row => row.partial)
  };
}

export function renderRecent(body, node, weekly) {
  body.append(
    node('h4', 'Modified in the last seven days'),
    node(
      'p',
      `From saved names and modification dates only. ${countOf(weekly.unlisted, 'folder')} without saved listings. No new scan or scheduled review.`
    )
  );
  if (weekly.partial)
    body.append(node('p', 'Some names were skipped or beyond the listing limit.'));
  for (const file of weekly.recent.slice(0, 20))
    body.append(node('p', `${file.name} · ${new Date(file.modified).toLocaleDateString()}`));
  if (!weekly.recent.length) body.append(node('p', 'No recent dates in the available names.'));
  if (weekly.recent.length > 20)
    body.append(node('small', `Showing 20 of ${weekly.recent.length}.`));
}

function renderShortcuts({ panel, node, button, choose, data, request, openLibrary }) {
  const files = savedDocumentNames(data);
  const favorites = data.favorites || [];
  const find = node('details', '');
  find.append(
    node(
      'summary',
      `Find by name · ${files.length} saved · ${countOf(favorites.length, 'favorite')}`
    ),
    node(
      'p',
      `From the first look on ${new Date(data.observed_at).toLocaleDateString()} and folders you listed. These are saved names, not live files. Favorites appear first and never open a file.`,
      'form-text'
    )
  );
  const search = node('input', '', 'form-control my-2');
  search.type = 'search';
  search.placeholder = 'Filter saved names';
  search.setAttribute('aria-label', 'Find by name');
  const results = node('div', '');
  const access = () => openLibrary({ access: true });
  const draw = () => {
    results.replaceChildren();
    const term = search.value.trim().toLowerCase();
    const hits = files
      .filter(f => f.name.toLowerCase().includes(term))
      .sort((a, b) => Number(favorites.includes(b.name)) - Number(favorites.includes(a.name)));
    if (!hits.length)
      results.append(
        node(
          'p',
          openLibrary
            ? 'No matches in this snapshot. Check filename access for a wider search.'
            : 'No matches in this snapshot.'
        )
      );
    for (const { name, modified } of hits.slice(0, 32)) {
      const row = node('article', '', 'my-2');
      const favorite = favorites.includes(name);
      const controls = node('div', '', 'documents-look__actions');
      const base = name.split('/').pop();
      controls.append(
        button(favorite ? 'Remove favorite' : 'Save favorite', () =>
          choose(
            favorite ? 'unfavorite' : 'favorite',
            { name },
            favorite ? 'Shortcut removed.' : 'Favorite saved.'
          )
        )
      );
      if (openLibrary)
        controls.append(button('Find in Library', () => openLibrary({ term: base })));
      if (!favorite && favorites.length >= 32) controls.firstChild.disabled = true;
      row.append(
        node('strong', name),
        node('p', `Modified ${new Date(modified).toLocaleString()}`, 'form-text'),
        controls
      );
      results.append(row);
      if (name.includes('/') || !/\.(pdf|docx|md|csv|txt)$/i.test(name)) continue;
      const preview = node('div', '');
      row.append(preview);
      async function read(approval) {
        preview.replaceChildren(node('p', approval ? 'Reading locally…' : 'Checking access…'));
        try {
          const result = await request({
            revision: data.revision,
            action: approval ? 'read_once' : 'review_read',
            name,
            approval
          });
          if (!preview.isConnected) return;
          if (approval) {
            preview.replaceChildren(
              node('blockquote', result.text),
              node('p', result.truncated ? 'Partial excerpt.' : 'Local excerpt.'),
              button('Clear excerpt', () => preview.replaceChildren())
            );
          } else {
            preview.replaceChildren(
              node(
                'p',
                `Read ${name} once on this computer? Up to 1 MiB, showing a short excerpt. No indexing, model or saved text.`
              ),
              button('Read once', () => read(result.approval), true),
              button('Cancel read', () => preview.replaceChildren())
            );
          }
        } catch {
          preview.replaceChildren(
            node(
              'p',
              'Check the original version and workspace read access. No excerpt is available.'
            )
          );
          if (openLibrary) preview.append(button('Folder access', access));
        }
      }
      controls.append(button('Review one-time read', () => read()));
    }
    if (hits.length > 32) results.append(node('p', 'Showing 32 matches. Narrow your search.'));
    if (favorites.length >= 32) results.append(node('p', 'Remove a favorite to save another.'));
  };
  search.oninput = draw;
  find.ontoggle = () => {
    if (find.open) draw();
    else results.replaceChildren();
  };
  find.append(search, results);
  if (!openLibrary) {
    const week = node('details', '');
    const recent = node('div', '');
    week.append(node('summary', 'Weekly review'), recent);
    week.ontoggle = () => {
      recent.replaceChildren();
      if (week.open) renderRecent(recent, node, weeklyEvidence(data));
    };
    panel.append(
      find,
      week,
      node(
        'p',
        'Library search and indexed dates are unavailable here. Your saved names are still available.',
        'form-text'
      )
    );
    return;
  }
  const actions = node('div', '', 'documents-look__actions');
  actions.append(
    button('Documents Library', () => openLibrary({})),
    button('Weekly review', () => openLibrary({ weekly: weeklyEvidence(data) })),
    button('Folder access', access)
  );
  const library = node('details', '');
  library.append(node('summary', 'Library, weekly review and access'), actions);
  panel.append(find, library);
}

function renderGroup({ drafts, panel, node, button, choose, data, openLibrary, close, redraw }) {
  const group = data.group;
  const actions = node('div', '', 'documents-look__actions');
  const skip = () => choose('dismiss', {}, 'Skipped. Nothing saved.');
  if (group?.folders) {
    const summary = node('div', '', 'documents-kept');
    summary.append(
      node('strong', `${group.name} · ${countOf(group.folders.length, 'folder')}`),
      node('p', group.folders.join(' · '))
    );
    const exceptions = data.members.filter(f => !group.folders.includes(f));
    if (exceptions.length) summary.append(node('p', `Separate: ${exceptions.join(' · ')}`));
    panel.append(summary);
  }
  if (!group && data.members?.length) {
    if (openLibrary) {
      panel.append(collectionEditor({ node, button, choose, data, skip, drafts }));
    } else {
      panel.append(
        node(
          'p',
          'Library unavailable. You can skip this suggestion, but cannot save a collection here.'
        )
      );
      actions.append(button('Skip this suggestion', skip));
    }
  } else if (group?.collection_id && group.folders && openLibrary) {
    const edit = button('Edit collection', () => {
      const editor = collectionEditor({
        drafts,
        node,
        button,
        data,
        choose,
        cancel: () => {
          redraw();
          panel.querySelector('h2').focus();
        }
      });
      actions.replaceWith(editor);
      editor.querySelector('input').focus();
    });
    actions.append(
      button('Open collection', () => openLibrary({ collection: group.collection_id }), true),
      button('Done', close),
      edit
    );
  } else if (group?.action === 'keep' && openLibrary) {
    panel.append(
      node(
        'p',
        'This group is only in First look. Save the same links in Documents Library → Shelves?'
      )
    );
    actions.append(
      button('Save collection', () => choose('convert_group', {}, 'Collection saved.'), true)
    );
  } else {
    if (group?.folders && !openLibrary)
      panel.append(
        node('p', 'Library unavailable. Check the Documents connection before opening or editing.')
      );
    if (!group) panel.append(node('p', 'No collection suggested from these names.'));
    actions.append(button('Finish', close));
  }
  if (group && (!group.collection_id || openLibrary))
    actions.append(
      button('Undo decision', () =>
        choose(group.collection_id ? 'undo_collection' : 'undo', {}, 'Restored the previous view.')
      )
    );
  if (actions.childElementCount) panel.append(actions);
}

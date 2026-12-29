import { chromeText as text } from './workspace-command-chrome.js';
import { openCollectedForm } from './music-collected.js';
import { node, button } from './personal-vault.js';
import { softwareStart } from './base-projects.js';
import { reviewBase } from './base-look.js';
import { reviewBaseGroups } from './base-groups.js';
import {
  sourcePicker,
  reviewNames,
  reviewNameList,
  baseFileSources
} from './base-guide-sources.js';

const helpOptions = [
  'Keep track of new information',
  'Organize resources',
  'Track decisions and progress',
  'Suggest next steps'
];

export function guideManager(c) {
  const roster = c.roleRoster;
  if (!c.page?.interestBase || roster?.workspace_id !== c.workspaceId()) return '';
  const role = roster.roles?.find(
    r => r.role_id === 'group-manager' && r.primary && r.scope === 'home'
  );
  return role?.state === 'filled' &&
    !role.read_only &&
    !role.needs_clear &&
    role.agent?.name === roster.entry_agent_name
    ? role.agent?.name || ''
    : '';
}

export async function guideRequest(id, body, request = fetch, signal) {
  const response = await request('/api/workspaces/' + encodeURIComponent(id) + '/base-guide', {
    cache: 'no-store',
    signal,
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      : {})
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = Error(
      data?.error?.message ||
        data?.message ||
        (typeof data?.error === 'string' && data.error) ||
        'Couldn’t verify setup. Reopen to check.'
    );
    error.status = response.status;
    throw error;
  }
  if (body?.action?.startsWith('look_')) {
    if (body.action === 'look_guide_read' && data.introductions?.length) return data;
    if (body.action === 'look_guide_draft' && data.proof && data.draft?.projects?.length)
      return data;
    if (body.action === 'look_guide_save' && data.revision && data.manager && data.project_guide)
      return data;
    if (body.action === 'look_follow' && data.answer && data.quote) return data;
    if (
      ['look_preview', 'look_read', 'look_guide_preview'].includes(body.action) &&
      data.provider &&
      data.model &&
      data.payload &&
      data.instructions &&
      data.review &&
      Array.isArray(data.positions)
    )
      return data;
    if (
      body.action === 'look_suggest' &&
      (data.observation || data.summaries?.length) &&
      data.question &&
      data.choices?.length >= 2
    )
      return data;
    if (
      Array.isArray(data.labels) &&
      (body.action === 'look_sources'
        ? data.snapshot
        : body.action === 'look_inspect' && data.inspection)
    )
      return data;
    throw Error('Couldn’t verify this review. Reopen to check.');
  }
  if (body?.action?.startsWith('group_')) {
    if (
      body.action === 'group_preview' &&
      data.review &&
      data.snapshot &&
      Array.isArray(data.labels) &&
      Array.isArray(data.selection) &&
      data.provider &&
      data.model
    )
      return data;
    if (body.action === 'group_suggest' && data.proof && data.groups?.length) return data;
    if (body.action === 'group_apply' && data.saved === true) return data;
    throw Error('Couldn’t verify the response. Reopen to check.');
  }
  if (body?.action === 'preview_guide_file') {
    if (data.review && data.guide?.projects?.length) return data;
    throw Error('Couldn’t verify BASE.md. Reopen the file to try again.');
  }
  if (
    body?.action === 'preview'
      ? !data.review || !data.provider || !data.model
      : body?.action === 'suggest'
        ? !Array.isArray(data.areas) || !data.areas.length
        : !data.revision || !data.manager
  )
    throw Error('Couldn’t verify the response. Reopen to check.');
  return data;
}

function offerState(c) {
  const manager = guideManager(c);
  const state = c.baseGuide;
  return manager && state?.id === c.workspaceId() && state.manager === manager ? state : null;
}

const control = (action, label) =>
  `<button type="button" data-guide="${action}">${text(label)}</button>`;

function hasMaterials(c) {
  const files = baseFileSources(c.page);
  return Boolean(
    files.files.length ||
    files.folders.length ||
    (c.baseCollection?.id === c.workspaceId() && c.baseCollection.collected?.items.length)
  );
}

export function baseGuideHTML(c) {
  const state = offerState(c);
  if (!state) return '';
  if (state.error)
    return `<div class="base-offer"><span role="alert">${text(state.error)}</span>${control('retry', 'Check setup')}</div>`;
  const g = state.data;
  if (!g) return '';
  const saved = g.confirmed;
  const reviewFile = ['found', 'changed'].includes(g.guide_file);
  const guide =
    g.project_guide || g.file_approved || reviewFile
      ? control('guide', !g.project_guide && reviewFile ? 'Review BASE.md' : 'Base guide')
      : '';
  const later = g.later && !saved && !guide;
  const review = hasMaterials(c)
    ? control('look', 'Review my Base') + control('groups', 'Review names')
    : '';
  const collection =
    c.baseCollection?.id === c.workspaceId() && c.baseCollection.collected?.collection;
  const projects =
    collection?.interest === 'code' && baseFileSources(c.page).folders.filter(row => row.marker);
  const starred = projects?.length && projects.some(row => collection.stars?.[row.itemID]);
  const draftNote =
    saved && !g.draft && !c.baseCollection?.collected?.items?.some(item => item.kind === 'idea');
  const showActive =
    starred &&
    !saved &&
    !g.draft &&
    !(c.baseFilter?.id === c.workspaceId() && c.baseFilter.value === 'active');
  let hint = 'Bring in a folder, a file, a link or a note. You can add more anytime.';
  if (projects?.length) {
    hint = starred
      ? showActive
        ? 'Pick up where you left off with your starred projects.'
        : 'Unstar a project when you’re done. It stays in All projects.'
      : 'Star the projects you’re working on to keep them in Active projects.';
  } else if (review) {
    hint = collection?.groups
      ? 'Add more materials or review names to update your groups.'
      : 'Explore what you’ve collected and decide where to start. You choose what to share.';
  }
  if (g.project_guide) hint = 'Your Base guide is ready. You can review or update it anytime.';
  else if (reviewFile) hint = 'Review BASE.md before your manager uses it in chat.';
  else if (g.file_approved)
    hint = 'Your manager can’t use this guide. Check BASE.md in the Base folder.';
  const title = g.draft
    ? 'Continue setup'
    : saved
      ? 'Edit setup'
      : later
        ? 'Set up with ' + g.manager
        : review
          ? 'Add more'
          : 'Let’s set up';
  if (later) return `<div class="base-offer is-later">${control('open', title)}${review}</div>`;
  const copy = g.draft
    ? 'Ready to pick up where we left off? Step ' + g.step + ' of 4.'
    : saved
      ? saved.purpose
      : hint;
  const action = g.draft
    ? control('discard', 'Discard draft')
    : saved || guide
      ? control('chat', 'Talk to ' + g.manager)
      : control('later', 'Maybe later');
  return `<section class="base-offer" aria-label="Base setup">
      ${c.agentCharacterHTML?.({ name: g.manager }) || ''}
      <div class="guide-message"><strong>${text(g.manager)} · Base manager</strong><p>${text(copy)}</p>
      ${!g.draft && saved?.areas?.length ? '<div class="guide-areas">' + saved.areas.map(area => '<span>' + text(area) + '</span>').join('') + '</div>' : ''}</div>
      <div class="guide-buttons">${showActive ? control('active', 'Show active projects') : ''}${guide}${review}${draftNote ? control('note', 'Draft a note') : ''}${control('open', title)}${action}</div>
    </section>`;
}

// A local, editable starting point. Nothing is sent or saved by drafting.
export function firstNote(goal) {
  return {
    title: 'Getting started',
    text: goal + '\n\nWhat do I already know?\n\nWhat would I like to find out?\n\nMy next step'
  };
}

function reviewFirstNote(c, env, state) {
  const { id, active, refresh } = env;
  const trigger =
    c.container.querySelector('[data-guide="note"]') ||
    c.container.querySelector('[data-guide="open"]');
  if (!state.data.confirmed || state.data.draft) return;
  openCollectedForm({
    id,
    trigger,
    general: true,
    kind: 'idea',
    initialNote: firstNote(state.data.confirmed.purpose),
    active: () => active() && offerState(c) === state,
    done: async () => {
      if (!active()) return;
      await c.page.loadNotes();
      if (active()) await refresh();
      if (active()) c.container.querySelector('[data-guide="open"]')?.focus();
    }
  });
}

function chat(c, id, manager) {
  const opener = c.container.querySelector('[data-guide="open"]');
  if (!opener || !window.PersonalAssistantPanel?.openManager?.(opener, id, manager))
    window.Toast?.info('Open your manager’s chat from this Base when it’s available.');
}

export function bindBaseGuide(c, host, env) {
  const { id, active } = env;
  const manager = guideManager(c);
  function load() {
    const state = { id, manager };
    c.baseGuide = state;
    guideRequest(id)
      .then(data => {
        if (data.manager !== manager) throw Error('Your manager changed. Reload this Base.');
        state.data = data;
      })
      .catch(error => {
        state.error = error.message;
      })
      .finally(() => {
        if (active() && offerState(c) === state) c.render();
      });
  }
  if (!manager) c.baseGuide = null;
  else if (!offerState(c)) load();
  for (const trigger of host.querySelectorAll('[data-home-press="add-sources"]')) {
    trigger.addEventListener('click', () => {
      if (active()) openGuide(c, env, null);
    });
  }
  const offer = host.querySelector('.base-offer');
  if (offer && c.focusBaseOffer === id) {
    c.focusBaseOffer = null;
    // Wait for Bootstrap to release the hire/assign modal's focus trap.
    const focus = () =>
      requestAnimationFrame(() => {
        if (!active() || manager !== guideManager(c)) return;
        const next = c.container.querySelector('.base-offer [data-guide]');
        next?.focus({ preventScroll: true });
        next?.closest('.base-offer')?.scrollIntoView({ block: 'center' });
      });
    const modal = document.querySelector(
      '#addAgentModal.show, #workspace-detail-add-agent-modal.show'
    );
    if (modal) modal.addEventListener('hidden.bs.modal', focus, { once: true });
    else focus();
  }
  offer?.addEventListener('click', async event => {
    const action = event.target.closest('[data-guide]')?.dataset.guide;
    const state = offerState(c);
    if (!action || !active() || !state || state.busy) return;
    if (action === 'active') return host.querySelector('[data-home-press="show-active"]')?.click();
    if (action === 'retry') return load();
    if (
      action === 'discard' &&
      !window.confirm(
        'Discard your private setup draft? Saved preferences and materials will stay in this Base.'
      )
    )
      return;
    state.busy = true;
    try {
      const check = ['open', 'chat', 'note', 'groups', 'look', 'guide'].includes(action);
      const data = await guideRequest(id, check ? null : { action, revision: state.data.revision });
      if (!active() || offerState(c) !== state) return;
      if (data.manager !== manager) throw Error('Your manager changed. Reload this Base.');
      state.data = data;
      if (['open', 'groups', 'look', 'guide'].includes(action)) openGuide(c, env, state, action);
      else if (action === 'note') reviewFirstNote(c, env, state);
      else if (action === 'chat') chat(c, id, manager);
      else c.render();
    } catch (error) {
      if (active() && offerState(c) === state) {
        state.error = error.message;
        c.render();
      }
    } finally {
      state.busy = false;
    }
  });
}

function openGuide(c, env, state, entry = 'open') {
  if (document.querySelector('dialog.home-review[open]')) return;
  const { id } = env;
  const guided = !!state;
  const dialog = node('dialog', '', 'home-review base-guide');
  const active = () => dialog.open && env.active() && (!state || offerState(c) === state);
  const manager = state?.manager;
  const saved = state?.data.draft || state?.data.confirmed;
  // Existing four-step drafts and preference edits keep their exact progress.
  const collecting = guided && !saved;
  const software =
    c.baseCollection?.id === id && c.baseCollection.collected?.collection?.interest === 'code';
  let materials = false;
  let scratch = false;
  const omitted = new Set();
  let purpose = saved?.purpose || '';
  let areas = [...(saved?.areas || [])];
  // An empty selection in a draft or confirmed setup is intentional.
  const help = new Set(saved ? saved.help : ['Organize resources', 'Suggest next steps']);
  let step = guided ? state.data.step || 1 : 2;
  let preview = null;
  let beforeHelp = areas.length ? 3 : 2;
  let locked = false;
  let saveFailed = false;
  const header = node('header');
  const body = node('section');
  const footer = node('footer');
  const heading = node('h2');
  const notice = node('p');
  heading.id = 'guide-question';
  heading.tabIndex = -1;
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.append(header, body, notice, footer);
  const status = (message, alert = false) => {
    notice.setAttribute('role', alert ? 'alert' : 'status');
    notice.textContent = message;
    notice.scrollTop = 0;
  };
  function busy(value) {
    locked = value;
    dialog.setAttribute('aria-busy', String(value));
    for (const part of [header, body, footer]) part.inert = value;
  }
  function leave(ask = false) {
    if (saveFailed && active()) {
      if (
        !window.confirm(
          'Close setup? The last save was not confirmed. Reopen the Base to check your changes.'
        )
      )
        return;
      // Another tab or a lost response may have changed the saved draft.
      c.baseGuide = null;
    }
    dialog.close();
    if (!env.active()) return;
    if (state) c.render();
    const trigger = c.container.querySelector(
      state ? '[data-guide="' + entry + '"]' : '.interest-base .music-add > summary'
    );
    (trigger || c.container.querySelector('[data-guide="open"]'))?.focus();
    if (ask && state && offerState(c) === state) chat(c, id, manager);
  }
  function preferences(nextAreas) {
    const values = {
      purpose: purpose.trim(),
      areas: nextAreas.map(a => a.trim()).filter(Boolean),
      help: [...help]
    };
    if (new Set(values.areas.map(a => a.toLowerCase())).size !== values.areas.length)
      throw Error('Give each area a different name or clear the extra row.');
    return values;
  }
  async function run(fn, saving = true) {
    if (locked) return;
    if (!active()) return leave();
    busy(true);
    status('Saving…');
    try {
      await fn();
    } catch (error) {
      if (!active()) return;
      status(error.message || 'Couldn’t verify setup. Reopen to check.', true);
      if (!saving) {
        // The preview can replace the focused Remove button or fail while the
        // footer is inert. Leave the keyboard on a way to continue offline.
        busy(false);
        footer.querySelector('.guide-skip')?.focus();
      } else if (!saveFailed) {
        saveFailed = true;
        header.append(button('Close', () => leave()));
      }
    } finally {
      busy(false);
      if (!active() && dialog.open) leave();
    }
  }
  async function write(action, to, nextAreas = areas) {
    const data = await guideRequest(id, {
      action,
      revision: state.data.revision,
      step: to,
      preferences: preferences(nextAreas)
    });
    if (!active() || data.manager !== manager)
      throw Error('Your manager changed. Reopen this Base.');
    state.data = data;
    saveFailed = false;
  }
  // Only replace the old areas when a change of purpose actually saves.
  const purposeChanged = () =>
    step === 1 && purpose.trim() !== (state.data.draft || state.data.confirmed)?.purpose;
  const pause = ask =>
    run(async () => {
      await write('pause', step, purposeChanged() ? [] : areas);
      leave(ask);
    });
  const go = (to, nextAreas = purposeChanged() ? [] : areas) =>
    run(async () => {
      await write('pause', to, nextAreas);
      areas = nextAreas;
      if (to === 4) beforeHelp = step;
      step = to;
      preview = null;
      render();
    });
  const next = (label, fn) => {
    const b = button(label, fn);
    b.type = 'submit';
    footer.append(b);
    return b;
  };
  // The server binds each review to the exact names, goal and model. A
  // change needs a new local preview. Only the final Send calls the model.
  function reviewMaterials(labels, changed = null) {
    return run(async () => {
      status('Checking the model…');
      const plan = reviewNames(labels, omitted);
      const titles = plan.included.map(item => item.title);
      try {
        const result = await guideRequest(id, {
          action: 'preview',
          revision: state.data.revision,
          preferences: { purpose: purpose.trim() },
          titles
        });
        if (!active()) return;
        preview = { ...result, labels, plan, titles };
      } catch (error) {
        // A failed update must never leave an older Send action available.
        if (preview && active()) {
          preview = null;
          render();
        }
        throw error;
      }
      render();
      if (changed) {
        const focusIndex = plan.included.indexOf(changed.item);
        const rows = body.querySelectorAll('.guide-sharing > .guide-name button');
        const target =
          rows[focusIndex] ||
          rows[Math.min(changed.index, rows.length - 1)] ||
          body.querySelector('.guide-sharing summary');
        target?.focus();
      }
    }, false);
  }
  function requestAreas() {
    return run(async () => {
      status('Asking ' + manager + '…');
      const result = await guideRequest(id, {
        action: 'suggest',
        revision: state.data.revision,
        preferences: { purpose: purpose.trim() },
        titles: preview.titles,
        review: preview.review
      });
      if (!active()) return;
      areas = result.areas;
      step = 3;
      preview = null;
      render('Here are my suggestions. You can edit or remove any of them.');
    }, false);
  }
  async function reopenGuide() {
    if (
      !active() ||
      locked ||
      !window.confirm('Discard the unsaved changes and reopen the current guide?')
    )
      return;
    busy(true);
    try {
      const data = await guideRequest(id);
      if (!active()) return;
      if (data.manager !== manager) throw Error('Your manager changed. Reload this Base.');
      state.data = data;
      saveFailed = false;
      lookStep({ openSaved: true });
    } catch (error) {
      if (active()) status(error.message, true);
    } finally {
      busy(false);
    }
  }
  function lookStep({ linkedFolder, openSaved = entry === 'guide' } = {}) {
    reviewBase({
      dialog,
      header,
      body,
      heading,
      footer,
      manager,
      active,
      leave,
      status,
      linkedFolder,
      openSaved,
      guideState: () => state.data,
      saveGuide: async (action, guide, look, review) => {
        busy(true);
        try {
          const data = await guideRequest(id, {
            action,
            revision: state.data.revision,
            write_base_md: action === 'look_guide_save' || action === 'edit_guide' || undefined,
            project_guide: guide,
            look,
            review
          });
          if (
            !active() ||
            data.manager !== manager ||
            Boolean(data.project_guide) !== (action !== 'forget_guide')
          )
            throw Error('Reopen your Base to check the saved guide.');
          state.data = data;
          saveFailed = false;
        } catch (error) {
          saveFailed = true;
          if (error.status === 409 && active()) {
            for (const control of body.querySelectorAll('button')) control.disabled = true;
            footer.replaceChildren(button('Reopen guide', reopenGuide));
          }
          throw error;
        } finally {
          busy(false);
        }
      },
      groups: keys => groupsStep(keys),
      draft: (trigger, initialNote) =>
        openCollectedForm({
          id,
          kind: 'idea',
          general: true,
          trigger,
          active,
          initialNote,
          // Native dialog close restores focus synchronously. Its later close
          // event must not steal a keyboard user's next button press.
          restoreFocus: () => {
            if (!dialog.contains(document.activeElement)) trigger.focus();
          },
          done: async () => {
            if (!active()) return;
            await c.page.loadNotes();
            if (active()) await env.refresh();
            if (active()) leave();
          }
        }),
      request: (action, look, review, signal) =>
        guideRequest(id, { action, revision: state.data.revision, look, review }, fetch, signal)
    });
  }
  function groupsStep(only) {
    reviewBaseGroups({
      header,
      body,
      heading,
      footer,
      manager,
      active,
      leave,
      status,
      busy,
      refresh: env.refresh,
      request: (action, organize, review) =>
        guideRequest(id, {
          action,
          revision: state.data.revision,
          organize: Array.isArray(only) ? { ...organize, only } : organize,
          review
        })
    });
  }
  function collectionStep() {
    header.replaceChildren(
      node('strong', manager + ' · Base manager'),
      button('Close', () => leave())
    );
    heading.textContent = 'Let’s get your Base ready.';
    body.append(node('p', 'What would you like to bring into ' + c.page.workspace.name + '?'));
    sourcePicker(c, { ...env, active, busy, render, status, guided, collecting }, body);
    if (hasMaterials(c)) {
      footer.append(button('Done', () => leave()));
      footer.append(button('Review names', groupsStep));
      next('Review my Base', lookStep);
      return;
    }
    footer.append(
      button('Maybe later', () =>
        run(async () => {
          await write('later');
          leave();
        })
      )
    );
    footer.append(
      button('I’m starting from scratch', () => {
        scratch = true;
        render();
      })
    );
    next('Done', () => leave());
  }
  function goalStep() {
    header.replaceChildren(
      node('strong', manager + ' · Base manager'),
      button('Close', () => leave())
    );
    heading.textContent = 'What would you like to do with this Base?';
    const field = node('label', 'Your goal for ' + c.page.workspace.name);
    const input = node('input');
    input.maxLength = 600;
    input.value = purpose;
    input.placeholder = 'A sentence is enough';
    input.autocomplete = 'off';
    field.append(input);
    body.append(
      field,
      node(
        'p',
        'Saving makes your goal available to ' +
          manager +
          ' in Base chats. You can review a first note before saving it.'
      )
    );
    footer.append(
      button('Back', () => {
        scratch = false;
        render();
      }),
      button('Skip for now', () => leave())
    );
    const save = next('Save goal', () =>
      run(async () => {
        help.clear();
        await write('confirm');
        leave();
        if (env.active() && offerState(c) === state) reviewFirstNote(c, env, state);
      })
    );
    save.disabled = !purpose.trim();
    input.oninput = () => {
      purpose = input.value;
      save.disabled = !purpose.trim();
    };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        save.click();
      }
    };
  }
  function purposeStep() {
    heading.textContent = 'What would you like to do with this Base?';
    const input = node('input');
    input.type = 'text';
    input.maxLength = 600;
    input.value = purpose;
    input.autocomplete = 'off';
    input.placeholder =
      c.baseCollection?.collected?.appearance === 'travel'
        ? 'Plan a trip and collect places to visit'
        : 'Collect ideas, organize references and plan my next project';
    const label = node('label', 'Your purpose for ' + c.page.workspace.name);
    label.append(input);
    body.append(
      node(
        'p',
        'Tell me what you’re working on in a sentence. I’ll use that to help you organize it.'
      ),
      label,
      node(
        'small',
        'Your draft stays private on this device. You decide what to send for suggestions.'
      )
    );
    const reset = node(
      'small',
      'Changing your purpose clears the focus areas in this draft when you continue or pause.'
    );
    reset.hidden = true;
    body.append(reset);
    const ask = button('Talk to ' + manager, () => pause(true));
    body.append(ask, node('small', 'Pauses setup and opens chat without sending your draft.'));
    const advance = next('Continue', () => go(2));
    advance.disabled = !purpose.trim();
    input.oninput = () => {
      purpose = input.value;
      reset.hidden = !purposeChanged() || !areas.some(area => area.trim());
      advance.disabled = !purpose.trim();
    };
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        advance.click();
      }
    };
  }
  function suggestionActions(label, fn) {
    const skip = button('Skip for now', () => go(4));
    skip.className = 'guide-skip';
    footer.append(skip);
    return next(label, fn);
  }
  function sourcesStep() {
    heading.textContent = guided ? 'What do you already have?' : 'Add to Base';
    const labels = sourcePicker(c, { ...env, active, busy, render, status, guided }, body);
    if (!guided) {
      next('Done', () => leave());
      return;
    }
    body.append(node('strong', 'Would you like me to suggest how to organize this Base?'));
    const action = suggestionActions('Suggest organization', () => reviewMaterials(labels));
    const hint = node(
      'small',
      labels.length
        ? 'You’ll review the names before sharing.'
        : 'You’ll review your goal before sharing.',
      'guide-disclosure'
    );
    hint.id = 'guide-disclosure';
    action.setAttribute('aria-describedby', hint.id);
    footer.append(hint);
  }
  function reviewSend() {
    heading.textContent = 'Review before sharing';
    const { labels, plan } = preview;
    body.append(
      node(
        'p',
        'I’ll send ' +
          (plan.included.length ? 'your goal and the names below' : 'only your goal') +
          ' to ' +
          preview.provider +
          ' · ' +
          preview.model +
          '. No files, web pages or note contents are included.'
      )
    );
    const summary = node('div', '', 'guide-summary');
    summary.append(node('small', 'Your goal'), node('strong', purpose.trim()));
    body.append(summary);
    reviewNameList(body, plan, (items, include) => {
      for (const { title } of items) {
        if (include) omitted.delete(title.toLowerCase());
        else omitted.add(title.toLowerCase());
      }
      reviewMaterials(labels, { item: items[0], index: plan.included.indexOf(items[0]) });
    });
    if (preview.codex_cli)
      body.append(
        node(
          'p',
          'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 45 seconds. Replies up to 16 KiB.'
        )
      );
    if (areas.some(a => a.trim()))
      body.append(
        node(
          'p',
          'New suggestions will replace the areas in this draft. Your confirmed preferences stay in effect until you save.'
        )
      );
    suggestionActions('Send and suggest', requestAreas);
  }
  function areaEditor() {
    const rows = node('div', '', 'guide-editor');
    function paint() {
      rows.replaceChildren();
      areas.forEach((value, i) => {
        const row = node('div');
        const input = node('input');
        input.setAttribute('aria-label', 'Area ' + (i + 1));
        input.maxLength = 80;
        input.placeholder = 'Area ' + (i + 1);
        input.value = value;
        input.oninput = () => {
          areas[i] = input.value;
        };
        const remove = button('Remove', () => {
          areas.splice(i, 1);
          paint();
          const inputs = rows.querySelectorAll('input');
          (inputs[i] || inputs[i - 1] || rows.querySelector('button')).focus();
        });
        remove.setAttribute('aria-label', 'Remove area ' + (i + 1));
        row.append(input, remove);
        rows.append(row);
      });
      if (areas.length < 6)
        rows.append(
          button('Add area', () => {
            areas.push('');
            paint();
            [...rows.querySelectorAll('input')].at(-1).focus();
          })
        );
    }
    paint();
    return rows;
  }
  function areaStep() {
    heading.textContent = 'What should we focus on?';
    body.append(
      node(
        'p',
        'Choose up to six areas for this Base. These guide our conversations. They won’t move files or create projects.'
      )
    );
    if (!areas.length) areas.push('');
    body.append(
      areaEditor(),
      button('Skip areas', () => go(4, []))
    );
    next('Continue', () => go(4));
  }
  function helpStep() {
    heading.textContent = 'Here’s how I can help';
    const summary = node('div', '', 'guide-summary');
    summary.append(node('small', 'Your purpose'), node('strong', purpose.trim()));
    areas = areas.map(area => area.trim()).filter(Boolean);
    if (areas.length) {
      const names = node('span', areas.join(' · '));
      const edit = button('Edit focus areas', () => {
        const editor = areaEditor();
        names.replaceWith(editor);
        edit.remove();
        editor.querySelector('input').focus();
      });
      summary.append(node('small', 'Focus areas'), names, edit);
    }
    body.append(summary);
    for (const option of helpOptions) {
      const label = node('label');
      const box = node('input');
      box.type = 'checkbox';
      box.checked = help.has(option);
      box.onchange = () => (box.checked ? help.add(option) : help.delete(option));
      label.append(box, option);
      body.append(label);
    }
    body.append(
      node(
        'p',
        'Saving shares these preferences with ' +
          manager +
          ' in your Base chats. You can change them anytime. Nothing runs in the background.'
      )
    );
    next('Save setup', () =>
      run(async () => {
        await write('confirm');
        leave();
      })
    );
  }
  function render(message = '') {
    busy(false);
    status('');
    header.replaceChildren(
      node('strong', guided ? manager + ' · Step ' + step + ' of 4' : 'Your materials')
    );
    if (guided && !collecting) header.append(button('Pause', () => pause(false)));
    if (saveFailed) header.append(button('Close', () => leave()));
    footer.replaceChildren();
    if (guided && !collecting)
      footer.append(
        button(step === 1 ? 'Cancel' : 'Back', () => {
          if (preview) {
            preview = null;
            render();
          } else if (step === 1) leave();
          else {
            step = step === 4 ? beforeHelp : step - 1;
            render();
          }
        })
      );
    body.replaceChildren(heading);
    if (software && (collecting || !guided) && !materials && !scratch) {
      softwareStart({
        id,
        header,
        body,
        heading,
        footer,
        manager,
        active,
        busy,
        status,
        leave,
        back: () => render(),
        ordinary: () => {
          materials = true;
          render();
        },
        scratch:
          collecting && !hasMaterials(c)
            ? () => {
                scratch = true;
                render();
              }
            : null,
        later: collecting
          ? () =>
              run(async () => {
                await write('later');
                leave();
              })
          : null,
        linked: async (message, directory) => {
          if (!active()) return;
          await c.page.loadDirectories();
          if (active()) await env.refresh();
          if (!active()) return;
          if (directory && guided) {
            const key = 'folder:' + (directory.base_collection_id || directory.id);
            lookStep({ linkedFolder: { key, message } });
          } else render(message);
        }
      });
      if (guided && hasMaterials(c)) next('Review my Base', lookStep);
    } else if (collecting) {
      if (scratch) goalStep();
      else collectionStep();
    } else if (preview) reviewSend();
    else [purposeStep, sourcesStep, areaStep, helpStep][step - 1]();
    if (software && materials && !scratch)
      footer.prepend(
        button('Projects', () => {
          materials = false;
          render();
        })
      );
    dialog.scrollTop = body.scrollTop = 0;
    heading.focus({ preventScroll: true });
    if (message) status(message);
  }
  dialog.addEventListener('cancel', e => {
    e.preventDefault();
    if (!locked) leave();
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  if (entry === 'groups') groupsStep();
  else if (entry === 'look' || entry === 'guide') lookStep();
  else render();
}

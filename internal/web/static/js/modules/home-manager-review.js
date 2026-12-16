// One owner-only editor for the existing library. Opening and changing a draft
// only read catalog records. The final press binds each write to its own review.
import { chromeText as text } from './workspace-command-chrome.js';
import { lowerNoun, songFactsLabel } from './library-open.js';

const changed = 'The Base changed. Close this review and check Overview again.';
const present = value => value !== undefined && value !== null && value !== '';
const clean = value => value.trim().replace(/[\r\n\t]+/g, ' ');
const show = value => (present(value) ? text(value) : 'None');
const idPath = id => '/projects/' + encodeURIComponent(id);

export function timedSteps(minutes, steps) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 480 || steps?.length !== 3) return [];
  if (minutes < 3) return [{ minutes, line: steps[1] }];
  const edge = Math.min(10, Math.ceil(minutes / 6));
  return [edge, minutes - 2 * edge, edge].map((n, i) => ({ minutes: n, line: steps[i] }));
}

export function fieldChanges(row, values) {
  const before = row.status || 'unknown';
  const status = values.active ? 'active' : before === 'active' ? 'on_hold' : before;
  const stage = row.stage && row.stage !== 'unknown' ? row.stage : '';
  const patch = {};
  if (before !== status) patch.status = status;
  if (stage !== values.stage) patch.stage = values.stage;
  if (String(row.priority ?? '') !== values.priority) {
    if (values.priority === '') patch.clear_priority = true;
    else patch.priority = Number(values.priority);
  }
  const next = clean(values.next);
  if ((row.next_action || '') !== next) patch.next_action = next;
  return patch;
}

function stepList(steps) {
  return `<ol class="home-review-steps">${steps.map(s => `<li><b>${s.minutes} min</b><span>${text(s.line)}</span></li>`).join('')}</ol>`;
}

function why(offer) {
  switch (offer.evidence) {
    case 'recap':
      return 'Your last recap · ' + offer.session.recap;
    case 'priority':
      return 'You saved priority ' + offer.project.priority + '.';
    case 'next_action':
      return 'You saved this next action.';
    case 'active':
      return 'You marked this as active.';
    case 'open_goal':
      return offer.session.goal;
    default:
      return '';
  }
}

function options(items, chosen) {
  return items
    .map(
      ([value, label]) =>
        `<option value="${text(value)}"${value === chosen ? ' selected' : ''}>${text(label)}</option>`
    )
    .join('');
}

function fieldsHTML(row, stages) {
  const stage = row.stage === 'unknown' ? '' : row.stage || '';
  const labels = stages.map(s => [s.id, s.label]);
  if (stage && !labels.some(([id]) => id === stage)) labels.push([stage, stage]);
  const priority = ['0', '1', '2', '3', '4', '5'].map(v => [v, v]);
  return `<fieldset class="home-review-row">
 <label><input type="checkbox" name="active" ${row.status === 'active' ? 'checked' : ''}>${text(row.name)}</label>
 <details><summary>Edit details</summary>
 <div class="home-review-pair">
 <label>Stage<select name="stage">${options([['', 'None'], ...labels], stage)}</select></label>
 <label>Priority<select name="priority">${options([['', 'None'], ...priority], String(row.priority ?? ''))}</select></label>
 </div>
 <label>Next action<input name="next" maxlength="240" value="${text(row.next_action)}"></label>
 </details></fieldset>`;
}

function reviewFields(row, form, stages) {
  const patch = fieldChanges(row, {
    active: form.elements.active.checked,
    stage: form.elements.stage.value,
    priority: form.elements.priority.value,
    next: form.elements.next.value
  });
  if (!Object.keys(patch).length) return null;
  const label = id => stages.find(s => s.id === id)?.label || id;
  const lines = [];
  function diff(name, before, after) {
    lines.push(`<li>${name} · ${show(before)} → <strong>${show(after)}</strong></li>`);
  }
  if ('status' in patch)
    diff('Status', row.status?.replace('_', ' '), patch.status.replace('_', ' '));
  if ('stage' in patch) diff('Stage', label(row.stage), label(patch.stage));
  if ('priority' in patch || patch.clear_priority) diff('Priority', row.priority, patch.priority);
  if ('next_action' in patch) diff('Next action', row.next_action, patch.next_action);
  return {
    path: idPath(row.id) + '/fields',
    body: { if_fields_revision: row.fields_revision, patch },
    html: `<h3>${text(row.name)}</h3><ul>${lines.join('')}</ul>`
  };
}

export function openManagerReview({ view, offer, trigger, current, check, done }) {
  const doc = trigger.ownerDocument;
  if (!current() || doc.querySelector('dialog.home-review[open]')) return;
  const dialog = doc.createElement('dialog');
  dialog.className = 'home-review';
  dialog.setAttribute('aria-labelledby', 'home-review-title');
  const lead = trigger.closest('.home-experience')?.querySelector('.home-experience-lead');
  dialog.innerHTML = `<header><button type="button" class="btn-close" aria-label="Cancel"></button></header>
 <form><section><h2 tabindex="-1" id="home-review-title"></h2>
 <div data-editor></div><div data-confirm hidden></div>
 <p class="home-review-hint">Only Base records change. No files, apps, workspaces or tickets are opened or created.</p>
 <p role="alert" tabindex="-1"></p></section>
 <footer><button type="button" data-back>Not now</button><button type="submit">Review changes</button></footer></form>`;
  const find = selector => dialog.querySelector(selector);
  if (lead) find('header').prepend(lead.cloneNode(true));
  else find('header').prepend('Base');
  const editor = find('[data-editor]'),
    confirm = find('[data-confirm]'),
    alert = find('[role=alert]'),
    title = find('h2');
  const submit = find('[type=submit]'),
    back = find('[data-back]'),
    close = find('.btn-close');
  const noun = lowerNoun(view.words);
  const base =
    '/api/workspaces/' + encodeURIComponent(view.workspace_id) + '/assistant-program/library';
  let saving = false,
    loading = false,
    message = '',
    pending = null,
    draftTitle = '',
    rows = [];
  const active = offer.action === 'choose_active',
    recap = offer.action === 'recap';
  let draft;
  function heading(label) {
    title.textContent = label;
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }
  function fail(error) {
    alert.textContent = error.message;
    alert.focus();
  }
  function dismiss() {
    if (!saving) dialog.close();
  }
  close.onclick = dismiss;
  dialog.addEventListener('cancel', e => {
    if (saving) e.preventDefault();
  });
  dialog.addEventListener('keydown', e => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (message) void done(message);
    else if (trigger.isConnected) trigger.focus();
    else doc.querySelector('.home-experience-actions > button')?.focus();
  });
  doc.body.append(dialog);
  dialog.showModal();
  async function call(path, body) {
    if (!current() || !dialog.open) throw new Error(changed);
    const response = await fetch(base + path, {
      cache: 'no-store',
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: JSON.stringify(body)
          }
        : {})
    });
    if (!response.ok)
      throw new Error(
        response.status === 409
          ? changed
          : 'Could not confirm this record. Check Overview before trying again.'
      );
    const result = await response.json();
    if (result.provider_read_only) throw new Error(changed);
    return result;
  }
  async function load(fn) {
    if (loading || saving) return;
    loading = true;
    submit.disabled = true;
    try {
      await fn();
    } catch (error) {
      if (dialog.open) fail(error);
    } finally {
      loading = false;
      submit.disabled = !draft;
    }
  }
  function edit(label, html, fn) {
    draftTitle = label;
    draft = fn;
    pending = null;
    editor.innerHTML = html;
    editor.hidden = false;
    confirm.hidden = true;
    alert.textContent = '';
    submit.hidden = !fn;
    submit.textContent = active ? 'Review changes' : recap ? 'Review recap' : 'Review plan';
    back.textContent = 'Not now';
    heading(label);
  }
  back.onclick = () => {
    if (!pending) {
      dismiss();
      return;
    }
    pending = null;
    confirm.hidden = true;
    editor.hidden = false;
    alert.textContent = '';
    back.textContent = 'Not now';
    submit.textContent = active ? 'Review changes' : recap ? 'Review recap' : 'Review plan';
    heading(draftTitle);
  };

  // Load one page at a time. Cursors and the revision tie all selections
  // to the same snapshot, including edits kept while another page loads.
  async function pick() {
    rows = [];
    edit(
      active ? offer.label : 'Choose a ' + noun,
      (active
        ? '<p>Tick what you’re working on. Unticking an active item puts it on hold.</p>'
        : '<p>Planning leaves active status and priority unchanged.</p>') +
        '<div data-list></div><button type="button" data-more hidden>Show more</button>',
      active
        ? () =>
            rows
              .map((row, i) =>
                reviewFields(row, editor.querySelectorAll('fieldset')[i], view.overview.stages)
              )
              .filter(Boolean)
        : null
    );
    const more = find('[data-more]');
    const list = find('[data-list]');
    let cursor = '';
    async function page() {
      const query = new URLSearchParams({ page_size: '50' });
      if (cursor) query.set('cursor', cursor);
      const result = await call('/projects?' + query);
      if (result.revision !== view.library.revision) throw new Error(changed);
      for (const row of result.rows || []) {
        rows.push(row);
        if (active) list.insertAdjacentHTML('beforeend', fieldsHTML(row, view.overview.stages));
        else {
          const button = doc.createElement('button');
          button.type = 'button';
          button.textContent = row.name;
          button.addEventListener('click', () => void load(() => session(row.id)));
          list.append(button);
        }
      }
      cursor = result.next_cursor;
      more.hidden = !cursor;
    }
    more.onclick = () => void load(page);
    await page();
  }

  async function session(id) {
    const path = idPath(id);
    const detail = await call(path);
    const row = detail.row;
    if (detail.revision !== view.library.revision || row.id !== id) throw new Error(changed);
    const suggested = id === offer.project?.id;
    const reason = suggested ? why(offer) : 'You chose this ' + noun + '.';
    const info = `<h3>${text(row.name)} <small>${text(songFactsLabel(row.facts, view.words))}</small></h3>
  <p>${text(reason)}</p>`;
    const field = name => find('[name="' + name + '"]');
    if (recap) {
      const note = offer.session;
      edit(
        offer.title,
        info +
          `<label>Recap<textarea name="recap" maxlength="2000" required rows="3"></textarea></label>
   <label>Next step<input name="next" maxlength="240"></label>
   <label><input type="checkbox" name="update">Also update this ${text(noun)}’s next action</label>
   <p>Current next action · ${show(row.next_action)}</p>`,
        () => {
          const next = clean(field('next').value),
            update = field('update').checked;
          const recapText = clean(field('recap').value);
          if (!recapText || (update && !next))
            throw new Error('Write a recap and include a next step if updating the next action.');
          return [
            {
              path: path + '/sessions/' + encodeURIComponent(note.id) + '/recaps',
              body: {
                if_session_revision: note.revision,
                if_fields_revision: row.fields_revision,
                recap: {
                  recap: recapText,
                  next_action: next,
                  update_project_next_action: update,
                  share_linked_project: false
                }
              },
              html:
                info +
                `<p>${text(recapText)}</p><p>Next step · ${show(next)}</p><p>${text(view.words?.noun || 'Project')} next action · ${update ? show(row.next_action) + ' → ' + show(next) : 'unchanged'}</p>`
            }
          ];
        }
      );
      return;
    }
    const goal = (suggested && offer.session?.next_action) || row.next_action || view.default_goal;
    const steps = () => timedSteps(Number(field('minutes').value), view.steps);
    edit(
      'Plan a session',
      info +
        `<label>Session goal<input name="goal" maxlength="500" required value="${text(goal)}"></label>
  <label>Minutes<input name="minutes" type="number" min="1" max="480" value="30" required></label>
  <div data-steps aria-live="polite"></div>
  <button type="button" data-switch>Another ${text(noun)}</button>`,
      () => {
        const plan = steps(),
          time = Number(field('minutes').value),
          chosen = clean(field('goal').value);
        if (!plan.length || !chosen)
          throw new Error('Give this session a goal and a duration from 1 to 480 minutes.');
        const outcome = plan.map(s => s.minutes + ' min · ' + s.line).join(' / ');
        return [
          {
            path: path + '/sessions/goals',
            body: {
              if_entry_revision: detail.entry_revision,
              goal: { goal: chosen, desired_outcome: outcome, time_minutes: time }
            },
            html:
              info +
              `<p>Session goal · ${text(chosen)}</p>${stepList(plan)}<p>Active status, stage, priority and next action stay as they are.</p>`
          }
        ];
      }
    );
    field('minutes').oninput = () => {
      find('[data-steps]').innerHTML = stepList(steps());
    };
    field('minutes').oninput();
    find('[data-switch]').onclick = () => void load(pick);
  }

  async function save() {
    saving = true;
    submit.disabled = true;
    back.disabled = true;
    close.disabled = true;
    let saved = 0;
    try {
      if (!(await check())) throw new Error(changed);
      for (const change of pending) {
        const preview = await call(change.path + '/review', change.body);
        if (!preview.token) throw new Error(changed);
        await call(change.path + '/commit', {
          ...change.body,
          review_token: preview.token,
          confirm: true,
          idempotency_key: crypto.randomUUID()
        });
        saved++;
      }
      message = active ? 'Changes saved.' : recap ? 'Recap saved.' : 'Session plan saved.';
      dialog.close();
    } catch (error) {
      // A prior record might have committed, or a response might have been lost.
      // Refresh the actual state before offering any further write.
      message = 'Check the current records before trying again.';
      submit.hidden = true;
      back.hidden = true;
      fail(new Error(saved + ' of ' + pending.length + ' saves confirmed. ' + error.message));
    } finally {
      saving = false;
      close.disabled = false;
    }
  }
  find('form').onsubmit = e => {
    e.preventDefault();
    if (saving || loading || submit.disabled || !draft) return;
    if (pending) {
      void save();
      return;
    }
    try {
      const changes = draft();
      if (!changes.length) throw new Error('Choose a change to review.');
      pending = changes;
      confirm.innerHTML = changes.map(change => change.html).join('');
      editor.hidden = true;
      confirm.hidden = false;
      alert.textContent = '';
      back.textContent = 'Back';
      submit.textContent = active ? 'Save changes' : recap ? 'Save recap' : 'Save session plan';
      heading(
        active
          ? 'Review changes'
          : recap
            ? 'Review recap'
            : 'A ' + changes[0].body.goal.time_minutes + '-minute session'
      );
    } catch (error) {
      fail(error);
    }
  };
  heading('Reading Base records…');
  void load(() => (active || !offer.project ? pick() : session(offer.project.id)));
}

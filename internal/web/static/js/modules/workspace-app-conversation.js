import { isOrdinaryWorkspace } from './ordinary-workspace.js';

// Only design intent belongs here. Entry actions, attached material, explicit
// work and ordinary questions keep their original recipient and permissions.
export function designIntent(text) {
  const goal = String(text || '').trim();
  if (
    !goal ||
    goal.startsWith('/') ||
    /^(?:please )?(?:save|write|make|create|add|open|update) (?:me )?(?:an? |the )?(?:note|ticket|task|file|folder)\b/i.test(
      goal
    )
  )
    return '';
  if (
    /^(?:please )?(?:add|remove|change|show|put|calculate|sort|include|hide)\b/i.test(goal) &&
    /\b(?:dashboard|form|field|calculation|chart|days remaining|days early|(?:unfinished|unreviewed|pending|need review|statements|cards) first|sample issuers)\b/i.test(
      goal
    )
  )
    return 'change';
  if (
    /^(?:please |i (?:want|need) to |(?:can|could) you |help me )?(?:track|catalog|log|manage|organize) (?:my |our )?\S+/i.test(
      goal
    ) &&
    /\b(?:with|including|by|due|dates?|loans?|borrowed|amounts?|prices?|deadlines?|every|inventory|expenses?)\b/i.test(
      goal
    )
  )
    return 'build';
  if (
    /\b(?:credit cards?|card statements?|monthly statements?)\b/i.test(goal) &&
    /\b(?:review|track|manage|organize)\b/i.test(goal) &&
    !/^(what|how|when|why|who|which)\b/i.test(goal)
  )
    return 'build';
  if (/^(?:build|create|make|design|set up)\b.*\b(?:tracker|tracking app|dashboard)\b/i.test(goal))
    return 'build';
  return '';
}

const questions = {
  direction: [
    'Do you only borrow, or do you lend things out too?',
    'I only borrow',
    'Both, I also lend'
  ],
  source: [
    'How would you like to review statements? There are no live bank connections.',
    'Manual only',
    'Show sample issuers'
  ],
  layout: ['How do you want to see your records?', 'Simple list', 'Dashboard']
};

function node(tag, text) {
  const n = document.createElement(tag);
  n.textContent = text;
  return n;
}
function action(title, run, primary = false) {
  const b = node('button', title);
  b.type = 'button';
  b.className = primary ? 'modern-btn modern-btn-primary' : 'modern-btn modern-btn-secondary';
  b.addEventListener('click', run);
  return b;
}
async function request(workspace, fields) {
  const r = await fetch('/api/workspace-app', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace, ...fields })
  });
  if (!r.ok) {
    const msg = await r.text();
    throw new Error(
      msg.length < 240 && !msg.includes('<')
        ? msg.trim()
        : 'Reopen the workspace to check this request.'
    );
  }
  return r.json();
}
const carryKey = id => `ori:workspace-design:${id}`;
export async function carryDesign(id, receipt, goal) {
  const { value } = await request(id, {
    action: 'carry',
    goal,
    id: receipt.id,
    review: receipt.digest
  });
  sessionStorage.setItem(carryKey(id), value);
}

function append(goal, who) {
  window.PersonalAssistantTranscript?.send?.();
  if (goal) window.OriAskRouting.appendMessage('user', goal);
  const card = node('section', '');
  card.className = 'workspace-design';
  card.setAttribute('aria-label', 'Workspace design');
  card.setAttribute('aria-live', 'polite');
  card.append(node('small', `${who} · Workspace design`));
  window.OriAskRouting.appendContextEvent(card);
  return card;
}
function home(goal, who) {
  const card = append(goal, who);
  card.append(
    node(
      'p',
      'Let’s give this a workspace. Choose a name first, then we’ll review the design together. You’ll review creating a manager before anything changes.'
    )
  );
  card.append(
    action(
      'Review new workspace',
      () => {
        const dialog = document.getElementById('nameWorkspaceModal');
        if (!dialog || !window.bootstrap?.Modal) {
          card.append(node('p', 'Open Home to create a workspace. Nothing was created.'));
          return;
        }
        window.PersonalAssistantPanel.close({ restoreFocus: false });
        window.bootstrap.Modal.getOrCreateInstance(dialog).show();
        dialog.dispatchEvent(new CustomEvent('workspace-design-request', { detail: goal }));
      },
      true
    ),
    action('Cancel', () => card.remove())
  );
}

let active;
export function routeDesignTurn(text, context, entry, who) {
  const ws = window.workspaceCommand?.page?.workspace;
  const intent = designIntent(text);
  if (!context.workspace_slug && who.personal && location.pathname === '/' && intent === 'build') {
    home(text, who.name);
    return true;
  }
  if (
    !isOrdinaryWorkspace(ws) ||
    context.workspace_id !== ws.id ||
    (entry && entry.workspaceId !== ws.id)
  )
    return false;
  if (
    active?.card.isConnected &&
    active.id === ws.id &&
    active.who === who.name &&
    active.reply &&
    !/^(?:\/|(?:write|save|create|make|add) (?:a |an )?(?:note|ticket|task)\b)/i.test(text)
  ) {
    if (active.pending) return 'pending';
    if (active.accepts?.(text)) {
      active.reply(text);
      return true;
    }
    active.pause?.();
  }
  if (!intent) return false;
  if (active?.pending && active.card.isConnected) return 'pending';
  beginDesign(ws, text, who.name);
  return true;
}

// The draft and its version live in the Vault. DOM state owns only this visit
// to the conversation; a stale card cannot take over a different recipient.
function beginDesign(ws, goal, who, chosen = '', resume = false) {
  const card = append(goal, who);
  const body = node('div', '');
  const status = node('p', 'Checking the workspace…');
  status.setAttribute('role', 'status');
  const controls = node('div', '');
  controls.className = 'workspace-design-actions';
  card.append(body, status, controls);
  const id = ws.id;
  const visit = { id, who, card };
  if (active?.card.isConnected) active.card.remove();
  active = visit;
  const current = () =>
    active === visit && card.isConnected && window.workspaceCommand?.page?.workspace?.id === id;
  let vault = chosen,
    info,
    draft,
    busy = false;
  const finish = message => {
    visit.reply = null;
    active = null;
    body.replaceChildren();
    controls.replaceChildren();
    status.textContent = message;
  };
  const call = (mode, extra = {}) =>
    request(id, {
      action: 'guide',
      mode,
      vault,
      id: draft?.id,
      draft: draft?.draft,
      revision: draft?.revision,
      ...extra
    });
  async function run(fn) {
    if (!current() || busy) return;
    busy = true;
    visit.pending = true;
    controls.inert = true;
    try {
      await fn();
    } catch (err) {
      if (!current()) return;
      status.textContent = err.message;
      if (!controls.querySelector('[data-check-draft]')) {
        const check = action('Check current draft', () => beginDesign(ws, '', who, vault, true));
        check.dataset.checkDraft = '';
        controls.append(check);
        if (!visit.reply) controls.append(action('Pause', pause));
      }
    } finally {
      busy = false;
      visit.pending = false;
      controls.inert = false;
      if (current()) {
        window.PersonalAssistantTranscript?.changed?.();
        card.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  const pause = () => {
    finish('Paused. Resume from Overview when you’re ready.');
    document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
  };
  visit.pause = pause;
  visit.accepts = text =>
    /^(?:cancel|pause|yes|approve|apply|build it|create it|confirm)$/i.test(text) ||
    (draft?.focus && !/^(?:what|when|who|why|how|show me|mark|save|write|create)\b/i.test(text)) ||
    Boolean(designIntent(text)) ||
    /^(?:add|remove|include|also|make it|change|instead|i would like|i’d like|i'd like|put|use|without|calculate|send records|scan|read barcodes|manual only|just build)\b/i.test(
      text
    );
  const cancel = () =>
    run(async () => {
      await call('cancel');
      if (current()) {
        finish('Draft discarded. Your workspace is unchanged.');
        document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
      }
    });
  function respond(text) {
    if (!current() || busy) return;
    if (/^cancel$/i.test(text)) return cancel();
    if (/^pause$/i.test(text)) return pause();
    if (/^(yes|approve|apply|build it|create it|confirm)$/i.test(text) && draft.proposal) {
      status.textContent = 'Review the preview, then choose Build it to apply this version.';
      return;
    }
    void run(() => turn(draft.focus ? 'answer' : 'revise', text));
  }
  async function turn(mode, text = '', consented = false) {
    const model = info.advisor;
    const guidedAnswer =
      mode === 'answer' &&
      (questions[draft.focus]?.slice(1).includes(text) || text === 'Use defaults');
    const useModel = text && !guidedAnswer && model && (model.local || consented);
    status.textContent = useModel
      ? `Checking one design choice with ${model.label}…`
      : 'Checking your design…';
    const next = await call(mode, { goal: text, destination: useModel ? model.pin : undefined });
    if (!current()) return;
    draft = next;
    sessionStorage.removeItem(carryKey(id));
    visit.reply = respond;
    body.replaceChildren();
    controls.replaceChildren();
    const name = info.vaults.find(v => v.id === vault)?.name;
    body.append(node('h3', ws.name));
    if (draft.decision?.fallback)
      body.append(
        node(
          'p',
          'The model couldn’t make a safe choice. This is a local suggestion; your active version hasn’t changed.'
        )
      );
    else if (draft.decision)
      body.append(node('small', `${model.label} · one design choice · no tools`));
    if (draft.focus) {
      const [question, ...options] = questions[draft.focus];
      body.append(node('p', question));
      for (const label of [...options, 'Use defaults'])
        controls.append(action(label, () => respond(label)));
      status.textContent = 'Choose an answer or tell me below. Use examples, not private records.';
    } else {
      const d = draft.proposal;
      const both = d.fields.some(f => f.name === 'Lent out');
      body.append(
        node(
          'p',
          `I’ll put ${both ? 'Borrowed and Lent lists' : d.collection} on Overview, with ${d.dashboard ? 'a searchable dashboard' : 'a list'} and an entry form.`
        )
      );
      if (draft.changes?.length)
        body.append(
          node(
            'p',
            `Changes: ${draft.changes.join(' · ')}. Other fields and views stay as they are.`
          )
        );
      const preview = node('details', '');
      preview.open = true;
      preview.append(node('summary', 'Preview · fictional example'));
      for (const f of d.fields) {
        const name = f.name === 'Lent out' ? 'Direction' : f.name;
        const value =
          f.name === 'Lent out'
            ? 'Borrowed'
            : f.kind === 'check'
              ? 'No'
              : draft.sample[f.name] || 'Not set';
        preview.append(node('div', `${name} · ${value}`));
      }
      if (both) {
        const sample = node('p', 'Borrowed · fictional example');
        preview.append(
          sample,
          action('Try Lent', () => {
            sample.textContent = 'Lent · fictional example';
          }),
          action('Try Borrowed', () => {
            sample.textContent = 'Borrowed · fictional example';
          })
        );
      }
      if (d.requires?.frequency)
        preview.append(
          node(
            'p',
            `Suggested frequency: ${d.requires.frequency}. Choose a time and grant access separately.`
          )
        );
      if (d.form) preview.append(node('p', `Form · Mark ${d.form.toLowerCase()}`));
      if (d.pending_first) preview.append(node('p', 'Unfinished entries first.'));
      if (d.program)
        preview.append(
          node(
            'p',
            `The list can’t calculate lead time. New calculation: ${d.program.inputs.join(', ')} → ${draft.example} on May 25, 2030. Isolated tests passed. No network or file access. Starts off.`
          )
        );
      if (d.statements)
        preview.append(
          node(
            'p',
            d.manual_only
              ? 'Manual entry only.'
              : 'Manual entry plus optional fictional issuers. Review each import. No bank access or payments.'
          )
        );
      body.append(
        preview,
        node(
          'p',
          `Reuse encrypted storage in ${name}. ${draft.changing ? 'Keep records; automation and replay reset to off.' : 'Reminders are available but off.'} No purchases or new access.`
        )
      );
      if (d.program)
        controls.append(action('Omit calculation', () => respond('Remove calculation')));
      if (d.dashboard) controls.append(action('Use a list instead', () => respond('List only')));
      status.textContent = 'Nothing applied. Tell me what to change below or approve this version.';
      controls.append(
        action('Build it', () => run(apply), true),
        action('Make changes', () => document.getElementById('personalAssistantInput')?.focus())
      );
    }
    controls.append(action('Pause', pause), action('Cancel design', cancel));
  }
  async function apply() {
    status.textContent = 'Applying this version…';
    let result;
    try {
      result = await request(id, {
        action: 'activate',
        vault,
        id: draft.id,
        draft: draft.draft,
        revision: draft.revision,
        proposal: draft.proposal,
        review: draft.review
      });
    } catch (err) {
      result = await call('status');
      if (!result.applied) throw err;
    }
    if (!current() || !result.applied) return;
    finish('Saved. Checking the workspace view…');
    const timeout = setTimeout(() => {
      if (status.textContent === 'Saved. Checking the workspace view…')
        status.textContent =
          'Saved, but the view was not verified. Check Vault access and reopen Overview.';
    }, 12000);
    document.dispatchEvent(
      new CustomEvent('ori:workspace-design-applied', {
        detail: { id, vault, design: draft.id, status, timeout }
      })
    );
  }
  async function start() {
    info = await request(id, { action: 'start' });
    if (!current()) return;
    if (!vault && info.vaults.length === 1) vault = info.vaults[0].id;
    if (!vault) {
      status.textContent =
        'Choose where to keep the encrypted draft and records for this workspace.';
      controls.replaceChildren(
        ...info.vaults.map(v =>
          action(v.name, () => {
            vault = v.id;
            void run(start);
          })
        )
      );
      const link = node('a', 'Create or unlock a Vault');
      link.href = '/vault';
      link.target = '_blank';
      link.rel = 'noopener';
      controls.append(
        link,
        action('Refresh Vaults', () => run(start)),
        action('Cancel', () => finish('Nothing applied.'))
      );
      return;
    }
    draft = await call('status');
    if (!current()) return;
    if (draft.id) {
      if (resume) return turn('resume');
      status.textContent =
        'There’s a draft here already. Resume it or start over with this request.';
      controls.append(
        action('Resume draft', () => run(() => turn('resume'))),
        action('Replace draft', () =>
          run(async () => {
            draft = await call('cancel');
            await turn('begin', goal);
          })
        ),
        action('Pause', pause)
      );
    } else if (goal && info.advisor && !info.advisor.local) {
      body.replaceChildren(
        node(
          'p',
          `Optional: ask ${info.advisor.label} to choose a design question. This sends only “${goal}” and the available choices. Cost unknown; provider fees may apply. No history, tools or records.`
        )
      );
      status.textContent = 'You can finish the design locally.';
      controls.replaceChildren(
        action('Keep local', () => run(() => turn('begin', goal)), true),
        action('Send this sentence', () => run(() => turn('begin', goal, true))),
        action('Cancel', () => finish('Nothing sent.'))
      );
    } else if (goal) await turn('begin', goal);
    else finish('No pending draft. Tell me what you’d like to track.');
  }
  void run(start);
}

// Render the ordinary chrome around a stable host. Moving or reparenting a
// loaded iframe reloads it, discarding an in-progress form during roster polls.
export function renderWithDesign(container, ws, header, body, enabled) {
  const live = container.querySelector?.(':scope > .workspace-design-slot');
  if (enabled && live?.dataset?.workspace === ws.id) {
    for (const child of [...container.childNodes]) if (child !== live) child.remove();
    live.insertAdjacentHTML('beforebegin', header);
    live.insertAdjacentHTML('afterend', body);
    return;
  }
  live?.dispose?.();
  container.innerHTML =
    header + (enabled ? '<div class="workspace-design-slot"></div>' : '') + body;
  if (!enabled) return;
  const host = container.querySelector?.(':scope > .workspace-design-slot');
  if (!host?.replaceChildren) return;
  host.dataset.workspace = ws.id;
  const abort = new AbortController();
  const refresh = event => {
    if (event?.detail?.id && event.detail.id !== ws.id) return;
    if (!host.isConnected) {
      host.dispose();
      return;
    }
    const version = ++host.visit;
    void offerWorkspaceDesign(host, ws, version, event?.detail).catch(() => {
      if (host.visit !== version) return;
      host.replaceChildren(
        node('p', 'Design unavailable. Recheck your manager and Vault access.'),
        action('Retry', () => refresh())
      );
    });
  };
  host.visit = 0;
  host.dispose = () => {
    abort.abort();
    host.stop?.();
  };
  for (const event of ['ori:workspace-design-applied', 'ori:workspace-design-changed'])
    document.addEventListener(event, refresh, { signal: abort.signal });
  refresh();
}

function mountSurface(host, ws, choice, receipt) {
  const frame = node('iframe', '');
  frame.title = 'Workspace records';
  frame.referrerPolicy = 'no-referrer';
  frame.className = 'workspace-records';
  frame.src = `/workspace-surface/${encodeURIComponent(ws.id)}/${choice.view}#${encodeURIComponent(ws.id + ':' + choice.id)}`;
  const msg = node('p', 'Opening encrypted records…');
  msg.setAttribute('role', 'status');
  const fallback = node('a', 'Review access or recover records');
  fallback.href = '/workspace-app#' + encodeURIComponent(ws.id);
  fallback.hidden = true;
  const unavailable = () => {
    msg.hidden = false;
    msg.textContent = 'Records are closed. Check your Vault and reopen the view.';
    fallback.hidden = false;
    if (receipt?.status)
      receipt.status.textContent = 'Saved, but the view was not verified. Reopen Overview.';
  };
  const timer = setTimeout(unavailable, 10000);
  function receive(e) {
    if (
      !host.isConnected ||
      !frame.isConnected ||
      e.source !== frame.contentWindow ||
      e.origin !== 'null' ||
      e.data?.type !== 'ori:workspace-view'
    )
      return;
    if (Number.isFinite(e.data.height))
      frame.style.height = `${Math.max(150, Math.min(1300, e.data.height + 8))}px`;
    if (e.data.event === 'resize') return;
    clearTimeout(timer);
    if (e.data.event === 'closed') {
      frame.remove();
      unavailable();
      host.append(
        action('Reopen records', () =>
          document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'))
        )
      );
      return;
    }
    if (e.data.event === 'blueprint' && !receipt) {
      msg.hidden = true;
      return;
    }
    if (e.data.event !== 'active') return;
    if (receipt && e.data.design !== receipt.design) {
      unavailable();
      return;
    }
    msg.hidden = true;
    fallback.hidden = true;
    if (receipt) {
      clearTimeout(receipt.timeout);
      receipt.status.textContent = 'Your design is active on Overview.';
      if (receipt.status.isConnected) window.PersonalAssistantPanel?.close({ restoreFocus: false });
      frame.scrollIntoView({ block: 'nearest' });
      frame.focus();
      receipt = null;
    }
  }
  host.stop = () => {
    clearTimeout(timer);
    window.removeEventListener('message', receive);
  };
  window.addEventListener('message', receive);
  host.append(msg, frame, fallback);
}
async function offerWorkspaceDesign(host, ws, version, receipt) {
  const current = () => host.isConnected && host.visit === version;
  const carry = sessionStorage.getItem(carryKey(ws.id));
  const details = await request(ws.id, { action: 'start' });
  const goal = carry
    ? (
        await request(ws.id, { action: 'recover', carry }).catch(() => {
          sessionStorage.removeItem(carryKey(ws.id));
          return { value: '' };
        })
      ).value
    : details.goal;
  if (!current()) return;
  host.stop?.();
  host.replaceChildren();
  function open(vault, resume) {
    const panel = window.PersonalAssistantPanel;
    if (!panel?.openWorkspaceConversation(host, ws.id)) return;
    beginDesign(ws, resume ? '' : goal, panel.recipientName(), vault, resume);
  }
  const selected =
    receipt?.vault || host.selected || (details.vaults.length === 1 ? details.vaults[0].id : '');
  const choice = details.vaults.find(v => v.id === selected);
  if (choice) {
    host.selected = choice.id;
    const status = await request(ws.id, { action: 'guide', mode: 'status', vault: selected }).catch(
      () => null
    );
    if (!current()) return;
    if (!status) {
      const unlock = node('a', 'Unlock your Vault');
      unlock.href = '/vault';
      unlock.target = '_blank';
      unlock.rel = 'noopener';
      host.append(
        unlock,
        action('Check access', () =>
          document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'))
        )
      );
    } else {
      if (status.id) host.append(action('Resume workspace design', () => open(selected, true)));
      if (status.changing) mountSurface(host, ws, choice, receipt);
      if (!status.id && !status.changing) {
        if (carry || designIntent(goal) === 'build')
          host.append(
            action('Continue designing this workspace', () => open(selected, false), true)
          );
        else
          host.append(
            action('Use a private blueprint', () => {
              host.replaceChildren();
              mountSurface(host, ws, choice);
            })
          );
      }
    }
  } else if (carry || designIntent(goal) === 'build')
    host.append(action('Continue designing this workspace', () => open('', false), true));
  if (details.vaults.length > 1) {
    const chooser = node('details', '');
    chooser.append(node('summary', 'Choose a Vault for this workspace'));
    for (const v of details.vaults)
      chooser.append(
        action(v.name, () => {
          host.selected = v.id;
          document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
        })
      );
    host.append(chooser);
  }
}

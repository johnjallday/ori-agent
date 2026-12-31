import { isOrdinaryWorkspace } from './ordinary-workspace.js';
import { windowDescription } from './workspace-app-window.js';
import { designStarters } from './workspace-app-starters.js';
import { createPreview, sectionNames, visibleSections } from './workspace-app-preview.js';

// Only design intent belongs here. Entry actions, attached material, explicit
// work and ordinary questions keep their original recipient and permissions.
function ordinaryTurn(goal) {
  return (
    !goal ||
    goal.startsWith('/') ||
    /^(?:what|when|where|why|how|which|who|is|are|do|does|should|would it|tell me|explain|show me|find|look up|remind|schedule|mark|save|write|summarize|brainstorm|let['’]s discuss|unrelated|different question)\b/i.test(
      goal
    ) ||
    /^(?:make|create|add|open|update) (?:me )?(?:an? |the )?(?:note|ticket|task|file|folder|entry|record)\b/i.test(
      goal
    ) ||
    /\b(?:as a note|once|just this time)\b/i.test(goal)
  );
}

function requestBody(text) {
  return String(text || '')
    .trim()
    .replace(
      /^(?:please |(?:can|could|would) you (?:please )?(?:help me )?|help me |i(?: want| need|['’]d like|['’]d love) (?:to |a (?:place|way|system|workspace) to ))/i,
      ''
    );
}

export function designIntent(text) {
  const goal = requestBody(text);
  if (ordinaryTurn(goal) || /^show (?:my |our )?(?:spending|transactions?|records?)\b/i.test(goal))
    return '';
  if (
    /^(?:track|manage|organize|review|log)\s+(?:(?:a|an|the|my)\s+)?\S+[?.!]?$/i.test(goal) &&
    !/s[?.!]?$/i.test(goal)
  )
    return '';
  if (
    /^(?:create|build) (?:an? )?(?:linked |related |(?:\d+[ -]day )?upcoming[ -])/i.test(goal) ||
    (/^(?:please )?(?:add|remove|change|show|put|calculate|sort|include|hide)\b/i.test(goal) &&
      /\b(?:linked|related|categorization|spending by category|component|upcoming[ -](?:payments?|dates?|deadlines?)|dashboard|form|field|calculation|charts?|days remaining|days early|(?:unfinished|unreviewed|pending|need review|statements|cards) first|sample issuers)\b/i.test(
        goal
      ))
  )
    return 'change';
  // Recognize requests for an ongoing system independent of the subject.
  if (
    /^(?:build|create|make|design|set up)\b.*\b(?:tracker|tracking app|dashboard|logbook|journal|workspace to (?:track|review|manage|organize|record|log))\b/i.test(
      goal
    )
  )
    return 'build';
  if (/^(?:keep (?:track of|tabs on|a (?:record|log|journal) of)|stay on top of)\s+\S/i.test(goal))
    return 'build';
  if (
    /^(?:track|catalog|manage|organize|log|review)\s+\S/i.test(goal) &&
    !/\b(?:this|these|those|now|today|tomorrow|yesterday)\b/i.test(goal) &&
    (/\b(?:with|including|every|each|daily|weekly|monthly)\b/i.test(goal) ||
      /^(?:track|catalog|manage|organize)\s+(?:(?:my|our)\b|.*\w+s\b)/i.test(goal))
  )
    return 'build';
  return '';
}

// Keep just a short subject for a follow-up like “Review them every month”.
// Never replay a previous chat turn into a draft or provider request.
const cadence =
  /\b(?:(?:each|every) (?:day|week|month|year)|daily|weekly|monthly|annually|regularly|recurring)\b/i;
const reference = /\b(?:them|these|those|it|this)\b/i;
const activity =
  /\b(?:review|track|organize|manage|monitor|log|record|check|compare|keep track of)\b/i;
const oneOff = /\b(?:today|now|tomorrow|yesterday|just this|this time|once|one.off)\b/i;

export function designOpportunity(text, recent = '') {
  const goal = requestBody(text);
  if (ordinaryTurn(goal)) return {};
  const intent = designIntent(text);
  if (intent === 'change' || (intent && /^(?:build|create|make|design|set up)\b/i.test(goal)))
    return { intent, goal: text };
  if (
    oneOff.test(goal) ||
    /[.!] +(?:what|when|how|why|should|can i|save|write|create a (?:note|ticket))\b/i.test(goal)
  )
    return {};
  const subject = goal.match(
    /^(?:i have|i own|i use|we have) ((?:[a-z-]+ |\d{1,2} ){0,4}[a-z-]+s)[.!]?$/i
  )?.[1];
  if (subject) return { subject };
  const ongoing = cadence.test(goal) && activity.test(goal);
  const broad = /^(?:manage|organize|stay on top of)\b/i.test(goal) && intent;
  if (ongoing || broad) {
    if (reference.test(goal) && !recent && !/\b(?:i have|i own|we have)\b/i.test(goal)) return {};
    return {
      intent: 'offer',
      goal: recent && reference.test(goal) ? `I have ${recent}. ${text}` : text
    };
  }
  return { intent, goal: text };
}

function goalKey(goal) {
  return requestBody(goal)
    .toLowerCase()
    .replace(/(?:each|every) month/g, 'monthly')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
}

function layoutReply(goal) {
  const text = goal.replace(/[.!?]$/, '');
  return (
    /^(?:undo|redo)(?: that| last change)?$/i.test(text) ||
    /^move (?:the )?(?:this(?: section)?|it|summary|dashboard|entry form|(?:card )?list) (?:above|before|below|after) (?:the )?(?:summary|dashboard|entry form|(?:[\p{L} -]+ )?list)$/iu.test(
      text
    ) ||
    /^(?:hide|show|restore) (?:the )?(?:this|it|summary|dashboard|entry form|all fields|totals|search)(?: section)?$/i.test(
      text
    ) ||
    /^(?:make (?:this|it) (?:compact|detailed)|compact this list|put (?:the ones i haven['’]t (?:reviewed|returned)|unfinished(?: ones)?|unreviewed) first)$/i.test(
      text
    )
  );
}

// A pending question is not permission to capture the owner's next turn.
export function designReply(text, asking) {
  const goal = requestBody(text);
  if (!asking && layoutReply(goal)) return true;
  if (asking && /^(?:what i (?:want|need)|how i |where i )/i.test(goal)) return true;
  if (
    ordinaryTurn(goal) ||
    oneOff.test(goal) ||
    /^(?:review|log|track) (?:this|these|those)\b/i.test(goal)
  )
    return false;
  const intent = designIntent(text);
  if (
    !/^(?:build|create|make|design|set up)\b/i.test(goal) &&
    !/\?$/.test(goal) &&
    /\b(?:credit cards?|statements?|(?:checking|savings|bank) accounts?|bank (?:connection|connectivity|sync)|connect (?:my |a )?bank|spending (?:chart|by category)|monthly|each month|every month)\b/i.test(
      goal
    )
  )
    return true;
  if (intent) return intent === 'change';
  if (
    /\?$/.test(goal) ||
    /^(?:can|could|would|please|give|read|search|open|check|compare|list all|send an?|switch|start over)\b/i.test(
      goal
    )
  )
    return false;
  return (
    asking ||
    /^(?:cancel|pause|yes|approve|apply|build it|create it|confirm|add|remove|include|also|make it|change|instead|actually|put|use|without|calculate|send records|scan|read barcodes|manual only|just build)\b/i.test(
      goal
    )
  );
}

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
function scopeLabels(items = []) {
  return items.map(({ name, count }) => (count ? `${count} × ${name}` : name)).join(' · ');
}

function stillWanted(needs, save, review, openRecords) {
  const list = node('section', '');
  list.className = 'discovery-needs';
  list.append(
    node('h4', 'Still wanted'),
    node('small', 'Private · no tickets, connections or schedules')
  );
  for (const { id, title, labels, status, gap, offer, records } of needs) {
    const item = node('article', '');
    const label = node('select', '');
    label.setAttribute('aria-label', `Edit ${title}`);
    for (const text of labels) label.append(node('option', text));
    label.value = title;
    const update = status => save({ id, title: label.value, status });
    label.addEventListener('change', () => update(status));
    const actions = node('div', '');
    actions.className = 'workspace-design-actions';
    if (offer) actions.append(action(offer, () => review(offer), true));
    if (records) actions.append(action('Go to private records', openRecords, true));
    actions.append(
      status === 'Open'
        ? action('Defer', () => update('Later'))
        : action('Revisit', () => update('Open'))
    );
    if (status !== 'Resolved') actions.append(action('Resolve', () => update('Resolved')));
    actions.append(action('Forget', () => update('Forget')));
    item.append(node('strong', `${status} · ${title}`), node('p', gap), label, actions);
    list.append(item);
  }
  return list;
}

function showBrief(draft, amend) {
  const { topic, scope, priorities } = draft.brief;
  const summary = node('section', '');
  summary.className = 'discovery-brief';
  summary.setAttribute('aria-label', 'Your brief');
  const choices = [
    topic,
    scopeLabels(scope),
    priorities?.join(' · '),
    draft.brief.timing === 'conflict' ? 'Timing undecided' : draft.brief.timing
  ].filter(Boolean);
  if (!choices.length) return summary;
  summary.append(node('small', 'Your brief · private'), node('div', choices.join(' · ')));
  if (draft.scope_options && draft.focus !== 'scope') {
    const editor = node('div', '');
    const change = action('Edit choices', () => {
      if (editor.hasChildNodes()) {
        editor.replaceChildren();
        change.textContent = 'Edit choices';
      } else {
        editor.append(choiceCards({ ...draft, options: draft.scope_options }, amend));
        change.textContent = 'Close editor';
        editor.querySelector('input')?.focus();
      }
      change.setAttribute('aria-expanded', String(editor.hasChildNodes()));
    });
    change.setAttribute('aria-expanded', 'false');
    summary.append(change, editor);
  }
  return summary;
}

function choiceCards(draft, submit) {
  const group = node('fieldset', '');
  group.className = 'discovery-choices';
  const summary = node('output', '');
  const next = action('Continue', () => submit(selected()), true);
  const selections = draft.options.map(({ name, countable }) => {
    const row = node('div', '');
    const label = node('label', '');
    const check = node('input', '');
    check.type = 'checkbox';
    const previous = draft.brief?.scope?.find(item => item.name === name);
    check.checked = Boolean(previous);
    check.addEventListener('change', refresh);
    label.append(check, name);
    row.append(label);
    let count;
    if (countable) {
      count = node('input', '');
      count.type = 'number';
      count.min = '1';
      count.max = '99';
      count.inputMode = 'numeric';
      count.placeholder = 'Count';
      count.setAttribute('aria-label', `${name} count (optional)`);
      count.value = previous?.count || '';
      count.addEventListener('input', refresh);
      row.append(count);
    }
    group.append(row);
    return { name, check, count };
  });
  function selected() {
    return selections
      .filter(item => item.check.checked)
      .map(({ name, count }) => ({ name, count: Number(count?.value || 0) }));
  }
  function refresh() {
    for (const { check, count } of selections) if (count) count.hidden = !check.checked;
    const items = selected();
    const invalid = selections.some(
      ({ check, count }) => check.checked && count && !count.validity.valid
    );
    next.disabled = invalid || !items.length;
    summary.textContent = invalid
      ? 'Enter a whole count from 1 to 99 or leave it blank.'
      : scopeLabels(items) ||
        (draft.options.some(o => o.countable)
          ? 'Select any that fit. Counts are optional.'
          : 'Select any that fit.');
  }
  refresh();
  group.append(summary, next);
  return group;
}

function comparison(draft, name) {
  const d = draft.proposal;
  const names = sectionNames(d);
  const describe = (sections, layout) => {
    const order = sections.map(id => names[id]).join(' → ');
    return `${order}.${layout.compact ? ' Compact rows.' : ''}${layout.pending_first ? ' Unfinished entries first.' : ''}`;
  };
  const review = node('section', '');
  review.className = 'design-comparison';
  review.tabIndex = -1;
  review.setAttribute('aria-label', 'Layout comparison');
  const current = draft.current;
  const proposed = visibleSections(d);
  review.append(
    node('small', `Active · v${draft.revision}`),
    node('p', current ? describe(current.sections, current) : 'No records view yet.'),
    node('small', `Proposed · draft ${draft.draft}`),
    node('p', describe(proposed, d)),
    node(
      'p',
      current
        ? `Changes: ${draft.changes?.join(' · ') || 'None'}.`
        : `Add: ${proposed.map(id => names[id]).join(', ')}.`
    ),
    node(
      'p',
      `Encrypted in ${name}. ${current ? 'Keep records and corrections. Reminders, calculations and source replay reset to off.' : 'No example entries saved. Reminders and automation stay off.'} No purchases, new access or restored permissions.`
    )
  );
  if (current)
    review.append(
      node(
        'p',
        `Applies to ${[d.collection, ...(d.related || []).map(c => c.name)].join(', ')} in this Vault only. Pending source previews are discarded. No import, sharing or source starts.`
      )
    );
  if (d.analysis)
    review.append(
      node(
        'p',
        d.statements
          ? 'Group categorized manual entries and linked posted charges by statement month. Manual entries are not issuer evidence. No balances or payments used.'
          : 'Group and total recorded values in each collection. Missing amounts stay outside totals.'
      )
    );
  for (const col of d.related || [])
    review.append(
      node(
        'p',
        `${col.name} · ${col.fields.map(f => f.name).join(', ')}. Choose one ${d.collection} record by ID. No automatic matches.`
      )
    );
  if (d.transactions)
    review.append(
      node(
        'p',
        'Enter manual spending or link existing posted charges by account and statement. Categories stay in this Vault. No new import.'
      )
    );
  if (d.component)
    review.append(
      node('p', `The standard summary has no date window. ${windowDescription(d.component)}`)
    );
  return review;
}

async function request(workspace, fields, signal) {
  const r = await fetch('/api/workspace-app', {
    method: 'POST',
    signal,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace, ...fields })
  });
  if (!r.ok) {
    const msg = await r.text();
    const error = new Error(
      msg.length < 240 && !msg.includes('<')
        ? msg.trim()
        : 'Reopen the workspace to check this request.'
    );
    error.status = r.status;
    throw error;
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

// This is a disclosure boundary, not the query parser. Never try to infer
// the schema or fetch record labels into the assistant to classify a turn.
export function operationRoute(text, hasRecords, designing = false) {
  const goal = requestBody(text);
  if (!goal) return '';
  // Intercept sensitive questions even while designing or when the Vault is
  // locked. Never let a failed private route turn into a model request.
  if (
    /\b(?:simplefin|(?:teach|update|refresh|read|open|show)\b.*\bbrowser|browser (?:source|procedure|read)|(?:update|refresh) (?:all )?(?:my |the )?(?:accounts|cards)|last refreshed|accounts need attention)\b/i.test(
      goal
    )
  )
    return 'private';
  if (
    /\b(?:unusual|unfamiliar merchants?|duplicate charges?|fees?|interest charges?|spending preferences?|remembered preferences?|recurring expenses?|price increases?|inactive projects?|long loans?|(?:cancel|stop)\b.*\bsubscription)\b/i.test(
      goal
    ) ||
    /^(?:what|why|how|show|list|which|any|did|have|are|is|was|tell me|my)\b.*\b(?:interest|preferences?|subscriptions?|spending|charges?|merchants?|recurring|findings?)\b/i.test(
      goal
    )
  )
    return 'private';
  if (
    /[$€£]\s*\d|\b\d+\.\d{2}\b|\b(?:paid|pay|(?:record|log|schedule|scheduled|make|made|report)\b.*\bpayment|autopay|transfer|dispute|cancel (?:my |the )?(?:subscription|payment|card))\b/i.test(
      goal
    )
  )
    return 'private';
  if (
    /^(?:show|open|view|display|pull up)\b.*\b(?:spending|chart|records?|transactions?|statements?|subscriptions?)\b/i.test(
      goal
    )
  )
    return 'private';
  if (
    (!hasRecords &&
      (designOpportunity(text).intent === 'offer' ||
        (/^review (?:these|those)\b/i.test(goal) && oneOff.test(goal)))) ||
    designIntent(text) ||
    layoutReply(goal) ||
    /^(?:create|make|save|add|write)\b.*\b(?:note|ticket)\b/i.test(goal)
  )
    return '';
  if (
    /\b(?:owe|owed|outstanding|overdue|unreviewed|haven['’]t (?:i )?reviewed|got more expensive|mark .+ (?:returned|reviewed)|change .+ status|filter by|mixing|mastering)\b/i.test(
      goal
    ) ||
    /^(?:just|only|compare|(?:what about |how about |and )?(?:this month|last month|today|yesterday|latest|previous month|\d{4}-\d{2})|that one|show me the details|categorize|correct|filter to|change (?:the |its )?status|mark reviewed)\b/i.test(
      goal
    ) ||
    (hasRecords &&
      /^(?:(?:show|what|when|which).*\bdue\b|(?:actually,? )?make (?:that|it) \d+|cancel change|add (?:a |an )?(?:book|project|record)\b)/i.test(
        goal
      )) ||
    /^(?:what|how much|show|list|which|find|when|review|add|correct|categorize|mark|check)\b.*\b(?:accounts?|cards?|transactions?|charges?|spending|payments?|balances?|subscriptions?|expenses?|statements?|books?|loans?|sessions?|due dates?)\b/i.test(
      goal
    )
  )
    return 'private';
  if (
    designing ||
    !hasRecords ||
    /^(?:how (?:should|can|do) i (?:budget|save money|get started|make a budget)[?.!]?|hello[!.]?|hi[!.]?|thanks[!.]?)$/i.test(
      goal
    )
  )
    return '';
  // Unknown collection names, bare values and ambiguous replies require a
  // local choice. Never let a failed private handoff become a chat retry.
  return 'choose';
}

// This identity stays in the parent. The child receives only a reset, never
// a user or chat identifier. Repeated roster refreshes are not new sessions.
export function recordScope() {
  const recipient = window.PersonalAssistantRecipient;
  const current = recipient?.current?.();
  return JSON.stringify([
    window.workspaceCommand?.page?.workspace?.id,
    current?.kind,
    current?.name,
    current?.workspaceId,
    recipient?.sessionId?.(),
    window.PersonalAssistantConversation?.currentId?.()
  ]);
}

let active, conversation;
if (typeof window !== 'undefined') {
  window.addEventListener?.('ori:vault-locked', event => active?.conceal?.(event.detail));
  window.addEventListener?.('pagehide', () => active?.conceal?.());
}
function recordsHere() {
  const host = globalThis.document?.querySelector?.('.workspace-design-slot');
  const ws = globalThis.window?.workspaceCommand?.page?.workspace;
  return host ? !host.blank : Boolean(ws && isOrdinaryWorkspace(ws));
}
// The check a message gets, for words that reach a model in another way.
export const mayBePrivate = text => Boolean(operationRoute(text, recordsHere()));

export function routeRecordTurn(text, context, entry, choose, unavailable) {
  const host = document.querySelector('.workspace-design-slot');
  const ws = window.workspaceCommand?.page?.workspace;
  const kind = operationRoute(
    text,
    recordsHere(),
    active?.card.isConnected && active.accepts?.(text)
  );
  if (!kind) return false;
  const scope = recordScope();
  const ask = host?.ask;
  const send = () => {
    if (
      scope !== recordScope() ||
      ask !== host?.ask ||
      !host?.isConnected ||
      !ws ||
      host.dataset.workspace !== ws.id ||
      context.workspace_id !== ws.id ||
      (entry && entry.workspaceId !== ws.id) ||
      !host.ask?.(text)
    ) {
      unavailable();
      return;
    }
    active?.pause?.();
    window.PersonalAssistantPanel.close({ restoreFocus: false });
  };
  if (kind === 'choose') choose(send);
  else send();
  return true;
}
export function routeDesignTurn(text, context, entry, who, keepChatting) {
  const ws = window.workspaceCommand?.page?.workspace;
  const atHome = !context.workspace_slug && who.personal && location.pathname === '/';
  if (
    !atHome &&
    (!isOrdinaryWorkspace(ws) ||
      context.workspace_id !== ws.id ||
      (entry && entry.workspaceId !== ws.id))
  )
    return false;
  const scope = JSON.stringify([atHome ? null : ws.id, who.name, who.personal]);
  const session = entry?.sessionId ?? window.PersonalAssistantConversation?.currentId?.();
  // A new thread gets its ID on the first ordinary reply, including a decline.
  if (conversation?.scope !== scope || (conversation.session && conversation.session !== session))
    conversation = { scope };
  const thread = conversation;
  thread.session = session;
  thread.offer?.remove();
  thread.offer = null;
  const { intent, goal, subject } = designOpportunity(text, thread.subject);
  thread.subject = subject;
  if (
    !atHome &&
    active?.card.isConnected &&
    active.id === ws.id &&
    active.who === who.name &&
    active.reply
  ) {
    if (active.pending) return 'pending';
    if (active.accepts?.(text)) {
      active.reply(text);
      return true;
    }
    active.pause?.();
  }
  if (!intent || (atHome && intent === 'change')) return false;
  if (active?.pending && active.card.isConnected) return 'pending';
  const start = () => (atHome ? home(goal, who.name) : beginDesign(ws, goal, who.name));
  if (intent !== 'offer') {
    start();
    return true;
  }
  const key = goalKey(goal);
  if (thread.dismissed === key) return false;
  const card = append('', who.name);
  thread.offer = card;
  const current = () =>
    conversation === thread &&
    card.isConnected &&
    window.PersonalAssistantPanel.recipientName() === who.name &&
    (atHome ? location.pathname === '/' : window.workspaceCommand?.page?.workspace?.id === ws.id);
  card.append(
    node('blockquote', goal),
    node(
      'p',
      'Would a workspace help you keep up with this? Design it privately, or send your message as ordinary chat.'
    ),
    action(
      'Design this workspace',
      () => {
        if (!current()) return;
        card.remove();
        start();
      },
      true
    ),
    action('Keep chatting', async () => {
      if (!current()) return;
      thread.dismissed = key;
      if (await keepChatting()) card.remove();
    })
  );
  window.PersonalAssistantTranscript?.changed?.();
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
  let accessCheck, readingTarget, livePreview, inference;
  let sequence = 0;
  function stale() {
    const apply = controls.querySelector('[data-apply-design]');
    if (!apply || apply.disabled) return;
    apply.disabled = true;
    status.textContent = 'The workspace changed. Refresh the comparison before applying.';
    livePreview?.warn(status.textContent);
    const refresh = action('Refresh comparison', () => beginDesign(ws, '', who, vault, true), true);
    refresh.dataset.checkDraft = '';
    controls.querySelector('[data-check-draft]')?.remove();
    controls.prepend(refresh);
  }
  // A private brief must disappear on lock or revocation even without a send.
  async function verifyAccess() {
    if (!current()) return;
    try {
      const access = await request(id, { action: 'access', vault });
      if (current() && !busy && access.revision !== draft.revision) stale();
    } catch {
      if (current()) finish('Design closed. Check Vault access and resume from Overview.');
      return;
    }
    if (current()) accessCheck = setTimeout(verifyAccess, 4000);
  }
  const finish = message => {
    clearTimeout(accessCheck);
    inference?.abort();
    livePreview?.dispose();
    visit.reply = null;
    active = null;
    body.replaceChildren();
    controls.replaceChildren();
    status.textContent = message;
  };
  visit.conceal = lockedID => {
    if (!vault || (lockedID && lockedID !== vault)) return;
    finish('Design closed. Check Vault access and resume from Overview.');
    card.remove();
  };
  const call = (mode, extra = {}, signal) =>
    request(
      id,
      {
        action: 'guide',
        mode,
        vault,
        id: draft?.id,
        draft: draft?.draft,
        revision: draft?.revision,
        ...extra
      },
      signal
    );
  async function run(fn, visual = false) {
    if (!current() || (busy && !(visual && inference))) return;
    // Direct manipulation can supersede a slow advisor. The draft CAS also
    // rejects late writes in other tabs or if the provider ignores cancellation.
    inference?.abort();
    inference = null;
    const turnId = ++sequence;
    busy = true;
    const fromCard = card.contains(document.activeElement);
    readingTarget = status;
    visit.pending = true;
    controls.inert = true;
    body.inert = true;
    try {
      await fn();
    } catch (err) {
      if (!current() || turnId !== sequence) return;
      status.textContent = err.message;
      livePreview?.warn(err.message);
      if (err.status === 409) stale();
      if (!controls.querySelector('[data-check-draft]')) {
        const check = action('Check current draft', () => beginDesign(ws, '', who, vault, true));
        check.dataset.checkDraft = '';
        controls.append(check);
        if (!visit.reply) {
          controls.append(action('Pause', pause));
          if (draft?.id) controls.append(action('Cancel design', cancel));
        }
      }
    } finally {
      if (turnId === sequence) {
        inference = null;
        busy = false;
        visit.pending = false;
        controls.inert = false;
        body.inert = false;
        if (current()) {
          const transcript = window.PersonalAssistantTranscript;
          transcript?.changed?.();
          // The transcript normally follows the tail. On a phone that can hide
          // the entire question above the actions. Start at the changed content.
          const target = readingTarget;
          if (fromCard) {
            target.tabIndex = -1;
            target.focus({ preventScroll: true });
          }
          if (transcript?.revealControl)
            requestAnimationFrame(() => {
              if (current() && target.isConnected) transcript.revealControl(target, true);
            });
          else target.scrollIntoView({ block: 'nearest' });
        }
      }
    }
  }
  const pause = () => {
    finish('Paused. Resume from Overview when you’re ready.');
    document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
  };
  visit.pause = pause;
  const reframe = text =>
    info.advisor?.local &&
    draft?.can_reframe &&
    /^(?:ask another way|what else|none of (?:these|those)|neither|something else|not sure|i['’]m not sure)[?.!]?$/i.test(
      text
    );
  visit.accepts = text =>
    (!draft?.id && (designReply(text, true) || designIntent(text) === 'build')) ||
    reframe(text) ||
    draft?.interview?.replies?.includes(text) ||
    designReply(text, Boolean(draft?.focus));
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
    if (reframe(text)) return run(() => turn('followup'));
    if (/^pause$/i.test(text)) return pause();
    if (/^(yes|approve|apply|build it|create it|confirm)$/i.test(text) && draft.proposal) {
      status.textContent = 'Review the preview, then choose Build it to apply this version.';
      return;
    }
    const goal = requestBody(text);
    if (draft.proposal && layoutReply(goal)) {
      const history = goal.match(/^(undo|redo)\b/i);
      return run(() =>
        history ? turn(history[1].toLowerCase()) : turn('revise', goal, { localOnly: true })
      );
    }
    void run(() => turn(draft.focus ? 'answer' : 'revise', text));
  }
  async function turn(
    mode,
    text = '',
    { consented = false, localOnly = false, answers, need, edit } = {}
  ) {
    const model = info.advisor;
    // Host choices never require a disclosure decision, even after reload.
    if (
      ['scope', 'priorities', 'timing', 'switch'].includes(draft?.focus) ||
      draft?.proposal?.statements
    )
      localOnly = true;
    const defaults = mode === 'answer' && text === 'Use defaults';
    if (
      model &&
      !model.local &&
      !localOnly &&
      !consented &&
      !defaults &&
      text &&
      mode !== 'begin'
    ) {
      status.textContent = `Optional: ask ${model.label} to propose fields using only “${text}”. No earlier answers, tools or records. Cost unknown; provider fees may apply.`;
      controls.replaceChildren(
        action('Keep local', () => run(() => turn(mode, text, { localOnly: true })), true),
        action('Send this sentence', () => run(() => turn(mode, text, { consented: true }))),
        action('Go back', () => run(() => turn('resume')))
      );
      return;
    }
    const useModel =
      !localOnly &&
      (text || mode === 'followup') &&
      !defaults &&
      model &&
      (model.local || consented);
    status.textContent = useModel ? `Designing with ${model.label}…` : 'Checking your design…';
    if (useModel && mode === 'revise') inference = new AbortController();
    const signal = inference?.signal;
    const next = await call(
      mode,
      {
        goal: text,
        answers,
        need,
        edit,
        selected: mode === 'revise' ? livePreview?.selection : undefined,
        destination: useModel ? model.pin : undefined
      },
      signal
    );
    if (!current() || signal?.aborted) return;
    draft = next;
    accessCheck ??= setTimeout(verifyAccess, 4000);
    sessionStorage.removeItem(carryKey(id));
    visit.reply = respond;
    body.replaceChildren();
    controls.replaceChildren();
    const name = info.vaults.find(v => v.id === vault)?.name;
    body.append(node('h3', ws.name));
    const definition = draft.proposal || draft.preview;
    if (definition) {
      livePreview ??= createPreview(id, card);
      livePreview?.update(
        draft,
        body,
        edit => run(() => turn('edit', '', { edit }), true),
        mode => run(() => turn(mode), true),
        mode === 'edit' || mode === 'undo' || mode === 'redo'
      );
    } else {
      livePreview?.dispose();
      livePreview = null;
    }
    if (draft.brief)
      body.append(showBrief(draft, answers => run(() => turn('amend', '', { answers }))));
    if (draft.needs?.length)
      body.append(
        stillWanted(
          draft.needs,
          change => run(() => turn('needs', '', { need: change })),
          offer => run(() => turn('begin', offer, { localOnly: true })),
          () => {
            if (!current()) return;
            const view = info.vaults.find(v => v.id === vault)?.view;
            const frame = [...document.querySelectorAll('[data-records-view]')]
              .find(el => el.dataset.recordsView === view)
              ?.querySelector('iframe');
            if (!frame) {
              status.textContent = 'Reopen private records on Overview to continue.';
              return;
            }
            finish('Continue in private records.');
            window.PersonalAssistantPanel?.close({ restoreFocus: false });
            frame.scrollIntoView({ block: 'start' });
            frame.focus({ preventScroll: true });
          }
        )
      );
    if (draft.needs?.length) readingTarget = body.querySelector('.discovery-needs');
    if (!draft.id) {
      visit.reply = null;
      status.textContent = draft.needs?.length
        ? 'Saved privately. Your active design is unchanged.'
        : 'Nothing left under Still wanted.';
      controls.append(
        action('Done', () => {
          finish('Your workspace is unchanged.');
          document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
        })
      );
      return;
    }
    if (draft.decision?.fallback)
      body.append(
        node(
          'p',
          mode === 'followup'
            ? 'I couldn’t find a different question. Your previous options are still here.'
            : 'The model’s reply was unavailable or unusable. This is a local suggestion; your active version hasn’t changed.'
        )
      );
    else if (draft.decision) body.append(node('small', `${model.label} · no tools`));
    if (draft.focus) {
      const { question, replies: choices } = draft.interview;
      const prompt = node('p', question);
      prompt.className = 'discovery-question';
      body.append(prompt);
      readingTarget = prompt;
      if (draft.options?.length)
        body.append(choiceCards(draft, answers => run(() => turn('answer', '', { answers }))));
      if (choices?.length) {
        const answers = node('div', '');
        answers.className = 'workspace-design-answers';
        // Model labels are text, never commands. Even a label matching a
        // control can only submit a candidate answer for review.
        for (const label of choices)
          answers.append(
            action(label, () =>
              run(() => turn('answer', label, { localOnly: !draft.can_reframe && !draft.decision }))
            )
          );
        body.append(answers);
      }
      if (draft.can_reframe && model?.local)
        controls.append(action('Ask another way', () => run(() => turn('followup'))));
      if (!['timing', 'switch'].includes(draft.focus))
        controls.append(
          action('Something else', () => {
            status.textContent =
              'Tell me your preference below. Use a short label for a manual field.';
            document.getElementById('personalAssistantInput')?.focus();
          }),
          action('Not sure', () =>
            draft.can_reframe && model?.local
              ? run(() => turn('followup'))
              : respond('Use defaults')
          ),
          action('Use defaults', () => respond('Use defaults'))
        );
      status.textContent = 'Or answer below. Use examples, not private records or account details.';
    } else {
      const d = draft.proposal;
      const suggested = node('small', 'Suggested design · not applied');
      body.append(suggested);
      if (mode === 'resume' || mode === 'amend')
        readingTarget = body.querySelector('.discovery-brief:not(:empty)') || suggested;
      else if (!draft.needs?.length) readingTarget = suggested;
      if (d.statements) {
        body.append(
          node(
            'p',
            d.deposits_only
              ? 'Available now · Manual statement review and deposit balances. Reminders off.'
              : 'Available now · Manual statement review, balances, due dates and payment history. Reminders off.'
          ),
          node(
            'p',
            d.deposits_only
              ? 'Deposit balances stay separate from spending.'
              : 'Record scheduled or reported payments without moving money. Only fictional issuer postings reduce debt. Compare reviewed months after confirming imported purchases or checking issuer coverage.'
          )
        );
        const later = draft.brief?.scope?.filter(s => ['Loans', 'Subscriptions'].includes(s.name));
        if (later?.length)
          body.append(
            node('p', `Unavailable as accounts · ${scopeLabels(later)}. Not counted in setup.`)
          );
      }
      const both = d.fields.some(f => f.name === 'Lent out');
      if (both) body.append(node('p', 'Borrowed and Lent lists.'));
      const preview = node('details', '');
      preview.open = !livePreview;
      preview.append(node('summary', 'Preview · fictional example'));
      const cards = draft.brief?.scope?.find(s => s.name === 'Credit cards')?.count;
      if (d.statements && cards)
        preview.append(node('p', `Card 1 of ${cards} · no real accounts or entries added`));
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
              ? 'Manual entry and local PDF or CSV review. Browser access off.'
              : 'Manual entry, local PDF or CSV review and optional fictional issuers. SimpleFIN Bridge requires separate setup. No automatic reads or payments.'
          )
        );
      const review = comparison(draft, name);
      body.append(preview, review);
      controls.append(
        action('Compare layouts', () => {
          review.focus({ preventScroll: true });
          review.scrollIntoView({ block: 'nearest' });
        })
      );
      if (d.program)
        controls.append(action('Omit calculation', () => respond('Remove calculation')));
      if (d.dashboard) controls.append(action('Use a list instead', () => respond('List only')));
      status.textContent = draft.review
        ? 'Nothing applied. Tell me what to change below or approve this version.'
        : 'No changes to apply. Edit the preview or describe a change below.';
      if (draft.review) {
        const build = action('Build it', () => run(apply), true);
        build.dataset.applyDesign = '';
        controls.append(build);
      }
      controls.append(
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
  function showStarters() {
    // Selecting an example is a local, explicit design choice, not a chat
    // message or consent to send the workspace name to an advisor.
    const choose = text => run(() => turn('begin', text, { localOnly: true }));
    const question = node(
      'h3',
      draft.changing ? 'What would you like to change?' : 'What would you like to track?'
    );
    const choices = node('div', '');
    choices.className = 'workspace-design-answers';
    if (draft.changing) {
      choices.append(action('Customize layout', () => run(() => turn('customize'))));
      for (const edit of draft.edit_options) choices.append(action(edit, () => choose(edit)));
    } else {
      for (const { label, goal } of designStarters)
        choices.append(action(label, () => choose(goal)));
      const other = node('details', '');
      const form = node('form', '');
      const label = node('label', 'Topic');
      const topic = node('input', '');
      topic.className = 'form-control';
      topic.maxLength = 40;
      topic.required = true;
      topic.placeholder = 'For example, garden harvests';
      topic.autocomplete = 'off';
      const submit = node('button', 'Use this topic');
      submit.type = 'submit';
      submit.className = 'modern-btn modern-btn-primary';
      label.append(topic);
      form.className = 'workspace-design-actions';
      form.append(label, submit);
      form.addEventListener('submit', event => {
        event.preventDefault();
        const name = topic.value.trim();
        if (!/^[\p{L}][\p{L} -]*$/u.test(name)) {
          status.textContent = 'Use a short topic with letters, spaces or hyphens only.';
          topic.focus();
          return;
        }
        void choose(`Track ${name}`);
      });
      other.append(node('summary', 'Something else'), form);
      choices.append(other);
    }
    body.replaceChildren(question, choices);
    readingTarget = question;
    status.textContent = draft.changing
      ? 'Choose an edit or describe a change below. Your current design stays active until you approve a new version.'
      : 'Choose an example or enter a topic. No private records needed.';
    controls.replaceChildren(action('Cancel', () => finish('Nothing changed.')));
    visit.reply = text => {
      if (/^(cancel|pause)$/i.test(text)) return finish('Nothing changed.');
      if (!draft.changing && !designIntent(text) && /^[\p{L} -]{1,40}$/u.test(text))
        text = `Track ${text}`;
      return choose(text);
    };
  }
  async function start() {
    info = await request(id, { action: 'start' });
    if (!current()) return;
    if (!vault && window.OriPrivateHome) {
      const { home, progress, setup } = await import('./personal-vault.js');
      const hq = await home();
      if (!current()) return;
      const saved = progress(hq);
      if (hq && (saved.deferred || !info.vaults.length)) {
        const retry = () =>
          setup(hq, id => {
            if (current()) {
              vault = id;
              void run(start);
            }
          });
        controls.replaceChildren(
          action('Set up my Vault', retry),
          action('Cancel', () => finish('Nothing applied.'))
        );
        status.textContent = 'Your design can continue after you choose a Vault.';
        retry();
        return;
      }
      if (info.vaults.some(v => v.id === saved.id && !v.automatic)) vault = saved.id;
    }
    if (!vault && info.vaults.length === 1 && !info.vaults[0].automatic) vault = info.vaults[0].id;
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
    if (resume && !draft.id && draft.has_needs) return turn('needs');
    if (draft.id) {
      if (resume || !goal) return turn('resume');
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
          `Optional: ask ${info.advisor.label} to suggest a question or design. This sends only “${goal}” and the design instructions. Cost unknown; provider fees may apply. No history, tools or records.`
        )
      );
      status.textContent = 'You can finish the design locally.';
      controls.replaceChildren(
        action(
          'Keep local',
          () => {
            info.advisor = null;
            return run(() => turn('begin', goal));
          },
          true
        ),
        action('Send this sentence', () => run(() => turn('begin', goal, { consented: true }))),
        action('Cancel', () => finish('Nothing sent.'))
      );
    } else if (goal) await turn('begin', goal);
    else if (!resume) showStarters();
    else finish('No pending draft. Tell me what you’d like to track.');
  }
  void run(start);
}

// Render the ordinary chrome around a stable host. Moving or reparenting a
// loaded iframe reloads it, discarding an in-progress form during roster polls.
export function renderWithDesign(container, ws, header, body, enabled, reviewManager) {
  const live = container.querySelector?.(':scope > .workspace-design-slot');
  const visible = enabled || reviewManager;
  if (
    visible &&
    live?.dataset?.workspace === ws.id &&
    Boolean(live.needsManager) === Boolean(reviewManager)
  ) {
    for (const child of [...container.childNodes]) if (child !== live) child.remove();
    live.insertAdjacentHTML('beforebegin', header);
    live.insertAdjacentHTML('afterend', body);
    return;
  }
  live?.dispose?.();
  container.innerHTML =
    header + (visible ? '<div class="workspace-design-slot"></div>' : '') + body;
  if (!visible) return;
  const host = container.querySelector?.(':scope > .workspace-design-slot');
  if (!host?.replaceChildren) return;
  host.dataset.workspace = ws.id;
  if (reviewManager) {
    host.needsManager = true;
    const details = node('details', '');
    details.append(
      node('summary', 'Design this workspace'),
      node(
        'p',
        'A manager helps you choose what to track. Review the hire first, then return here to start designing.'
      ),
      action('Review manager setup', reviewManager)
    );
    host.append(details);
    return;
  }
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
  host.stop?.();
  let channel;
  let scope = recordScope();
  const watcher = new AbortController();
  window.addEventListener(
    'ori:vault-locked',
    event => {
      if (event.detail !== choice.id) return;
      host.stop?.();
      frame.remove();
      unavailable();
    },
    { signal: watcher.signal }
  );
  window.addEventListener(
    'pagehide',
    () => {
      host.stop?.();
      frame.remove();
      unavailable();
    },
    { signal: watcher.signal }
  );
  function checkScope(event) {
    const next = recordScope();
    if (
      next !== scope ||
      event?.type === 'personal-assistant:conversation-loading' ||
      event?.detail?.session?.fresh
    ) {
      channel?.postMessage({ reset: true });
      scope = next;
    }
  }
  for (const event of [
    'personal-assistant:recipient',
    'personal-assistant:conversation',
    'personal-assistant:conversation-loading',
    'personal-assistant:entry-session',
    'ori:workspace-context'
  ])
    document.addEventListener(event, checkScope, { signal: watcher.signal });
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
    if (e.data.event === 'reveal') {
      frame.scrollIntoView({ block: 'start', behavior: 'instant' });
      return;
    }
    clearTimeout(timer);
    if (e.data.event === 'closed') {
      host.stop();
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
    if (e.ports[0]) {
      channel?.close();
      channel = e.ports[0];
      host.blank = false;
      host.ask = text => {
        if (!frame.isConnected) return false;
        checkScope();
        channel.postMessage({ text });
        frame.scrollIntoView({ block: 'start' });
        return true;
      };
    }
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
      frame.scrollIntoView({ block: 'start' });
      frame.focus({ preventScroll: true });
      receipt = null;
    }
  }
  host.stop = () => {
    watcher.abort();
    channel?.close();
    host.ask = null;
    clearTimeout(timer);
    window.removeEventListener('message', receive);
  };
  window.addEventListener('message', receive);
  const surface = node('div', '');
  surface.dataset.recordsView = choice.view;
  surface.append(msg, frame, fallback);
  host.append(surface);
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
  // A draft pause/discard must not reload an in-progress private form.
  const surface = host.querySelector('[data-records-view]');
  const clear = keep => {
    if (!keep) host.stop?.();
    for (const child of [...host.children]) if (!keep || child !== surface) child.remove();
  };
  function open(vault, resume, initialGoal = '') {
    const panel = window.PersonalAssistantPanel;
    if (!current() || !panel?.openWorkspaceConversation(host, ws.id)) return;
    beginDesign(ws, initialGoal, panel.recipientName(), vault, resume);
  }
  function offerStart(vault, changing = false) {
    const continuing = !changing && goal && (carry || designIntent(goal) === 'build');
    const start = () => open(vault, false, continuing ? goal : '');
    host.append(
      action(
        continuing ? 'Continue designing this workspace' : 'Design this workspace',
        start,
        !changing
      )
    );
    if (!continuing && !changing && location.hash === '#design-workspace') {
      history.replaceState(history.state, '', location.pathname + location.search);
      start();
    }
    return continuing;
  }
  // The unlocked Explorer deep-links to the design namespace, not the
  // standalone records editor. Only select a choice returned for this owner.
  const designVault = new URLSearchParams(location.hash.slice(1)).get('design-vault');
  if (designVault && details.vaults.some(v => v.id === designVault)) {
    host.selected = designVault;
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  const personal = await window.OriPrivateHome?.selection?.();
  if (!current()) return;
  const fallback =
    details.vaults.length === 1 && !details.vaults[0].automatic ? details.vaults[0].id : '';
  const selected =
    receipt?.vault || host.selected || (personal?.deferred ? '' : personal?.id || fallback);
  const choice = details.vaults.find(v => v.id === selected);
  if (choice) {
    host.selected = choice.id;
    const status = await request(ws.id, { action: 'guide', mode: 'status', vault: selected }).catch(
      () => null
    );
    if (!current()) return;
    host.blank = Boolean(status && !status.changing);
    const keep =
      !receipt &&
      status?.changing &&
      surface?.dataset.recordsView === choice.view &&
      surface.querySelector('iframe');
    clear(keep);
    if (!status) {
      const unlock = node('a', 'Unlock your Vault');
      unlock.href = '/vaults#vault=' + encodeURIComponent(selected);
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
      else {
        const continuing = offerStart(selected, status.changing);
        if (status.has_needs) host.append(action('Still wanted', () => open(selected, true)));
        if (!status.changing && !continuing)
          host.append(
            action('Use a private blueprint', () => {
              host.replaceChildren();
              mountSurface(host, ws, choice);
            })
          );
      }
      if (keep) {
        for (const child of [...host.children])
          if (child !== surface) host.insertBefore(child, surface);
      } else if (status.changing) mountSurface(host, ws, choice, receipt);
    }
  } else {
    clear(false);
    offerStart('');
  }
  if (
    details.vaults.length > 1 ||
    details.vaults[0]?.automatic ||
    (!choice && details.vaults.length)
  ) {
    const chooser = node('details', '');
    chooser.append(node('summary', 'Choose a Vault for this workspace'));
    for (const v of details.vaults)
      chooser.append(
        action(v.name, () => {
          if (host.selected !== v.id) {
            host.stop?.();
            host.querySelector('[data-records-view]')?.remove();
            host.blank = false;
          }
          host.selected = v.id;
          document.dispatchEvent(new CustomEvent('ori:workspace-design-changed'));
        })
      );
    host.append(chooser);
  }
}

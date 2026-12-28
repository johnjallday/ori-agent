import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  managerHandoff,
  personalHandoffStatus,
  assistantAvatarMarkup,
  commanderAvatarMarkup,
  EXPLORE_FOLDER_URL,
  LEGACY_ASSISTANT_HANDOFF_KEY,
  readLegacyAssistantHandoff,
  clearLegacyAssistantHandoff,
  NEEDS_YOU_URL,
  assistantCheckInLine,
  assistantFocusNeedsScroll,
  launcherBottomClearance,
  assistantChipView,
  assistantMoreLinks,
  assistantNeedsLine,
  assistantPanelOpenIntent,
  assistantOpenFocusTarget,
  assistantPanelShouldCloseOnKey,
  boundedAssistantHandoff,
  canSubmitAssistantWork,
  clampDrawerWidth,
  composerCommand,
  clearedConversationStatus,
  composerHeight,
  conversationMenuView,
  createActionMenu,
  menuItemsIn,
  DRAWER_EXPANDED_KEY,
  DRAWER_WIDTH_KEY,
  drawerFace,
  drawerLayoutView,
  drawerWidthBounds,
  drawerWidthForKey,
  expandedDrawerWidth,
  hireNarrowNext,
  readDrawerPrefs,
  writeDrawerPrefs,
  ENTRY_HYDRATION_FAILED,
  entryAgentSendRecipient,
  entrySessionStripView,
  personalAssistantPanelView,
  recipientChromeView,
  recipientIdentityView,
  restoreAssistantPanelFocus,
  restoredDraft,
  composerPlaceholder,
  assistantSendText,
  safeTodayRoute,
  suggestedReplyDraft
} from './personal-assistant-panel.js';
import { resolveRecipient } from './personal-assistant-recipient.js';

test('launcher clearance keeps its normal floor and measures wrapped or hidden recipient chrome', () => {
  assert.equal(launcherBottomClearance(900, { top: 828, width: 200, height: 52 }), 88);
  assert.equal(launcherBottomClearance(900, { top: 776, width: 280, height: 104 }), 136);
  assert.equal(launcherBottomClearance(900.5, { top: 776.2, width: 280, height: 104 }), 137);
  assert.equal(launcherBottomClearance(900, { top: 900, width: 0, height: 0 }), 88);
});

test('drawer gives the saved character to the shared avatar renderer', () => {
  const appearance = { mode: 'character', character: { catalog_id: 'project-coordinator' } };
  const character = { id: 'project-coordinator', assets: { portrait: '/characters/portrait.svg' } };
  let input;
  const win = {
    CharacterCatalog: { get: id => (id === character.id ? character : null) },
    AgentAvatar: { markup: value => ((input = value), '<portrait>') }
  };
  assert.equal(assistantAvatarMarkup('Albums Manager', appearance, win), '<portrait>');
  assert.equal(input.appearance, appearance);
  assert.equal(input.character, character);
  assistantAvatarMarkup('Generated', { mode: 'generated' }, win);
  assert.equal(input.character, null);
  const source = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  assert.match(source, /CharacterCatalog\?\.onChange\?\.\(\(\) => renderIdentity\(\)\)/);
  assert.match(source, /CharacterCatalog\?\.load\?\.\(\)/);
});

// FR25, FR26 (finding 1.5): the line above a Commander's message draws the same
// face the drawer's header draws. The header resolves a chosen character from the
// catalog; the message line used to hand the renderer only {name, appearance}, so
// a character-faced agent's messages showed initials beside a header that showed
// its face (the renderer falls back to generated initials without the character).
test("a message's author line draws the header's face, at its own size", () => {
  const appearance = { mode: 'character', character: { catalog_id: 'project-coordinator' } };
  const character = { id: 'project-coordinator', assets: { portrait: '/characters/portrait.svg' } };
  let call;
  const win = {
    CharacterCatalog: { get: id => (id === character.id ? character : null) },
    AgentAvatar: {
      markup: (input, options) => ((call = { input, options }), '<portrait>')
    }
  };
  assert.equal(assistantAvatarMarkup('Albums Manager', appearance, win, 20), '<portrait>');
  assert.equal(
    call.input.character,
    character,
    'the catalog character is resolved as the header does'
  );
  assert.equal(call.input.appearance, appearance);
  assert.equal(call.options.size, 20);
  // The header keeps its own size.
  assistantAvatarMarkup('Albums Manager', appearance, win);
  assert.equal(call.options.size, 40);
  // An agent with no saved face resolves no character: the generated fallback.
  assistantAvatarMarkup('Generated', { mode: 'generated' }, win, 20);
  assert.equal(call.input.character ?? null, null);

  // The classic dashboard script draws the author line through the panel's method.
  const panel = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  assert.match(panel, /avatarMarkup: \(name, appearance, size\) =>/);
  assert.match(panel, /commanderAvatarMarkup\(name, appearance, window, size\)/);
  // The drawer's header and launcher draw a workspace Commander's face the same way.
  assert.match(panel, /: commanderAvatarMarkup\(who\.name, who\.appearance\);/);
  const dashboard = readFileSync(new URL('./dashboard.js', import.meta.url), 'utf8');
  const stamp = dashboard.slice(
    dashboard.indexOf('function stampHomeAssistantMessageAuthor('),
    dashboard.indexOf('function ensureEntryAgentPanelSession(')
  );
  assert.match(stamp, /panel\.avatarMarkup\(name, appearance, 20\)/);
});

// FR24 to FR27: the Commander has one face. A chosen character or upload goes
// through the shared renderer (the catalog character resolved); an agent with no
// saved face gets the card's own fallback, the name-derived figure, not the
// renderer's generated initials; and with no figure helper loaded it still draws.
test('the Commander face is the card’s own: chosen through the renderer, else its figure', () => {
  const rendered = [];
  const figures = [];
  const win = {
    CharacterCatalog: { get: id => ({ id, assets: { portrait: '/p.svg' } }) },
    AgentAvatar: {
      markup: (input, options) => (rendered.push([input, options]), '<renderer>')
    },
    OriWorkspaceAgentPortrait: {
      markup: (name, options) => (figures.push([name, options]), `<figure ${name}>`)
    }
  };
  // A chosen character or upload: the renderer, with the catalog character resolved.
  const character = { mode: 'character', character: { catalog_id: 'project-coordinator' } };
  assert.equal(commanderAvatarMarkup('Albums Manager', character, win, 20), '<renderer>');
  assert.equal(rendered[0][0].character.id, 'project-coordinator');
  assert.equal(rendered[0][1].size, 20);
  assert.equal(commanderAvatarMarkup('Albums Manager', { mode: 'uploaded' }, win), '<renderer>');
  assert.equal(figures.length, 0, 'a saved face is never replaced by the figure');

  // No saved face (generated, empty or unknown): the card's figure for the Commander.
  for (const appearance of [{ mode: 'generated' }, {}, null, undefined, { mode: ' Generated ' }]) {
    assert.equal(
      commanderAvatarMarkup('Albums Manager', appearance, win),
      '<figure Albums Manager>'
    );
  }
  assert.deepEqual(figures[0], [
    'Albums Manager',
    { className: 'ori-commander-figure', isKeeper: true }
  ]);
  assert.equal(
    rendered.length,
    2,
    'the renderer was not used for a face the card draws as a figure'
  );

  // No figure helper on the page: the renderer's generated face, as before.
  const bare = { ...win, OriWorkspaceAgentPortrait: undefined };
  assert.equal(commanderAvatarMarkup('Albums Manager', { mode: 'generated' }, bare), '<renderer>');
  // A helper that returns nothing falls back too.
  const empty = { ...win, OriWorkspaceAgentPortrait: { markup: () => '' } };
  assert.equal(commanderAvatarMarkup('Albums Manager', {}, empty), '<renderer>');
});

// The workspace page knows which face its card draws (a group's map draws a
// generated Commander as the shared renderer's initials, a workspace page as the
// figure), so the drawer takes the page's face whenever the page offers one.
test('the Commander face is the workspace page’s own when the page can draw it', () => {
  const asked = [];
  const rendered = [];
  const base = {
    AgentAvatar: { markup: input => (rendered.push(input), '<renderer>') },
    OriWorkspaceAgentPortrait: { markup: name => `<figure ${name}>` }
  };
  const win = {
    ...base,
    workspaceDetail: {
      commanderChatFaceMarkup: (name, size) => (asked.push([name, size]), `<page ${name}>`)
    }
  };
  // The page's face wins over both the figure and a saved appearance it already resolved.
  assert.equal(commanderAvatarMarkup('Portfolio Manager 9', {}, win), '<page Portfolio Manager 9>');
  assert.equal(
    commanderAvatarMarkup('Portfolio Manager 9', { mode: 'character' }, win, 20),
    '<page Portfolio Manager 9>'
  );
  assert.deepEqual(asked, [
    ['Portfolio Manager 9', 40],
    ['Portfolio Manager 9', 20]
  ]);
  assert.equal(rendered.length, 0);

  // No page (Home), a page that cannot draw it yet, or one that fails: the drawer's own rule.
  for (const workspaceDetail of [
    undefined,
    null,
    {},
    { commanderChatFaceMarkup: () => '' },
    { commanderChatFaceMarkup: () => null },
    {
      commanderChatFaceMarkup: () => {
        throw new Error('not ready');
      }
    }
  ]) {
    assert.equal(
      commanderAvatarMarkup(
        'Portfolio Manager 9',
        { mode: 'generated' },
        { ...base, workspaceDetail }
      ),
      '<figure Portfolio Manager 9>'
    );
  }

  // The page asks the drawer to draw the face again once its record or the catalog arrives.
  const panel = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  assert.match(panel, /repaintFace: \(\) => renderIdentity\(\),/);
});

// The drawer's wiring for the folder question (folder-question-said-once FR11).
// The panel's private functions need its globals, so the rule itself is tested
// in folder-agent-chat.test.js (folderReportReload, syncFolderReport); these pin
// that every way into the chat reaches it.
test('every control that opens the chat for the report loads the thread through one rule', () => {
  const source = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  const fn = name => {
    const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
    assert.ok(start >= 0, `${name} exists`);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
  };
  // The launcher (while a report or welcome waits) and the drawer's own "New
  // message" bar open what waits, the report first.
  assert.match(
    source,
    /else if \(waitingFolderReport\(\) \|\| currentWelcome\(\)\?\.unread_count > 0\) openUnread\(launcher\)/
  );
  assert.match(
    source,
    /openWelcome\?\.addEventListener\('click', event => openUnread\(event\.currentTarget\)\)/
  );
  assert.match(fn('openUnread'), /openFolderReport\(report\.workspaceId, report, trigger\)/);
  // openFolderReport (also the page's "Open in chat") no longer trusts "the
  // thread already holds a lead message": it asks the rule, with the report it
  // was given, and keeps today's exact load only when it changes thread.
  const open = fn('openFolderReport');
  assert.doesNotMatch(
    open,
    /querySelector\(`#homeAssistantConversation \[data-lead-message-id\]`\)/
  );
  assert.match(
    open,
    /changing\s*\?\s*await hydrateEntryConversation\(\{ force: true, exact: true \}\)\s*:\s*await syncFolderReportThread\(workspaceId, target\)/
  );
  // A draft only blocks changing thread, never a reload of the same one.
  assert.match(open, /changing && \(state\.draft \|\| state\.els\?\.input\?\.value\)/);
  // A report landing while the drawer is open goes through the same rule.
  assert.match(
    fn('onFolderAgentChat'),
    /if \(!row && state\.open\) void syncFolderReportThread\(workspaceId\)/
  );
  // The rule never loads over a reply in flight or a pending confirmation or plan.
  const sync = fn('syncFolderReportThread');
  assert.match(sync, /busy: window\.OriAskRouting\?\.getState\?\.\(\)\.busy === true/);
  assert.match(sync, /locked: Boolean\(switchLock\(\)\) \|\| creationTransition\.blocksReveal\(\)/);
  assert.match(sync, /hydrate: options => hydrateEntryConversation\(options\)/);
  // A load that had to wait runs when the reply ends.
  assert.match(
    source,
    /addEventListener\('personal-assistant:busy', event => \{\s*if \(event\?\.detail\?\.busy !== false \|\| !reportReload\.deferred \|\| !state\.open\) return;/
  );
  assert.match(source, /setTimeout\(\(\) => void syncFolderReportThread\(workspaceId\), 0\)/);
  // The turn's own event is real: the busy listener has something to hear.
  const dashboard = readFileSync(new URL('./dashboard.js', import.meta.url), 'utf8');
  assert.match(
    dashboard,
    /new CustomEvent\('personal-assistant:busy', \{ detail: \{ busy: homeAssistantState\.busy \} \}\)/
  );
});

test('the New message bar clears only once the report row has been in view', () => {
  const source = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  const start = source.indexOf('function exposeFolderReport(');
  assert.ok(start >= 0);
  const expose = source.slice(start, source.indexOf('\n}\n', start) + 3);
  // Seen is marked only for the report's own row, and only while it is inside
  // the open, focused, settled drawer's scroll area.
  assert.match(
    expose,
    /const row = Array\.from\(transcript\.querySelectorAll\('\[data-lead-message-id\]'\)\)\.find\(/
  );
  assert.match(expose, /if \(!row\) return;/);
  assert.match(expose, /bounds\.bottom <= viewport\.top \|\| bounds\.top >= viewport\.bottom/);
  assert.match(
    expose,
    /markFolderAgentChatSeen\(report\.workspaceId, report\.messageID\);\s*renderWelcomeIndicator\(\);/
  );
  assert.match(expose, /void postFolderAgentChatSeen\(report\.workspaceId, report\.messageID\)/);
  // So a thread that lacked the row could never clear it: the reload is what
  // lets it, and it schedules this exposure when it has loaded the message.
  assert.match(source, /if \(result\.reloaded\) scheduleWelcomeExposure\(\);/);
});

const workspacePage = {
  surface: 'workspace_detail',
  workspaceId: 'ws-1',
  workspaceName: 'test_reaper',
  entry: { status: 'ready', name: 'REAPER Assistant', role: 'orchestrator' },
  personal: { name: 'Mina', available: true }
};

test('actual submit text retires completed empty defaults without changing other recipients', () => {
  for (const draft of ['', '  \n\t']) {
    assert.equal(
      assistantSendText({ draft, personal: true, hasFolder: true, folderDefault: '' }),
      ''
    );
    assert.equal(
      assistantSendText({ draft, personal: true, hasFolder: true }),
      'Explore this folder'
    );
    assert.equal(
      assistantSendText({ draft, personal: true, linkDefault: 'Discuss link' }),
      'Discuss link'
    );
    assert.equal(assistantSendText({ draft, personal: false, hasFolder: true }), '');
  }
  assert.equal(
    assistantSendText({
      draft: '  Explicit 界 follow-up  ',
      personal: true,
      hasFolder: true,
      folderDefault: ''
    }),
    'Explicit 界 follow-up'
  );
});

test('the header, launcher and composer name the entry agent on a workspace page', () => {
  const view = personalAssistantPanelView({ state: 'active', display_name: 'Mina' });
  const who = recipientIdentityView(view, resolveRecipient(workspacePage));
  assert.equal(who.personal, false);
  assert.equal(who.name, 'REAPER Assistant');
  assert.equal(who.role, 'Commander · test_reaper');
  assert.equal(who.subline, 'Commander · test_reaper');
  assert.equal(
    who.placeholder,
    'Ask REAPER Assistant about this workspace… (/task creates a ticket)'
  );
  assert.equal(who.available, true);
  assert.equal(who.launcherVisible, true);
  // Never the hired assistant's name while a workspace agent is the target.
  assert.notEqual(who.name, view.name);
});

test('the Personal Assistant identity is unchanged when it is the recipient', () => {
  const view = personalAssistantPanelView({ state: 'active', display_name: 'Mina' });
  for (const resolution of [
    resolveRecipient({ ...workspacePage, surface: 'home' }),
    resolveRecipient({ ...workspacePage, pick: 'personal' }),
    null
  ]) {
    const who = recipientIdentityView(view, resolution);
    assert.equal(who.personal, true);
    assert.equal(who.name, 'Mina');
    assert.equal(who.role, 'Personal Assistant');
    assert.equal(who.placeholder, view.placeholder);
    assert.equal(who.available, true);
  }
});

test('only the hired assistant’s own face shows whether it can think', () => {
  const face = (status, resolution = null) => {
    const view = personalAssistantPanelView(status);
    return drawerFace(recipientIdentityView(view, resolution), view, status);
  };
  const model = available => ({ availability: { model: { available } } });
  for (const state of ['needs_hq', 'provisioning_hq', 'active', 'paused', 'repair_needed']) {
    assert.equal(face({ state, ...model(true) }), 'awake', state);
    assert.equal(face({ state, ...model(false) }), 'asleep', state);
  }
  // Nobody hired, nothing read, or no answer about a model: today's still face.
  for (const state of ['needs_hire', 'hiring']) assert.equal(face({ state, ...model(false) }), '');
  assert.equal(face(null), '');
  assert.equal(face({ state: 'active' }), '');
  // A workspace's own agent never gets the look.
  assert.equal(face({ state: 'active', ...model(true) }, resolveRecipient(workspacePage)), '');
  assert.equal(face({ state: 'active', ...model(false) }, resolveRecipient(workspacePage)), '');
});

test('the launcher stays for a reachable entry agent when the assistant is not set up (FR6)', () => {
  for (const state of ['needs_hire', 'needs_hq', 'provisioning_hq', 'repair_needed']) {
    const view = personalAssistantPanelView({ state, display_name: 'Mina' });
    const entry = recipientIdentityView(view, resolveRecipient(workspacePage));
    assert.equal(entry.launcherVisible, true, state);
    assert.equal(entry.available, true, state);
    // Picking the unavailable assistant keeps the launcher and its setup copy.
    const picked = recipientIdentityView(
      view,
      resolveRecipient({ ...workspacePage, pick: 'personal' })
    );
    assert.equal(picked.launcherVisible, true, state);
    assert.equal(picked.available, false, state);
    assert.equal(picked.placeholder, view.placeholder, state);
  }
  // With a vacant Commander only the assistant's own visibility counts.
  const unhired = personalAssistantPanelView({ state: 'needs_hire' });
  const vacant = recipientIdentityView(
    unhired,
    resolveRecipient({ ...workspacePage, entry: { status: 'vacant' } })
  );
  assert.equal(vacant.launcherVisible, false);
});

test('before the assistant status answers, no workspace agent is named or offered', () => {
  // The page may be the Personal HQ, whose own agent must never flash in.
  const view = personalAssistantPanelView(null);
  const resolution = resolveRecipient({ ...workspacePage, personal: { known: false } });
  const who = recipientIdentityView(view, resolution);
  assert.equal(who.personal, true);
  assert.equal(who.name, view.name);
  assert.equal(who.launcherVisible, false);
  assert.equal(who.available, false);
  assert.equal(
    entrySessionStripView({ recipient: resolution.current, session: { id: '' } }).visible,
    false
  );
});

test('a loading Commander is named by role and cannot be sent to yet', () => {
  const view = personalAssistantPanelView({ state: 'active', display_name: 'Mina' });
  const who = recipientIdentityView(
    view,
    resolveRecipient({ ...workspacePage, entry: { status: 'loading' } })
  );
  assert.equal(who.name, 'Commander');
  assert.equal(who.available, false);
  assert.equal(who.placeholder, 'Finding this workspace’s Commander…');
  // The launcher waits for the agent's name; a drawer reopened on reload may
  // already show, and says it is still looking.
  assert.equal(who.launcherVisible, false);
  assert.equal(who.openable, true);
  assert.equal(recipientIdentityView(view, resolveRecipient(workspacePage)).launcherVisible, true);
});

test('only a ready entry agent gives a send its recipient and current session', () => {
  const resolution = resolveRecipient(workspacePage);
  assert.deepEqual(entryAgentSendRecipient(resolution.current, 'sess-1'), {
    kind: 'workspace_entry',
    name: 'REAPER Assistant',
    workspaceId: 'ws-1',
    workspaceName: 'test_reaper',
    appearance: null,
    sessionId: 'sess-1'
  });
  assert.equal(entryAgentSendRecipient(resolution.current, '').sessionId, '');
  assert.equal(entryAgentSendRecipient(resolution.options[1], 'sess-1'), null);
  assert.equal(
    entryAgentSendRecipient(
      resolveRecipient({ ...workspacePage, entry: { status: 'loading' } }).current,
      ''
    ),
    null
  );
});

test('the launcher role line can be updated per recipient', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  assert.match(markup, /id="personalAssistantLauncherRole"/);
  // The entry agent's session has its own title and New, never the personal
  // one's; both start hidden in the header's conversation menu.
  assert.match(markup, /id="personalAssistantEntrySessionTitle"[^>]*hidden>New conversation</);
  assert.match(markup, /id="personalAssistantEntrySessionNew"[^>]*hidden>/);
});

test('the header names the conversation, and its menu holds New, Continue… and the check-in (FR21)', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  const header =
    markup.match(/<header class="personal-assistant-panel__header">[\s\S]*?<\/header>/)?.[0] || '';
  const button =
    header.match(/<button[^>]*id="personalAssistantConversationMenu"[^>]*>/)?.[0] || '';
  assert.match(button, /aria-haspopup="menu"/);
  assert.match(button, /aria-expanded="false"/);
  assert.match(button, /aria-controls="personalAssistantConversationItems"/);
  // The two titles are inside the button; the menu holds the moved controls.
  assert.match(
    header,
    /id="personalAssistantConversationMenu"[\s\S]*?id="personalAssistantConversationTitle"[\s\S]*?id="personalAssistantEntrySessionTitle"[\s\S]*?<\/button>/
  );
  const menu =
    header.match(/<div id="personalAssistantConversationItems"[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(menu, /role="menu"/);
  for (const id of [
    'personalAssistantConversationNew',
    'personalAssistantConversationContinue',
    'personalAssistantEntrySessionNew'
  ])
    assert.match(menu, new RegExp(`id="${id}"[^>]*role="menuitem"[^>]*tabindex="-1"`), id);
  assert.match(
    menu,
    /id="personalAssistantConversationContinue"[^>]*aria-controls="personalAssistantConversationList"/
  );
  assert.match(menu, /id="personalAssistantCheckIn"[^>]*role="menuitem" aria-disabled="true"/);
  // The list, note and saved draft are under the header, not in the scroll.
  const bar = markup.indexOf('id="personalAssistantConversationBar"');
  assert.ok(bar > markup.indexOf('</header>'));
  assert.ok(bar < markup.indexOf('id="personalAssistantScroll"'));
  assert.doesNotMatch(markup, /personalAssistantEntrySessionBar/);
});

test('/clear is New conversation typed; other text is a message', () => {
  for (const text of ['/clear', '/CLEAR', '  /clear\n', '/Clear'])
    assert.equal(composerCommand(text), 'clear', JSON.stringify(text));
  for (const text of ['', 'clear', '/clear this', '/clearall', 'please /clear', '/ clear', null])
    assert.equal(composerCommand(text), '', JSON.stringify(text));
});

test('/clear mentions only a currently verified blocker and does not claim to close it', () => {
  const blocker = {
    kind: 'conversation',
    subject: '<Album-5>',
    status: 'pending',
    blocks: true,
    conversation_id: 'chat',
    offer_id: 'offer'
  };
  const folder = { preview: true, blocker };
  assert.match(
    clearedConversationStatus(folder),
    /<Album-5> is still waiting in its own conversation\./
  );
  const plain = clearedConversationStatus(null);
  for (const value of [
    { ...folder, authority: 'expired' },
    { ...folder, preview: false },
    { ...folder, blocker: { ...blocker, kind: 'unavailable' } },
    { ...folder, blocker: { ...blocker, conversation_id: '' } },
    { ...folder, blocker: { ...blocker, status: 'closed' } }
  ])
    assert.equal(clearedConversationStatus(value), plain);
  assert.match(
    clearedConversationStatus({ ...folder, blocker: { ...blocker, kind: 'home' } }),
    /Home’s Needs you/
  );
  assert.match(
    clearedConversationStatus({ ...folder, blocker: { ...blocker, kind: 'build' } }),
    /Create Workspace/
  );
});

test('both New items show /clear without changing their accessible name', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  for (const id of ['personalAssistantConversationNew', 'personalAssistantEntrySessionNew'])
    assert.match(
      markup,
      new RegExp(
        `id="${id}"[^>]*>New conversation<span class="personal-assistant-panel__menu-hint" aria-hidden="true">/clear</span></button>`
      ),
      id
    );
});

test('the conversation menu holds what the recipient can use (FR21)', () => {
  assert.deepEqual(conversationMenuView({ personal: true, available: true }), {
    visible: true,
    personalTitle: true,
    personalItems: true,
    entryTitle: false,
    entryNew: false,
    checkIn: true
  });
  // No conversation yet (no HQ, unavailable): nothing to name.
  assert.equal(conversationMenuView({ personal: true, available: false }).visible, false);
  assert.deepEqual(conversationMenuView({ personal: false, entry: { visible: true } }), {
    visible: true,
    personalTitle: false,
    personalItems: false,
    entryTitle: true,
    entryNew: true,
    checkIn: false
  });
  assert.equal(conversationMenuView({ personal: false, entry: { visible: false } }).visible, false);
  assert.equal(conversationMenuView({ personal: false }).visible, false);
});

test('the session strip names the entry agent session or a new conversation (FR22)', () => {
  const entry = resolveRecipient(workspacePage).current;
  assert.deepEqual(
    entrySessionStripView({ recipient: entry, session: { id: 's1', title: 'Add a reverb bus' } }),
    { visible: true, title: 'Add a reverb bus', newDisabled: false }
  );
  assert.equal(
    entrySessionStripView({ recipient: entry, session: { id: 's1' } }).title,
    'Conversation'
  );
  assert.deepEqual(entrySessionStripView({ recipient: entry, session: { id: '' } }), {
    visible: true,
    title: 'New conversation',
    newDisabled: true
  });
  // Unsaved rows (a turn that failed before a session existed) can be cleared.
  assert.equal(
    entrySessionStripView({ recipient: entry, session: { id: '' }, hasMessages: true }).newDisabled,
    false
  );
  const personal = resolveRecipient({ ...workspacePage, pick: 'personal' }).current;
  assert.equal(
    entrySessionStripView({ recipient: personal, session: { id: 's1' } }).visible,
    false
  );
  assert.equal(entrySessionStripView({}).visible, false);
});

test('the hired assistant chrome shows only while it is the recipient (FR17, FR18)', () => {
  const view = personalAssistantPanelView({ state: 'active', display_name: 'Mina' });
  const entry = recipientIdentityView(view, resolveRecipient(workspacePage));
  const personal = recipientIdentityView(
    view,
    resolveRecipient({ ...workspacePage, pick: 'personal' })
  );
  assert.deepEqual(recipientChromeView(entry, { visible: true }), {
    needsLine: false,
    attachments: false,
    personalConversation: false,
    entrySession: true,
    context: true
  });
  assert.deepEqual(recipientChromeView(personal, { visible: true }), {
    needsLine: true,
    attachments: true,
    personalConversation: true,
    entrySession: false,
    context: true
  });
  // Nothing needs the user: the line stays hidden for the assistant too.
  assert.equal(recipientChromeView(personal, { visible: false }).needsLine, false);
});

test('the header name is one element that moves into the menu button', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  const heading = markup.match(/<h2 id="personalAssistantPanelTitle"[^>]*>([\s\S]*?)<\/h2>/)?.[1];
  assert.ok(heading, 'the drawer keeps its heading');
  // Only the name has text, so the heading reads as the name in either state.
  assert.equal(heading.replace(/<[^>]+>/g, '').trim(), 'Personal assistant');
  assert.match(heading, /^<span id="personalAssistantPanelName"/);
  const button = heading.match(/<button[\s\S]*?>/)?.[0] || '';
  assert.match(button, /id="personalAssistantRecipientButton"/);
  assert.match(button, /aria-haspopup="menu"/);
  assert.match(button, /aria-expanded="false"/);
  assert.match(button, /aria-controls="personalAssistantRecipientMenu"/);
  assert.match(button, /\bhidden\b/);
  assert.match(
    markup,
    /id="personalAssistantRecipientMenu"[^>]*role="menu"[\s\S]*?aria-label="Who to talk to" hidden>/
  );
});

test('the hired assistant flows in the shared thread are hidden for the entry agent', () => {
  const css = readFileSync(new URL('../../css/ori-guide.css', import.meta.url), 'utf8');
  const rule = css.match(
    /\.personal-assistant-panel\[data-recipient="workspace_entry"\]\s*:is\(([^)]*)\)\s*\{\s*display: none;/
  );
  assert.ok(rule, 'one rule hides them while the entry agent is the recipient');
  for (const id of [
    'personalAssistantFolder',
    'personalAssistantDraftReview',
    'personalAssistantMemoryReview',
    'assistantLedSetup',
    'personalAssistantFolderExplorer',
    'personalAssistantOperation'
  ])
    assert.match(rule[1], new RegExp(`#${id}\\b`), id);
});

test('a failed hydration says what happens next and does not block sending (FR21)', () => {
  assert.equal(
    ENTRY_HYDRATION_FAILED,
    'Could not load this conversation. Your next message starts where the server left off.'
  );
});

test('backup-console navigation owns focus and Today consumes only its own query', () => {
  assert.deepEqual(assistantPanelOpenIntent('?panel=backup-recovery&tab=overview', false), {
    requestedOpen: false,
    restoreAllowed: false,
    revealToday: false,
    consumes: ''
  });
  // The way to what needs the user opens Today's strip as well.
  assert.deepEqual(assistantPanelOpenIntent('?panel=today', true), {
    requestedOpen: true,
    restoreAllowed: true,
    revealToday: true,
    consumes: 'today'
  });
  // The way to the folder flow opens the drawer but leaves Today folded.
  assert.deepEqual(assistantPanelOpenIntent('?panel=today&folder=show', true), {
    requestedOpen: true,
    restoreAllowed: true,
    revealToday: false,
    consumes: 'today'
  });
  for (const query of ['', '?panel=calendar', '?panel=file-janitor'])
    assert.deepEqual(assistantPanelOpenIntent(query, false), {
      requestedOpen: false,
      restoreAllowed: true,
      revealToday: false,
      consumes: ''
    });
});

test('?panel=assistant opens the drawer on a workspace page only, consumed once', () => {
  // A song's hand-off lands on its Home's map with the manager's drawer open.
  for (const path of [
    '/workspaces/music-home',
    '/workspaces/music-home/',
    '/workspaces/x/assistant'
  ])
    assert.deepEqual(
      assistantPanelOpenIntent('?mode=map&panel=assistant', false, path),
      { requestedOpen: true, restoreAllowed: true, revealToday: false, consumes: 'assistant' },
      path
    );
  // Anywhere else the request is not this drawer's to take.
  for (const path of ['/', '', '/workspaces', '/workspaces/', '/agents'])
    assert.deepEqual(
      assistantPanelOpenIntent('?panel=assistant', true, path),
      { requestedOpen: false, restoreAllowed: true, revealToday: false, consumes: '' },
      path
    );
  // Today's request is still Home's own, whatever the path.
  assert.equal(
    assistantPanelOpenIntent('?panel=today', false, '/workspaces/x').requestedOpen,
    false
  );
});

test('the drawer strips only the panel value it consumed and keeps the map mode', () => {
  const panelSource = readFileSync(
    new URL('./personal-assistant-panel.js', import.meta.url),
    'utf8'
  );
  assert.match(
    panelSource,
    /intent\.consumes && url\.searchParams\.get\('panel'\) === intent\.consumes/
  );
  assert.match(panelSource, /url\.searchParams\.delete\('panel'\)/);
  assert.doesNotMatch(panelSource, /url\.searchParams\.delete\('mode'\)/);
});

test('brief mode takes Send before any routing, session or turn', () => {
  const panelSource = readFileSync(
    new URL('./personal-assistant-panel.js', import.meta.url),
    'utf8'
  );
  const submitBody = panelSource.slice(panelSource.indexOf('async function submit(event)'));
  const intercept = submitBody.indexOf('return useAsBrief(brief)');
  assert.ok(intercept > 0, 'submit hands a brief to useAsBrief');
  // Before the work controller, the model check and the routed turn.
  for (const later of [
    'window.OriAskRouting.submit(',
    'PersonalAssistantModel?.beforeSend',
    'setRecipient?.(entry'
  ])
    assert.ok(submitBody.indexOf(later) > intercept, later);
  const useAsBrief = panelSource.slice(
    panelSource.indexOf('function useAsBrief(brief)'),
    panelSource.indexOf('/** Empties the composer after')
  );
  // It echoes the reply, sets the card's brief and clears the composer only.
  assert.match(useAsBrief, /offer\.setBrief\(brief\.offerID, brief\.brief\)/);
  assert.match(useAsBrief, /appendMessage\?\.\('user', brief\.brief\)/);
  assert.match(useAsBrief, /clearComposer\(\)/);
  assert.doesNotMatch(useAsBrief, /submit|fetch|\/api\/|runEntryAgentPanelTurn|sessions/);
  // Send reads "Use as brief" and the placeholder names the song while it is on.
  assert.match(panelSource, /els\.send\.textContent = brief\.on \? brief\.sendLabel : 'Send'/);
  assert.match(panelSource, /brief\.on\s*\?\s*brief\.placeholder/);
});

test('only a focused control outside the scroll viewport needs reflow recovery', () => {
  const viewport = { top: 100, bottom: 500 };
  assert.equal(assistantFocusNeedsScroll(viewport, { top: 100, bottom: 500 }), false);
  assert.equal(assistantFocusNeedsScroll(viewport, { top: 99, bottom: 140 }), true);
  assert.equal(assistantFocusNeedsScroll(viewport, { top: 480, bottom: 524 }), true);
  assert.equal(assistantFocusNeedsScroll(null, null), false);
});

test('suggested replies fill only an empty composer and preserve exact existing text', () => {
  const text = 'Discuss “同じ名前 🎼”';
  const result = suggestedReplyDraft({ available: true, text });
  assert.equal(result.accepted, true);
  assert.equal(result.draft, text);
  assert.match(result.notice, /Review, then Send/);
  for (const current of ['My exact draft', '  ', '\n🎼  ']) {
    const rejected = suggestedReplyDraft({ available: true, text, current });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.draft, current);
    assert.match(rejected.notice, /Send or clear/);
  }
});

test('suggested reply length uses the composer UTF-16 bound without splitting a name', () => {
  assert.equal(suggestedReplyDraft({ available: true, text: '🎼'.repeat(1000) }).accepted, true);
  const tooLong = suggestedReplyDraft({ available: true, text: '🎼'.repeat(1001) });
  assert.equal(tooLong.accepted, false);
  assert.equal(tooLong.draft, '');
  assert.equal(
    suggestedReplyDraft({ available: true, text: 'Question', maxLength: 4 }).accepted,
    false
  );
});

test('suggested replies reject unavailable, busy, pending selection and loading history without draft loss', () => {
  for (const block of [
    { available: false },
    { pending: true },
    { busy: true },
    { loading: true },
    { folderPending: true }
  ]) {
    const result = suggestedReplyDraft({
      available: true,
      current: 'Keep this',
      text: 'Suggestion',
      ...block
    });
    assert.equal(result.accepted, false);
    assert.equal(result.draft, 'Keep this');
  }
});

test('personal assistant panel covers unavailable, pre-hire, active, paused, and repair states', () => {
  assert.equal(personalAssistantPanelView(null).known, false);

  const preHire = personalAssistantPanelView({ state: 'needs_hire' });
  assert.equal(preHire.known, true);
  assert.equal(preHire.helpOnly, true);
  assert.equal(preHire.available, false);
  assert.equal(preHire.needsHire, true);

  const active = personalAssistantPanelView({ state: 'active', display_name: 'Nova' });
  assert.equal(active.available, true);
  assert.equal(active.name, 'Nova');
  // The header already names Nova; the box says what to do (FR23 design note).
  assert.equal(active.placeholder, 'Ask or describe what you want help with');

  const paused = personalAssistantPanelView({ state: 'paused', display_name: 'Nova' });
  assert.equal(paused.available, true);
  assert.equal(paused.paused, true);

  const repair = personalAssistantPanelView({ state: 'repair_needed', display_name: 'Nova' });
  assert.equal(repair.repair, true);
  assert.equal(repair.available, false);
  assert.equal(repair.visible, true, 'repair guidance stays reachable without enabling work');
});

test('a hired assistant with no HQ is named but disabled, unlike needsHire', () => {
  const needsHQ = personalAssistantPanelView({ state: 'needs_hq', display_name: 'Atlas' });
  assert.equal(needsHQ.known, true);
  assert.equal(needsHQ.available, false, 'submission must stay closed before HQ exists');
  assert.equal(needsHQ.needsHQ, true);
  assert.equal(needsHQ.needsHire, false);
  assert.equal(needsHQ.name, 'Atlas');
  // Unlike needsHire, the launcher may show this real identity.
  assert.equal(needsHQ.visible, true);
  assert.match(needsHQ.placeholder, /Build Atlas.s Personal HQ/);

  const provisioning = personalAssistantPanelView({
    state: 'provisioning_hq',
    display_name: 'Atlas'
  });
  assert.equal(provisioning.needsHQ, true);
  assert.equal(provisioning.available, false);
  assert.equal(provisioning.visible, true);

  // needsHire still has nothing trustworthy to show.
  const preHire = personalAssistantPanelView({ state: 'needs_hire' });
  assert.equal(preHire.visible, false);
});

test('handoff text is exact, trimmed, unicode-safe, and bounded without submitting', () => {
  assert.equal(boundedAssistantHandoff('  send the notes  '), 'send the notes');
  assert.equal(Array.from(boundedAssistantHandoff('🦊'.repeat(500))).length, 400);
});

test('legacy handoff reads are bounded, unsent, and never consume storage', () => {
  const original = '🦊'.repeat(500);
  let removes = 0;
  const storage = {
    getItem: key => {
      assert.equal(key, LEGACY_ASSISTANT_HANDOFF_KEY);
      return original;
    },
    removeItem: () => {
      removes += 1;
    }
  };
  const recovered = readLegacyAssistantHandoff(storage);
  assert.equal(Array.from(recovered.text).length, 400);
  assert.equal(recovered.original, original);
  assert.equal(removes, 0);
  assert.deepEqual(
    readLegacyAssistantHandoff(storage),
    recovered,
    'reloads retain the offer until explicitly accepted or dismissed'
  );
  assert.equal(clearLegacyAssistantHandoff(storage, original), true);
  assert.equal(removes, 1);
});

test('legacy recovery handles disabled storage and does not delete a newer request', () => {
  const denied = {
    getItem() {
      throw new Error('denied');
    },
    removeItem() {
      throw new Error('denied');
    }
  };
  assert.equal(readLegacyAssistantHandoff(denied), null);
  assert.equal(clearLegacyAssistantHandoff(denied, 'old'), false);
  let removed = false;
  const replaced = {
    getItem: () => 'new',
    removeItem: () => {
      removed = true;
    }
  };
  assert.equal(clearLegacyAssistantHandoff(replaced, 'old'), false);
  assert.equal(removed, false);
});

test('malformed relationship state is unavailable, never a confirmed identity', () => {
  const view = personalAssistantPanelView({ state: 'unexpected', display_name: 'Unconfirmed' });
  assert.equal(view.known, false);
  assert.equal(view.visible, false);
  assert.equal(view.available, false);
  assert.equal(view.name, 'Personal assistant');
  assert.equal(
    personalAssistantPanelView({ state: ['active'], display_name: 'Unconfirmed' }).known,
    false
  );
});

test('assistant composer refuses empty, unavailable, pending, and double-click states', () => {
  assert.equal(canSubmitAssistantWork({ available: true, pending: false, text: 'help' }), true);
  assert.equal(canSubmitAssistantWork({ available: false, pending: false, text: 'help' }), false);
  assert.equal(canSubmitAssistantWork({ available: true, pending: true, text: 'help' }), false);
  assert.equal(canSubmitAssistantWork({ available: true, pending: false, text: '  ' }), false);
  // A reply still in flight blocks a second turn: it has no conversation to join yet.
  assert.equal(
    canSubmitAssistantWork({ available: true, pending: false, busy: true, text: 'help' }),
    false
  );
  assert.equal(
    canSubmitAssistantWork({ available: true, pending: false, busy: false, text: 'help' }),
    true
  );
});

test('an unsent message returns to the composer without overwriting newer typing', () => {
  assert.equal(restoredDraft('', 'make it warmer'), 'make it warmer');
  assert.equal(restoredDraft('   ', 'make it warmer'), 'make it warmer');
  assert.equal(restoredDraft('typed since', 'make it warmer'), 'typed since');
  assert.equal(restoredDraft('', '생일 축하해 🎂'), '생일 축하해 🎂');
  assert.equal(restoredDraft(null, null), '');
});

test('opening the drawer focuses the composer whenever the assistant can accept work', () => {
  for (const state of ['active', 'paused']) {
    assert.equal(assistantOpenFocusTarget(personalAssistantPanelView({ state })), 'composer');
  }
  // Not hired, HQ not built, repair needed, unknown: the composer is disabled,
  // so focus goes to the first control in the drawer instead.
  for (const state of [
    'needs_hire',
    'hiring',
    'needs_hq',
    'provisioning_hq',
    'repair_needed',
    'unavailable'
  ]) {
    assert.equal(
      assistantOpenFocusTarget(personalAssistantPanelView({ state })),
      'first-control',
      state
    );
  }
  assert.equal(assistantOpenFocusTarget(null), 'first-control');
});

test('"Explore a folder" is offered when the assistant can accept work, and waits its turn', () => {
  // Active or paused already means a Personal HQ exists.
  for (const state of ['active', 'paused']) {
    const { available } = personalAssistantPanelView({ state });
    assert.deepEqual(assistantChipView({ available, folderBusy: false }), {
      visible: true,
      disabled: false
    });
    // A folder is being chosen or explored: the chip stays, and cannot be pressed.
    assert.deepEqual(assistantChipView({ available, folderBusy: true }), {
      visible: true,
      disabled: true
    });
  }
  for (const state of ['needs_hire', 'needs_hq', 'provisioning_hq', 'repair_needed']) {
    const { available } = personalAssistantPanelView({ state });
    assert.equal(assistantChipView({ available }).visible, false, state);
  }
  assert.equal(assistantChipView().visible, false);
  // Off Home the chip goes to Home's flow, which the drawer there starts.
  assert.equal(EXPLORE_FOLDER_URL, '/?panel=today&folder=explore');
});

test('a page that is not Home says how much needs the user, in one line that goes there', () => {
  const items = count => Array.from({ length: count }, (_, i) => ({ kind: 'task', title: `${i}` }));
  const today = count => ({ state: 'active', needs_you: { items: items(count) } });

  assert.deepEqual(assistantNeedsLine(today(3)), { visible: true, text: '3 need you' });
  assert.deepEqual(assistantNeedsLine(today(12)), { visible: true, text: '12 need you' });
  assert.deepEqual(assistantNeedsLine(today(1)), { visible: true, text: '1 needs you' });
  // Nothing needs the user: no line at all.
  assert.deepEqual(assistantNeedsLine(today(0)), { visible: false, text: '' });
  assert.deepEqual(assistantNeedsLine({ state: 'paused' }), { visible: false, text: '' });

  // The number cannot be read. A missing line would read as "nothing needs
  // you", so the line stays and points at Home.
  const unknown = { visible: true, text: 'Open Home to see what needs you' };
  assert.deepEqual(
    assistantNeedsLine({
      state: 'active',
      needs_you: { health: { status: 'partial', reason: 'backup_source_unavailable' }, items: [] }
    }),
    unknown
  );
  assert.deepEqual(
    assistantNeedsLine({
      state: 'active',
      needs_you: { health: { status: 'partial' }, items: [{ kind: 'backup_observation' }] }
    }),
    { visible: true, text: '1 needs you' }
  );
  assert.deepEqual(assistantNeedsLine(null, { failed: true }), unknown);
  assert.deepEqual(assistantNeedsLine(today(2), { failed: true }), unknown);
  assert.deepEqual(assistantNeedsLine(null), unknown);
  assert.deepEqual(assistantNeedsLine({ state: 'unavailable' }), unknown);
  assert.deepEqual(
    assistantNeedsLine({
      state: 'partial',
      needs_you: { health: { status: 'unavailable' }, items: [] }
    }),
    unknown
  );
});

test('the needs-you line is rendered on every page but Home, and links to Home', () => {
  const drawer = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  assert.equal((drawer.match(/id="personalAssistantNeedsLine"/g) || []).length, 1);
  // Home renders its Today there instead: the line is the other branch.
  assert.match(
    drawer,
    /\{\{if eq \.CurrentPage "index"\}\}\s*\{\{template "personal-assistant-today\.tmpl" \.\}\}\s*\{\{else\}\}[\s\S]*?id="personalAssistantNeedsLine"[\s\S]*?\{\{end\}\}/
  );
  const link = drawer.match(/<a id="personalAssistantNeedsLine"[^>]*>/)[0];
  assert.ok(link.includes(`href="${NEEDS_YOU_URL}"`), link);
  assert.match(link, /\shidden>/, 'hidden until the number is known');
  assert.equal(NEEDS_YOU_URL, '/?panel=today');
});

test('Add folder sits inside the composer, on every page', () => {
  const drawer = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  const chips = drawer.indexOf('id="personalAssistantChips"');
  const form = drawer.indexOf('id="personalAssistantForm"');
  assert.ok(chips > form && form > 0);
  assert.ok(chips < drawer.indexOf('id="personalAssistantInput"'));
  // The attachment row remains outside the scrolling region.
  assert.ok(drawer.indexOf('id="personalAssistantPanelStatus"') < chips);
  assert.ok(drawer.indexOf('id="personalAssistantThread"') < chips);
  // Folder/link utilities and the secondary arrangement entry share the "+" menu.
  assert.equal(
    (
      drawer.match(/class="personal-assistant-panel__chip personal-assistant-panel__menu-item"/g) ||
      []
    ).length,
    4
  );
  assert.equal((drawer.match(/id="personalAssistantArrangeFolder"/g) || []).length, 1);
  assert.match(
    drawer,
    /id="personalAssistantExploreAttachedFolder"[^>]+hidden>[\s\S]{0,120}Tree \+ Chat/
  );
  const linkChip = drawer.indexOf('id="personalAssistantLinkChip"');
  assert.ok(linkChip > chips && linkChip < drawer.indexOf('id="personalAssistantInput"'));
  assert.match(drawer, /id="personalAssistantLinkChip"[^>]+hidden>[\s\S]{0,120}Add link/);
  assert.equal((drawer.match(/id="personalAssistantInput"/g) || []).length, 1);
  assert.equal((drawer.match(/id="personalAssistantForm"/g) || []).length, 1);
  assert.match(drawer, /id="personalAssistantFolderChip"[\s\S]{0,350}Add folder/);
  assert.match(drawer, /id="personalAssistantRemoveFolder" aria-label="Remove folder context"/);
  // Not inside a part of the drawer that only some pages render: the last
  // page condition before it has already ended.
  const before = drawer.slice(0, chips);
  const lastCondition = before.lastIndexOf('.CurrentPage "index"}}');
  assert.ok(lastCondition > 0);
  assert.match(before.slice(lastCondition), /\{\{end\}\}/);
});

test('the header line says when the next check-in is, in the wording Today used', () => {
  assert.deepEqual(
    assistantCheckInLine({ state: 'active', next_check_in: '2026-10-08T08:00:00Z' }),
    { text: 'Next check-in · ', time: '2026-10-08T08:00:00Z' }
  );
  assert.deepEqual(assistantCheckInLine({ state: 'active' }), {
    text: 'No check-in scheduled',
    time: ''
  });
  // Paused wins over a stored time: nothing is coming while paused.
  assert.deepEqual(
    assistantCheckInLine({ state: 'paused', next_check_in: '2026-10-08T08:00:00Z' }),
    { text: 'Check-ins paused', time: '' }
  );
  assert.deepEqual(assistantCheckInLine({ state: 'active', next_check_in: 'not a date' }), {
    text: 'Next check-in unavailable',
    time: ''
  });
  for (const state of ['partial', 'model_unavailable', 'healthy_empty']) {
    assert.equal(assistantCheckInLine({ state }).text, 'No check-in scheduled', state);
  }
});

test('the header line is the plain role until a check-in can be known', () => {
  for (const today of [
    null,
    undefined,
    {},
    { state: 'loading' },
    { state: 'unavailable' },
    { state: 'needs_hire' },
    { state: 'needs_hq' },
    { state: 'repair_needed', next_check_in: '2026-10-08T08:00:00Z' }
  ]) {
    assert.deepEqual(assistantCheckInLine(today), { text: 'Personal Assistant', time: '' });
  }
});

test('the More menu shows only links Today validated, and the interview only when offered', () => {
  const links = assistantMoreLinks({
    links: {
      personal_hq: '/workspaces/my-hq',
      working_agreement: '/?personal-assistant=working-agreement',
      memory: '/workspaces/my-hq#memory',
      advanced: '/agents'
    },
    interview_status: 'offered'
  });
  assert.deepEqual(links, {
    personal_hq: '/workspaces/my-hq',
    working_agreement: '/?personal-assistant=working-agreement',
    memory: '/workspaces/my-hq#memory',
    advanced: '/agents',
    interview: true
  });

  const hostile = assistantMoreLinks({
    links: { personal_hq: 'https://evil.example/', memory: '//evil.example', advanced: '' },
    interview_status: 'completed'
  });
  assert.deepEqual(hostile, {
    personal_hq: '',
    working_agreement: '',
    memory: '',
    advanced: '',
    interview: false
  });
  for (const status of ['available', 'offered', 'deferred']) {
    assert.equal(assistantMoreLinks({ interview_status: status }).interview, true, status);
  }
  assert.equal(assistantMoreLinks(null).interview, false);
});

test('safeTodayRoute accepts same-origin paths and refuses everything else', () => {
  assert.equal(safeTodayRoute('/workspaces/my-hq?station=daily-brief'), true);
  assert.equal(safeTodayRoute('/'), true);
  for (const route of [
    '',
    'workspaces/my-hq',
    '//evil.example',
    'https://evil.example/',
    '/a/../b',
    '/a\\b',
    'javascript:alert(1)'
  ]) {
    assert.equal(safeTodayRoute(route), false, route);
  }
});

test('Escape closes only an open drawer and focus returns only to a connected trigger', () => {
  assert.equal(assistantPanelShouldCloseOnKey('Escape', true), true);
  assert.equal(assistantPanelShouldCloseOnKey('Escape', true, true), false);
  assert.equal(assistantPanelShouldCloseOnKey('Escape', false), false);
  assert.equal(assistantPanelShouldCloseOnKey('Enter', true), false);

  let focused = false;
  const trigger = { focus: () => (focused = true) };
  assert.equal(restoreAssistantPanelFocus(trigger, { contains: value => value === trigger }), true);
  assert.equal(focused, true);
  assert.equal(restoreAssistantPanelFocus(trigger, { contains: () => false }), false);
  assert.equal(restoreAssistantPanelFocus(null, { contains: () => true }), false);
});

test('with a folder attached the placeholder says what an empty Send asks for', () => {
  const ready = {
    available: true,
    placeholder: 'Ask Atlas a question or describe what you want help with'
  };
  assert.equal(
    composerPlaceholder(ready, 'Propose workspaces for Albums'),
    'Propose workspaces for Albums'
  );
  assert.equal(composerPlaceholder(ready, 'Explore this folder'), 'Explore this folder');
  assert.equal(composerPlaceholder(ready, ''), ready.placeholder);
  // An assistant that cannot take work says why, folder or not.
  const blocked = {
    available: false,
    placeholder: 'Finish personal assistant setup before sending work'
  };
  assert.equal(composerPlaceholder(blocked, 'Explore this folder'), blocked.placeholder);
});

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value))
  };
}

const throwingStorage = {
  getItem() {
    throw new Error('SecurityError');
  },
  setItem() {
    throw new Error('QuotaExceededError');
  }
};

test('the sheet width range leaves the page its left margin (FR3)', () => {
  // min(180px, 20%) of the page and the 20px right gap stay outside the sheet.
  assert.deepEqual(drawerWidthBounds(1280), { min: 560, max: 960 });
  assert.deepEqual(drawerWidthBounds(1440), { min: 560, max: 960 });
  assert.deepEqual(drawerWidthBounds(1920), { min: 560, max: 960 });
  assert.deepEqual(drawerWidthBounds(900), { min: 560, max: 700 });
  assert.deepEqual(drawerWidthBounds(800), { min: 560, max: 620 });
  // A zoomed viewport narrower than the range: the bottom follows the top down.
  assert.deepEqual(drawerWidthBounds(390), { min: 292, max: 292 });
});

test('a remembered width is clamped for the viewport, never dropped (FR3)', () => {
  assert.equal(clampDrawerWidth(960, 1440), 960);
  assert.equal(clampDrawerWidth(960, 900), 700);
  assert.equal(clampDrawerWidth(400, 1440), 560);
  assert.equal(clampDrawerWidth(700.6, 1440), 701);
  assert.equal(clampDrawerWidth(Number.NaN, 1440), 640);
  assert.equal(clampDrawerWidth(undefined, 1920), 640);
});

test('Expand takes the widest sheet the page allows (FR5)', () => {
  assert.equal(expandedDrawerWidth(1280), 1080);
  assert.equal(1280 - 20 - expandedDrawerWidth(1280), 180);
  assert.equal(expandedDrawerWidth(1440), 1180);
  assert.equal(expandedDrawerWidth(1920), 1180);
  assert.ok(1440 - 20 - expandedDrawerWidth(1440) >= 180);
});

test('the saved width and Expand choice survive bad and missing storage (FR4)', () => {
  assert.deepEqual(
    readDrawerPrefs(memoryStorage({ [DRAWER_WIDTH_KEY]: '900', [DRAWER_EXPANDED_KEY]: '1' })),
    { width: 900, expanded: true }
  );
  // Above every cap is still a valid saved width; it is clamped where applied.
  assert.equal(readDrawerPrefs(memoryStorage({ [DRAWER_WIDTH_KEY]: '1400' })).width, 1400);
  for (const bad of ['abc', '-5', '12.5', '0', '', ' ', '9e3', 'null'])
    assert.equal(readDrawerPrefs(memoryStorage({ [DRAWER_WIDTH_KEY]: bad })).width, 640, bad);
  assert.equal(readDrawerPrefs(memoryStorage({ [DRAWER_EXPANDED_KEY]: 'true' })).expanded, false);
  assert.deepEqual(readDrawerPrefs(null), { width: 640, expanded: false });
  assert.deepEqual(readDrawerPrefs(throwingStorage), { width: 640, expanded: false });

  const store = memoryStorage();
  assert.equal(writeDrawerPrefs(store, { width: 700.4, expanded: false }), true);
  assert.equal(store.values.get(DRAWER_WIDTH_KEY), '700');
  assert.equal(store.values.get(DRAWER_EXPANDED_KEY), '0');
  // A drag end writes only the width; Expand writes only its choice.
  writeDrawerPrefs(store, { expanded: true });
  assert.equal(store.values.get(DRAWER_WIDTH_KEY), '700');
  assert.equal(store.values.get(DRAWER_EXPANDED_KEY), '1');
  assert.equal(writeDrawerPrefs(throwingStorage, { width: 700 }), false);
  assert.equal(writeDrawerPrefs(null, { width: 700 }), false);
});

test('the handle keys step by 16, 64 with Shift, and jump with Home and End (FR2)', () => {
  const at = { width: 640, min: 560, max: 960 };
  // Left moves the left edge outwards: wider.
  assert.equal(drawerWidthForKey('ArrowLeft', at), 656);
  assert.equal(drawerWidthForKey('ArrowRight', at), 624);
  assert.equal(drawerWidthForKey('ArrowLeft', { ...at, shift: true }), 704);
  assert.equal(drawerWidthForKey('ArrowRight', { ...at, shift: true }), 576);
  assert.equal(drawerWidthForKey('Home', at), 560);
  assert.equal(drawerWidthForKey('End', at), 960);
  assert.equal(drawerWidthForKey('ArrowLeft', { ...at, width: 950 }), 960);
  assert.equal(drawerWidthForKey('ArrowRight', { ...at, width: 570, shift: true }), 560);
  assert.equal(drawerWidthForKey('ArrowUp', at), null);
  assert.equal(drawerWidthForKey('Enter', at), null);
});

test('the sheet layout: width, handle and Expand per state (FR5, FR6, FR9)', () => {
  const prefs = { width: 900, expanded: false };
  const plain = drawerLayoutView({ viewportWidth: 1440, prefs });
  assert.equal(plain.sheet, true);
  assert.equal(plain.width, 900);
  assert.deepEqual(plain.bounds, { min: 560, max: 960 });
  assert.equal(plain.handleVisible, true);
  assert.equal(plain.handleInert, false);
  assert.equal(plain.expandVisible, true);
  assert.equal(plain.expanded, false);
  assert.equal(plain.expandLabel, 'Expand');

  const expanded = drawerLayoutView({ viewportWidth: 1280, prefs: { ...prefs, expanded: true } });
  assert.equal(expanded.width, 1080);
  assert.equal(expanded.handleWidth, 900);
  assert.equal(expanded.handleInert, true);
  assert.equal(expanded.expanded, true);
  assert.equal(expanded.expandLabel, 'Shrink');

  // Tree + Chat borrows the expanded width; the saved choice is untouched.
  const exploring = drawerLayoutView({ viewportWidth: 1440, prefs, exploring: true });
  assert.equal(exploring.width, 1180);
  assert.equal(exploring.handleInert, true);
  assert.equal(exploring.expandVisible, false);
  assert.equal(exploring.expanded, false);
  assert.deepEqual(prefs, { width: 900, expanded: false });

  // A 900px saved width on a 900px viewport is fitted, not discarded.
  assert.equal(drawerLayoutView({ viewportWidth: 900, prefs }).width, 700);

  // The phone sheet, or a zoom that reaches phone width: no handle, no Expand.
  for (const viewportWidth of [760, 390]) {
    const phone = drawerLayoutView({ viewportWidth, prefs });
    assert.equal(phone.sheet, false);
    assert.equal(phone.handleVisible, false);
    assert.equal(phone.expandVisible, false);
  }
});

test('narrow for this hire outranks Expand and Tree + Chat on the sheet and changes nothing off it (FR15)', () => {
  const prefs = { width: 640, expanded: true };
  const base = { viewportWidth: 1440, prefs };
  assert.equal(drawerLayoutView(base).width, 1180);
  assert.equal(drawerLayoutView(base).narrowed, false);

  // Narrow beats a saved Expand: the person's own handle width, the handle live,
  // and the button reads Expand so pressing it asks for the wide box.
  const narrow = drawerLayoutView({ ...base, hireNarrow: true });
  assert.equal(narrow.narrowed, true);
  assert.equal(narrow.width, 640);
  assert.equal(narrow.handleWidth, 640);
  assert.equal(narrow.handleInert, false);
  assert.equal(narrow.expanded, false);
  assert.equal(narrow.expandLabel, 'Expand');
  assert.equal(narrow.expandVisible, true);

  // It beats Tree + Chat too, which keeps Expand out of the way as before.
  const exploring = drawerLayoutView({
    viewportWidth: 1440,
    prefs: { width: 700, expanded: false },
    exploring: true,
    hireNarrow: true
  });
  assert.equal(exploring.width, 700);
  assert.equal(exploring.handleInert, false);
  assert.equal(exploring.expandVisible, false);

  // The saved choice is never touched, and without the flag nothing is different.
  assert.deepEqual(prefs, { width: 640, expanded: true });
  assert.deepEqual(drawerLayoutView({ ...base, hireNarrow: false }), drawerLayoutView(base));

  // The phone sheet, or a zoom that reaches phone width: identical to no flag.
  for (const viewportWidth of [760, 390]) {
    assert.deepEqual(
      drawerLayoutView({ viewportWidth, prefs, hireNarrow: true }),
      drawerLayoutView({ viewportWidth, prefs })
    );
  }
});

test('hireNarrowNext is the rulebook for narrowing after a hire and restoring once (FR15, FR22, FR23)', () => {
  const request = { type: 'request', workspaceID: 'ws-1', applicable: true, moves: true };
  const fresh = { workspaceID: 'ws-1', touched: false };
  const touched = { workspaceID: 'ws-1', touched: true };

  // A request narrows only when the desktop sheet is open and the width would move.
  assert.deepEqual(hireNarrowNext(null, request), { next: fresh, result: 'narrowed' });
  assert.deepEqual(hireNarrowNext(null, { ...request, applicable: false }), {
    next: null,
    result: 'skipped'
  });
  assert.deepEqual(hireNarrowNext(null, { ...request, moves: false }), {
    next: null,
    result: 'already'
  });
  assert.deepEqual(hireNarrowNext(touched, { ...request, applicable: false }), {
    next: touched,
    result: 'skipped'
  });
  // A second hire retargets the narrowing and keeps what the person already did.
  assert.deepEqual(hireNarrowNext(touched, { ...request, workspaceID: 'ws-2' }), {
    next: { workspaceID: 'ws-2', touched: true },
    result: 'already'
  });

  // The person's own changes: dragging or keying the handle marks it touched;
  // pressing Expand or closing the box ends the narrowing altogether.
  assert.deepEqual(hireNarrowNext(fresh, { type: 'touch' }).next, touched);
  assert.equal(hireNarrowNext(null, { type: 'touch' }).next, null);
  assert.equal(hireNarrowNext(touched, { type: 'expand' }).next, null);
  assert.equal(hireNarrowNext(fresh, { type: 'closed' }).next, null);

  // The restore: once, for that hire, and the person's width wins.
  const restore = id => ({ type: 'restore', workspaceID: id });
  assert.deepEqual(hireNarrowNext(fresh, restore('ws-1')), { next: null, result: 'restored' });
  assert.equal(hireNarrowNext(null, restore('ws-1')).result, 'none');
  const kept = hireNarrowNext(touched, restore('ws-1'));
  assert.deepEqual(kept, { next: { workspaceID: '', touched: true }, result: 'kept' });
  assert.equal(hireNarrowNext(kept.next, restore('ws-1')).result, 'none');
  assert.deepEqual(hireNarrowNext(fresh, restore('ws-2')), { next: fresh, result: 'none' });
  assert.equal(hireNarrowNext(fresh, restore('')).result, 'none');

  // Superseded: the earlier hire's restore does nothing, the later one restores.
  const retargeted = hireNarrowNext(fresh, { ...request, workspaceID: 'ws-2' }).next;
  assert.equal(hireNarrowNext(retargeted, restore('ws-1')).result, 'none');
  assert.equal(hireNarrowNext(retargeted, restore('ws-2')).result, 'restored');

  // Unknown events change nothing.
  assert.deepEqual(hireNarrowNext(fresh, { type: 'other' }), { next: fresh, result: '' });
});

test('the panel wires narrowing to the person’s own width changes and writes nothing to storage (FR23)', () => {
  const source = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  const body = name =>
    source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0] || '';
  // Neither entry point may touch storage: the narrowing is memory only.
  for (const name of ['narrowForHire', 'restoreHireWidth']) {
    assert.ok(body(name), `${name} exists`);
    assert.doesNotMatch(body(name), /writeDrawerPrefs|localStorage|setItem/, name);
  }
  // The layout reads it, and each of the person's width changes reports it.
  assert.match(source, /hireNarrow: state\.hireNarrow !== null/);
  assert.match(body('startDrawerResize'), /type: 'touch'/);
  assert.match(body('keyDrawerResize'), /type: 'touch'/);
  assert.match(body('toggleDrawerExpanded'), /type: 'expand'/);
  assert.match(source, /addEventListener\('personal-assistant:closed'[\s\S]{0,200}type: 'closed'/);
  // Pressing Expand while narrowed asks for the wide box whatever was saved.
  assert.match(body('toggleDrawerExpanded'), /state\.drawer\.expanded = true/);
  assert.match(source, /narrowForHire,\s*restoreHireWidth/);
});

test('the drawer carries the resize handle and the Expand toggle (FR2, FR5)', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  const handle = markup.match(/<div id="personalAssistantResize"[^>]*>/)?.[0] || '';
  for (const attribute of [
    'role="separator"',
    'aria-orientation="vertical"',
    'aria-label="Resize assistant"',
    'aria-valuemin="560"',
    'aria-valuemax="960"',
    'aria-valuenow="640"',
    'tabindex="0"'
  ])
    assert.ok(handle.includes(attribute), attribute);
  assert.match(handle, /\bhidden\b/);
  const expand = markup.match(/<button[^>]*id="personalAssistantExpand"[^>]*>/)?.[0] || '';
  assert.match(expand, /aria-pressed="false"/);
  assert.match(expand, /aria-label="Expand"/);
  assert.match(expand, /\bhidden\b/);
  // Expand sits in the header before More and Close.
  const header =
    markup.match(/<header class="personal-assistant-panel__header">[\s\S]*?<\/header>/)?.[0] || '';
  assert.ok(header.indexOf('personalAssistantExpand') > 0);
  assert.ok(header.indexOf('personalAssistantExpand') < header.indexOf('personalAssistantMore'));
  assert.ok(header.indexOf('personalAssistantMore') < header.indexOf('personalAssistantClose'));
});

test('the text box starts at two rows and grows to 160px (FR23)', () => {
  assert.equal(composerHeight(0), 56);
  assert.equal(composerHeight(40), 56);
  assert.equal(composerHeight(90.2), 91);
  assert.equal(composerHeight(160), 160);
  assert.equal(composerHeight(900), 160);
  assert.equal(composerHeight('x'), 56);
  const css = readFileSync(new URL('../../css/ori-guide.css', import.meta.url), 'utf8');
  const rule = css.match(/\n\.personal-assistant-panel__input \{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /min-height: 56px;/);
  assert.match(rule, /max-height: 160px;/);
  assert.match(rule, /field-sizing: content;/);
});

test('one attach row: the context, "+" and what is attached (FR18, FR19, FR22)', () => {
  const markup = readFileSync(
    new URL('../../../templates/components/ori-guide.tmpl', import.meta.url),
    'utf8'
  );
  const form = markup.match(/<form id="personalAssistantForm"[\s\S]*?<\/form>/)?.[0] || '';
  const row = form.indexOf('class="personal-assistant-panel__attach-row"');
  const context = form.indexOf('id="personalAssistantWorkspaceContext"');
  const plus = form.indexOf('id="personalAssistantAttachMenu"');
  assert.ok(row >= 0 && row < context && context < plus);
  // The context line is outside the chips, which only the hired assistant has.
  assert.ok(context < form.indexOf('id="personalAssistantChips"'));
  assert.match(form, /id="personalAssistantWorkspaceContext"[^>]*role="status" aria-live="polite"/);
  const button = form.match(/<button[^>]*id="personalAssistantAttachMenu"[^>]*>/)?.[0] || '';
  for (const attribute of [
    'aria-haspopup="menu"',
    'aria-expanded="false"',
    'aria-controls="personalAssistantAttachItems"',
    'aria-label="Attach"'
  ])
    assert.ok(button.includes(attribute), attribute);
  const menu =
    form.match(/<div id="personalAssistantAttachItems"[\s\S]*?\n {12}<\/div>/)?.[0] || '';
  assert.match(menu, /role="menu"/);
  for (const id of [
    'personalAssistantFolderChip',
    'personalAssistantLinkChip',
    'personalAssistantExploreAttachedFolder',
    'personalAssistantReviewFolderSetup'
  ])
    assert.match(menu, new RegExp(`id="${id}"[^>]*role="menuitem"[^>]*tabindex="-1"`), id);
  // The active chips stay in the row, after "+", outside the menu.
  for (const id of ['personalAssistantActiveFolder', 'personalAssistantActiveLink']) {
    assert.ok(form.indexOf(`id="${id}"`) > plus, id);
    assert.ok(!menu.includes(`id="${id}"`), id);
  }
  // The empty-Send hint is the link chip's description and tooltip.
  assert.match(
    form,
    /id="personalAssistantActiveLink"[^>]*title="Empty Send: “Tell me about this link”" aria-describedby="personalAssistantLinkSendHint"/
  );
  assert.match(form, /placeholder="Ask or describe what you want help with"/);
  // Watch Ori is a switch row in the "…" menu, with its hint as visible text.
  const more = markup.match(/<details id="personalAssistantMore"[\s\S]*?<\/details>/)?.[0] || '';
  assert.match(more, /id="personalAssistantWatchRow"[^>]*hidden/);
  assert.match(
    more,
    /id="personalAssistantWatch" role="switch" aria-describedby="personalAssistantWatchHint"/
  );
  assert.match(
    more,
    /<p id="personalAssistantWatchHint" class="personal-assistant-panel__switch-hint">/
  );
  assert.ok(!form.includes('personalAssistantWatch'));
});

// A small stand-in for the DOM a menu needs: elements with attributes,
// listeners, focus and rendering, inside one menu container.
function fakeMenu(names) {
  const doc = { activeElement: null, listeners: {} };
  doc.addEventListener = (type, fn) => (doc.listeners[type] ||= []).push(fn);
  const element = name => {
    const listeners = {};
    const el = {
      name,
      hidden: false,
      disabled: false,
      tabIndex: 0,
      attributes: {},
      setAttribute(key, value) {
        this.attributes[key] = String(value);
      },
      getAttribute(key) {
        return key in this.attributes ? this.attributes[key] : null;
      },
      removeAttribute(key) {
        delete this.attributes[key];
        if (key === 'tabindex') this.tabIndex = 0;
      },
      addEventListener(type, fn) {
        (listeners[type] ||= []).push(fn);
      },
      fire(type, extra = {}) {
        const event = {
          type,
          target: el,
          key: '',
          stopped: false,
          prevented: false,
          preventDefault() {
            this.prevented = true;
          },
          stopPropagation() {
            this.stopped = true;
          },
          ...extra
        };
        for (const fn of listeners[type] || []) fn(event);
        return event;
      },
      focus() {
        doc.activeElement = el;
      },
      contains: node => node === el,
      closest: () => null
    };
    return el;
  };
  const button = element('button');
  const menu = element('menu');
  menu.hidden = true;
  const items = names.map(element);
  menu.children = [...items];
  menu.contains = node => node === menu || menu.children.includes(node);
  menu.querySelectorAll = () =>
    menu.children.filter(item => item.getAttribute('role') === 'menuitem');
  for (const item of items) {
    item.getClientRects = () => (!item.hidden && !menu.hidden && menu.contains(item) ? [{}] : []);
    item.closest = () => (item.getAttribute('role') === 'menuitem' ? item : null);
    // A click runs the item's own handler, then bubbles to the menu.
    item.click = () => {
      item.fire('click');
      menu.fire('click', { target: item });
    };
  }
  return { doc, button, menu, items };
}

test('the attach and conversation menus follow the recipient menu keys (FR24)', () => {
  const { doc, button, menu, items } = fakeMenu(['folder', 'link', 'tree', 'review']);
  const [folder, link, tree, review] = items;
  link.disabled = true;
  tree.hidden = true;
  const controller = createActionMenu({ button, menu, doc, items });
  // Every item is a menu item reached by arrows, not by Tab.
  assert.ok(items.every(item => item.getAttribute('role') === 'menuitem' && item.tabIndex === -1));

  button.fire('click');
  assert.equal(controller.isOpen(), true);
  assert.equal(menu.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, folder);
  // Disabled and hidden items are skipped, and the arrows wrap.
  assert.deepEqual(menuItemsIn(menu), [folder, review]);
  menu.fire('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement, review);
  menu.fire('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement, folder);
  menu.fire('keydown', { key: 'End' });
  assert.equal(doc.activeElement, review);

  // Escape closes only the menu and returns focus to "+".
  const escape = menu.fire('keydown', { key: 'Escape' });
  assert.equal(escape.stopped, true);
  assert.equal(controller.isOpen(), false);
  assert.equal(menu.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, button);

  // A module returning focus to an item of the closed menu reaches "+".
  doc.activeElement = null;
  folder.focus();
  assert.equal(doc.activeElement, button);

  // Choosing runs the item's own handler; focus it moved elsewhere stays there.
  const chooser = { name: 'chooser' };
  let chosen = 0;
  folder.addEventListener('click', () => {
    chosen += 1;
    doc.activeElement = chooser;
  });
  button.fire('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement, folder);
  menu.fire('keydown', { key: 'Enter' });
  assert.equal(chosen, 1);
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, chooser);

  // A handler that keeps focus on its item hands it back to "+" as it closes.
  review.addEventListener('click', () => review.focus());
  button.fire('click');
  review.click();
  assert.equal(doc.activeElement, button);

  // A click outside closes it.
  button.fire('click');
  for (const fn of doc.listeners.click) fn({ target: { name: 'page' } });
  assert.equal(controller.isOpen(), false);

  // A control a module moves out of the menu is no longer a menu item.
  menu.children = menu.children.filter(item => item !== review);
  button.fire('click');
  assert.equal(review.getAttribute('role'), null);
  assert.equal(review.tabIndex, 0);
  assert.deepEqual(menuItemsIn(menu), [folder]);
  // And it focuses as itself out there.
  review.focus();
  assert.equal(doc.activeElement, review);
});

test('a non-interactive menu row is reached but never chosen', () => {
  const { doc, button, menu, items } = fakeMenu(['new', 'checkin']);
  const [fresh, checkIn] = items;
  checkIn.setAttribute('aria-disabled', 'true');
  let chosen = 0;
  checkIn.addEventListener('click', () => (chosen += 1));
  const controller = createActionMenu({ button, menu, doc, items });
  // ArrowUp on "+" opens at the last row.
  button.fire('keydown', { key: 'ArrowUp' });
  assert.equal(doc.activeElement, checkIn);
  menu.fire('keydown', { key: 'Enter' });
  assert.equal(chosen, 0);
  assert.equal(controller.isOpen(), true);
  // Opening puts focus on the first row that can be chosen.
  menu.fire('keydown', { key: 'Escape' });
  button.fire('click');
  assert.equal(doc.activeElement, fresh);
});

test('a Notes handoff to the assistant uses the guarded switch and says how to retry', () => {
  assert.equal(
    personalHandoffStatus(
      'Wait for Mira to reply before switching. Your message is kept.',
      'Then open Notes again.'
    ),
    'Wait for Mira to reply before switching. Your message is kept. Then open Notes again.'
  );
  assert.equal(personalHandoffStatus('Busy.', ''), 'Busy.');
  const source = readFileSync(new URL('./personal-assistant-panel.js', import.meta.url), 'utf8');
  const body = source.slice(
    source.indexOf('function choosePersonal('),
    source.indexOf('/** New, with the entry agent selected')
  );
  // It goes through chooseRecipient (switch lock, resetConversation, review
  // close), never the controller's unguarded pick.
  assert.match(body, /chooseRecipient\(RECIPIENT_PERSONAL\)/);
  assert.doesNotMatch(body, /\.pick\(/);
  assert.match(source, /\n {2}choosePersonal,\n/);
});

test('Ask manager reveals the drawer only after the exact recipient switch succeeds', () => {
  const lead = { kind: 'workspace_entry', workspaceId: 'home', name: 'Pia', available: true };
  const state = { current: { kind: 'personal' }, options: [lead] };
  let shown = 0;
  const handoff = choose =>
    managerHandoff(
      'home',
      'Pia',
      () => state,
      choose,
      () => {
        shown++;
        return true;
      }
    );
  assert.equal(
    handoff(() => false),
    false,
    'pending personal review'
  );
  assert.equal(
    handoff(() => true),
    false,
    'switch failed to select the lead'
  );
  assert.equal(shown, 0);
  assert.equal(
    handoff(kind => {
      assert.equal(kind, lead.kind);
      state.current = lead;
      return true;
    }),
    true
  );
  assert.equal(
    handoff(() => assert.fail('already selected')),
    true
  );
  assert.equal(shown, 2);
});

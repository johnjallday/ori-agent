import { button, node, notifyScanStarted, onAwayChange } from './away-file.js';
import { coverage } from './away-report.js';
import { scanRequest } from './file-scanner.js';
import { matchDetail } from './scan-matches.js';
import { selectableMatches, showDelivery } from './chat-scan-delivery.js';
import { scanChoices } from './file-scan-choices.js';
import { questionEditor } from './scan-question.js';

async function post(data) {
  const response = await fetch('/api/heading-out/chat-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(data)
  });
  if (!response.ok) throw new Error('Scan request unavailable');
  return response.json();
}

export function belongs(row, card) {
  const data = row?.dataset;
  if (!data || !card?.message || !card.conversation) return false;
  return card.manager
    ? data.leadMessageId === card.message && data.leadSessionId === card.conversation
    : data.messageId === card.message && data.conversationId === card.conversation;
}

// A delayed answer can belong to a drawer the owner has already left. A
// transcript row is only an anchor; authority stays with the live server turn.
function attach(row, card) {
  if (!belongs(row, card) || row.querySelector('.chat-scan-card')) return;
  const { conversation, message, recipient, manager } = card;
  const host = node('section');
  host.className = 'chat-scan-card';
  row.append(host);
  const current = () => {
    const picker = window.PersonalAssistantRecipient;
    return (
      host.isConnected &&
      belongs(row, card) &&
      (manager
        ? picker?.current()?.kind === 'workspace_entry' && picker.sessionId() === conversation
        : picker?.current()?.kind === 'personal' &&
          window.PersonalAssistantConversation?.currentId() === conversation)
    );
  };
  const request = async (action, fields = {}) => {
    if (!current()) throw new Error('Conversation changed');
    const result = await post({ action, conversation, message, ...fields });
    if (!current()) throw new Error('Conversation changed');
    return result;
  };
  const unavailable = () =>
    host.replaceChildren(
      node('small', 'Request unavailable. Check the conversation and folder access.')
    );
  async function decline() {
    try {
      await request('decline');
      host.replaceChildren(node('small', 'Declined · Nothing scanned'));
    } catch {
      unavailable();
    }
  }
  function started(shared = false) {
    card.started = true;
    card.shared = shared;
    host.replaceChildren(
      node('strong', recipient),
      button('Open Discovery Report', () => review(), true)
    );
    if (shared) host.append(button('View shared findings', () => review(true)));
  }
  function review(inbox = false) {
    const dialog = node('dialog');
    dialog.className = 'away-explorer file-scanner';
    dialog.setAttribute('aria-label', 'Private scan request');
    const head = node('header');
    const close = () => dialog.close();
    head.append(node('small', `Requested by ${recipient}`), button('Close', close));
    const body = node('div');
    body.append(node('p', 'Checking access…'));
    dialog.append(head, body);
    document.body.append(dialog);
    let sequence = 0;
    let timer;
    let offset = 0;
    let refreshing;
    const report = (page = offset) => {
      offset = page;
      return load('report', { offset });
    };
    const invalidate = () => {
      if (!dialog.open || !refreshing) return;
      if (document.hidden) {
        clearTimeout(timer);
        sequence++;
        body.replaceChildren();
      } else refreshing();
    };
    const unsubscribe = onAwayChange(invalidate);
    window.addEventListener('focus', invalidate);
    document.addEventListener('visibilitychange', invalidate);
    const observer = new MutationObserver(() => {
      if (!current()) close();
    });
    observer.observe(document.getElementById('homeAssistantConversation'), {
      childList: true,
      subtree: true
    });
    dialog.onclose = () => {
      observer.disconnect();
      clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('focus', invalidate);
      document.removeEventListener('visibilitychange', invalidate);
      dialog.remove();
    };
    dialog.showModal();
    if (inbox === true) void load('inbox');
    else if (card.started) void report();
    else void load('options');

    function options({ question, view, approval }) {
      body.replaceChildren(node('h2', 'Private scan · On this Mac'));
      if (!approval) {
        body.append(
          node(
            'p',
            'Another review is active or paused. Finish it in Files or Heading out before starting this scan.'
          ),
          button('Check again', () => load('options'))
        );
        return;
      }
      const confirm = questionEditor(body, question);
      const choices = node('div');
      body.append(
        choices,
        button('Decline', () => {
          close();
          void decline();
        })
      );
      scanChoices(
        choices,
        view,
        folders =>
          confirm(criteria => {
            const { selected } = scanRequest(undefined, folders, criteria);
            void load('start', { approval, selected, criteria });
          }),
        close
      );
    }

    async function load(action, fields = {}) {
      const id = ++sequence;
      clearTimeout(timer);
      refreshing =
        action === 'inspect'
          ? () => load(action, fields)
          : action === 'report'
            ? () => report()
            : null;
      body.replaceChildren(
        node('p', action === 'send' ? 'Asking for one summary…' : 'Checking scan…')
      );
      dialog.scrollTop = 0;
      try {
        const result = await request(action, fields);
        if (action === 'start') {
          started();
          notifyScanStarted();
        }
        if (result.shared && !card.shared) started(true);
        if (!dialog.open || id !== sequence) return;
        if (action === 'options') return options(result);
        if (action === 'private' || action === 'local') return report();
        if (result.delivery) {
          refreshing = result.shared ? () => load('inbox') : () => report();
          if (document.hidden) return;
          showDelivery(body, result, load, report);
          return;
        }
        const { question, view } = result;
        if (action === 'inspect') {
          matchDetail(body, view, () => report());
          body.prepend(node('strong', question));
          if (!result.shared)
            body.append(
              button(
                'Preview sharing',
                () => load('preview', { citations: [fields.citation] }),
                true
              )
            );
          return;
        }
        refreshing = () => report();
        if (!view.matches) {
          body.replaceChildren(
            node('h2', view.state === 'paused' ? 'Scan paused' : 'Scanning files'),
            node('strong', question),
            node('p', view.reason),
            coverage(view.folders, true),
            node('p', 'Manage this scan in Files → Scan files. Close to keep it running.')
          );
          timer = setTimeout(() => report(), 1000);
          return;
        }
        body.replaceChildren(
          node('h2', 'Discovery Report'),
          node('strong', question),
          node(
            'p',
            view.references.incomplete
              ? 'Incomplete coverage · Only checked files are represented.'
              : 'Coverage complete · Only current matches are shown.'
          ),
          node(
            'p',
            'These are candidates. A term match or modification date does not verify an expiry. Check the date in a cited passage.'
          ),
          selectableMatches(view, result.shared, load, report),
          coverage(view.folders, true),
          button('Refresh report', () => report())
        );
      } catch {
        if (!dialog.open || id !== sequence) return;
        body.replaceChildren(
          node(
            'p',
            action === 'provider-preview'
              ? 'No eligible provider or the evidence changed. Nothing sent.'
              : 'Request, review or access changed. No current evidence to show.'
          ),
          button('Check again', () => (card.started ? report() : load('options')))
        );
      }
    }
  }
  if (card.started) return started(card.shared);
  host.append(
    node('strong', recipient),
    button('Review private scan', review, true),
    button('Decline', decline)
  );
}

async function restore(conversation) {
  try {
    const { cards } = await post({ action: 'list', conversation });
    if (!cards?.length) return;
    const rows = document.querySelectorAll(
      '#homeAssistantConversation [data-message-id], #homeAssistantConversation [data-lead-message-id]'
    );
    for (const card of cards)
      attach(
        Array.from(rows).find(row => belongs(row, card)),
        card
      );
  } catch {
    /* No live requests. Never infer them from history. */
  }
}

if (typeof window !== 'undefined') window.OriChatScan = { attach, restore };

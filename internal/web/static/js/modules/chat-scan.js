import { button, node } from './away-file.js';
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
  function review() {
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
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    request('options')
      .then(({ question, view }) => {
        if (!dialog.open) return;
        body.replaceChildren(node('h2', 'Private scan · On this Mac'));
        questionEditor(body, question);
        const choices = node('div');
        body.append(
          choices,
          button('Decline', () => {
            close();
            void decline();
          })
        );
        scanChoices(choices, view, null, close);
      })
      .catch(() => {
        close();
        unavailable();
      });
  }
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

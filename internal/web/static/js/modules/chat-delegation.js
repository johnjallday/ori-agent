// The Manager drawer may replace the just-rendered row with the stored one.
// Move the same controls (including any unsent edits), never replay a request.
let active;
export function restoreOffer(row) {
  if (
    active &&
    row.dataset.leadMessageId === active.message &&
    row.dataset.leadSessionId === active.conversation
  )
    row.firstElementChild?.append(active.host);
}

// A suggestion is local UI on a saved turn, never an implicit Start.
export function offerWork(row, offer, origin) {
  if (!row || !offer || offer.clarify || !origin.message || !origin.conversation) return;
  const bubble = row.firstElementChild;
  if (!bubble || bubble.querySelector('.chat-delegation')) return;
  const host = document.createElement('div');
  host.className = 'chat-delegation';
  active?.host.remove();
  active = { ...origin, host };
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'modern-btn modern-btn-primary';
  open.textContent = offer.cadence ? 'Review schedule' : 'Work in background';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'modern-btn modern-btn-secondary';
  dismiss.textContent = 'Keep chatting';
  dismiss.onclick = () => {
    active = null;
    host.remove();
    document.getElementById('personalAssistantInput')?.focus();
  };
  open.onclick = () => {
    const question = document.createElement('p');
    question.textContent = 'Which workspace and agent should handle this?';
    host.replaceChildren(question, dismiss);
    dismiss.focus();
  };
  host.append(open, dismiss);
  bubble.append(host);
}

if (typeof window !== 'undefined') window.OriChatDelegation = { offerWork, restoreOffer };

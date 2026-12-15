// The same report can be read in the conversation or in the page host when
// there is no saved message. Do not receipt a click, a hidden card, the
// preceding progress receipt, or another workspace's ticket.
export function watchDocumentsReport(doc, workspace, ticket, shown, { mapReport = false } = {}) {
  if (!doc || !ticket || !globalThis.IntersectionObserver) return;
  // Existing folder hires also render the complete report inside the map
  // balloon. Count the visible report card, never its folded summary.
  const roots = [
    'homeAssistantConversation',
    'workspaceFolderAgentReport',
    'workspaceDocumentsLook',
    ...(mapReport ? ['workspaceCommandView'] : [])
  ]
    .map(id => doc.getElementById(id))
    .filter(Boolean);
  const cards = new Set();
  const stop = () => {
    visibility.disconnect();
    mutations.disconnect();
    doc.removeEventListener('visibilitychange', refresh);
    doc.removeEventListener('close', refresh, true);
  };
  const visibility = new IntersectionObserver(entries => {
    if (doc.visibilityState !== 'visible') return;
    for (const { target, intersectionRect: rect } of entries) {
      if (!cards.has(target) || !target.isConnected || rect.width <= 0 || rect.height <= 0)
        continue;
      // Intersection alone also counts a card covered by a sheet or drawer.
      if (
        !target.contains(
          doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        )
      )
        continue;
      stop();
      shown();
      return;
    }
  });
  const sync = () => {
    const live = new Set(
      roots
        .flatMap(root => Array.from(root.querySelectorAll('[data-folder-agent-card="reported"]')))
        .filter(
          card => card.dataset.workspaceId === workspace && card.dataset.lookTicket === ticket
        )
    );
    for (const card of cards)
      if (!live.has(card)) {
        visibility.unobserve(card);
        cards.delete(card);
      }
    for (const card of live)
      if (!cards.has(card)) {
        cards.add(card);
        visibility.observe(card);
      }
  };
  function refresh() {
    visibility.disconnect();
    cards.clear();
    sync();
  }
  const mutations = new MutationObserver(sync);
  for (const root of roots) mutations.observe(root, { childList: true, subtree: true });
  doc.addEventListener('visibilitychange', refresh);
  doc.addEventListener('close', refresh, true);
  sync();
  return stop;
}

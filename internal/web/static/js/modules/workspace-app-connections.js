// Private Overview only. No browser storage, provider links, assistant
// messages or requests on render. The host cannot read controls in this frame.
export function connectionPanel(ui, state, proof) {
  const { el, note, button, request } = ui;
  const panel = el('div', null, 'source-connections');
  const history = (state.records || [])
    .flatMap(r => r.history || [])
    .sort((a, b) => b.when.localeCompare(a.when))[0];
  panel.append(
    el('strong', 'Workspace owner only · Read-only sources'),
    note(
      `Local ${state.active.statements ? 'PDF or CSV' : 'CSV'} · Review selected rows before saving. Authenticated browsing is off.`
    ),
    note(
      history
        ? `Latest import · ${history.source} · ${new Date(history.when).toLocaleString()}`
        : 'No imports yet.'
    )
  );
  if (!state.active.statements) return panel;
  panel.append(
    el('h3', 'SimpleFIN Bridge'),
    note(
      'Optional · USD balances and transactions on request. No automatic sync or payments. Disconnect here to stop local reads. Revoke the grant separately at Bridge.'
    )
  );
  if (!proof || !state.setup?.accounts?.length) {
    panel.append(note('Configure accounts in private workspace setup on Overview to connect.'));
    return panel;
  }
  const body = el('div');
  const load = (mode, connection = {}) => request('connection', { mode, connection });
  function show(data) {
    body.replaceChildren(note(data.status || 'Not connected · No reads yet.'));
    for (const a of data.accounts || []) {
      const account = state.setup.accounts.find(item => item.id === a.parent);
      body.append(
        el('strong', `${a.name} → ${account?.name}`),
        note(
          a.last_good
            ? `Last successful refresh · ${new Date(a.last_good).toLocaleString()}`
            : 'No successful refresh yet.'
        )
      );
      if (a.gap) body.append(note(a.gap));
    }
  }
  panel.append(
    button('Manage connections', async () => show(await load('status'))),
    body
  );
  return panel;
}

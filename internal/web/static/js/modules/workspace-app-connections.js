// Private Overview only. No browser storage, provider links, assistant
// messages or requests on render. The host cannot read controls in this frame.
export function connectionPanel(ui, state, proof) {
  const { el, note, row, field, input, select, button, request } = ui;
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
  function setup(data) {
    const token = input('', 'password');
    token.autocomplete = 'new-password';
    token.maxLength = 4096;
    token.spellcheck = false;
    body.replaceChildren(
      el('h3', 'Connect through SimpleFIN Bridge'),
      el(
        'p',
        'Bridge is a third party. It receives financial data from your institutions and shares balances and transactions with Ori. A subscription is required: $1.50/month or $15/year plus tax. Check current pricing and institution support at bridge.simplefin.org.'
      ),
      note(
        'History varies. Up to 90 days per read, pending charges when available. Bridge expects at most 24 reads per day. Overuse can disable a grant.'
      ),
      note(
        'Create a setup token at bridge.simplefin.org/simplefin/create. Bridge may authorize more accounts than you select here. Ori requests the account list and balances once for setup, keeps only your choices and encrypts access in this Vault.'
      ),
      el('strong', 'Never enter a bank password or verification code.'),
      field('One-use Bridge setup token', token),
      row(
        button(
          'Inspect accounts',
          async () => {
            const value = token.value;
            token.value = '';
            const list = await load('discover', { receipt: data.receipt, token: value });
            mapAccounts(list);
          },
          true
        ),
        button('Cancel', () => {
          token.value = '';
          show(data);
        })
      )
    );
    token.focus();
  }
  function mapAccounts(data) {
    const choices = [
      ['', 'Do not connect'],
      ...state.setup.accounts.map(a => [a.id, `${a.name} · ${a.kind}`])
    ];
    const destinations = [];
    body.replaceChildren(
      el('h3', 'Choose accounts'),
      note(
        'One shared Bridge grant · Match each USD account to a different local account. No matches are assumed. This review expires in ten minutes.'
      )
    );
    for (const item of data.options) {
      const control = select(choices);
      destinations.push(control);
      if (item.problem) body.append(note(`${item.name} · ${item.problem}`));
      else body.append(field(`${item.name} · USD →`, control));
    }
    const review = { receipt: data.receipt, review: data.review };
    body.append(
      row(
        button(
          'Connect selected',
          async () =>
            show(await load('bind', { ...review, parents: destinations.map(d => d.value) })),
          true
        ),
        button('Cancel setup', async () => {
          show(await load('cancel-setup', review));
          body.append(note('Nothing connected. Disable the unused grant at Bridge.'));
        })
      ),
      note('Cancelling here does not revoke access at Bridge.')
    );
  }
  function show(data) {
    body.replaceChildren(note(data.status || 'Not connected · No reads yet.'));
    if (data.simulated) body.append(el('strong', 'Fictional Bridge · offline demo'));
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
    if (data.status !== 'Connected')
      body.append(button(data.status ? 'Reconnect' : 'Set up Bridge', () => setup(data), true));
  }
  panel.append(
    button('Manage connections', async () => show(await load('status'))),
    body
  );
  return panel;
}

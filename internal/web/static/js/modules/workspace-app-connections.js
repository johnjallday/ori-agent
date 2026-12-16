// Private Overview only. No browser storage, provider links, assistant
// messages or requests on render. The host cannot read controls in this frame.
import { revealPrivate } from './workspace-app-private.js';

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
            const value = token.value.trim();
            token.value = '';
            let claim;
            try {
              claim = atob(value);
            } catch {
              claim = '';
            }
            if (
              !/^https:\/\/(?:beta-)?bridge\.simplefin\.org\/simplefin\/claim\/[A-Za-z0-9_=-]+$/.test(
                claim
              )
            )
              throw Error('Enter only a Bridge setup token. Nothing was sent.');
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
  function preview(data) {
    show(data);
    const rows = data.rows || [];
    const sheet = el('div');
    sheet.className = 'feed-review';
    body.append(sheet);
    sheet.append(
      el('h3', 'Bridge preview · nothing imported'),
      note(
        'Last 90 days requested · Dates in UTC. History may have gaps. Current balances never establish statement amounts, due dates, coverage or payment. Review expires in ten minutes.'
      )
    );
    if (!rows.length) {
      sheet.append(note('No transactions available for review.'));
      revealPrivate(body, ui.report);
      return;
    }
    const list = el('div', null, 'file-rows');
    const choices = [];
    rows.forEach((item, index) => {
      const a = state.setup.accounts.find(a => a.id === item.parent);
      const from = data.accounts.find(b => b.parent === item.parent);
      const c = item.charge;
      const line = el('div', null, 'feed-row');
      list.append(line);
      line.append(
        note(`${from.name} → ${a.name} · ${item.label}`),
        el(
          'strong',
          `${c.merchant} · $${(c.cents / 100).toFixed(2)} · ${c.date} · ${c.pending ? 'Pending' : 'Posted'}`
        )
      );
      if (item.skip) return;
      const include = input('', 'checkbox');
      const month = input('', 'month');
      const matches = item.matches || [];
      const match = select(
        [
          ['', 'Choose a match'],
          ['new', 'Distinct purchase'],
          ...matches.map((m, i) => [String(i), m.label])
        ],
        item.known ? '0' : matches.length || item.similar ? '' : 'new'
      );
      const controls = el('div', null, 'grid');
      controls.append(field(`Include ${c.merchant}`, include));
      if (item.known) line.append(note(matches[0].label));
      else if (matches.length || item.similar) controls.append(field('Resolve duplicate', match));
      const update = () => {
        month.disabled = match.value !== 'new';
        month.value = month.disabled ? matches[match.value]?.period || '' : '';
      };
      match.onchange = update;
      update();
      controls.append(field('Statement month', month));
      line.append(controls);
      choices.push(() =>
        include.checked ? { row: index, period: month.value, match: match.value } : null
      );
    });
    const review = { receipt: data.receipt, review: data.review };
    const decline = button('Decline preview', async () => {
      show(await load('decline', review));
      body.append(note('Preview discarded. No purchases imported.'));
    });
    const actions = row();
    const check = button(
      'Review selected purchases',
      async () => {
        const connection = { ...review, choices: choices.map(get => get()).filter(Boolean) };
        const checked = await load('check-feed', connection);
        const lines = el('div', null, 'file-rows');
        for (const text of checked.changes) lines.append(el('p', text));
        sheet.replaceChildren(
          el('h3', 'Confirm selected purchases'),
          note(
            'A new statement month creates an incomplete local record. No statement or payment amounts change.'
          ),
          lines,
          row(
            button(
              'Import reviewed purchases',
              () =>
                ui.change('connection', {
                  mode: 'import-feed',
                  connection,
                  review: checked.review
                }),
              true
            ),
            button('Edit selection', edit),
            decline
          )
        );
        revealPrivate(sheet, ui.report);
      },
      true
    );
    const intro = Array.from(sheet.children);
    function edit() {
      actions.replaceChildren(...(choices.length ? [check] : []), decline);
      sheet.replaceChildren(...intro, list, actions);
    }
    edit();
    revealPrivate(sheet, ui.report);
  }
  async function removal(data) {
    const { review, changes } = await load('review-removal', { receipt: data.receipt });
    const connection = { receipt: data.receipt, review };
    body.replaceChildren(
      el('h3', 'Remove saved Bridge data?'),
      note(
        'This removes Bridge-only purchases, their corrections and links, plus Bridge match history. Statements, manual entries, file-backed purchases and saved preferences stay. This cannot be undone.'
      )
    );
    for (const line of changes || []) body.append(el('p', line));
    if (changes?.length)
      body.append(
        button('Confirm removal', () =>
          ui.change('connection', { mode: 'remove-feed', connection })
        )
      );
    else body.append(note('No saved Bridge purchases or matches.'));
    body.append(
      button('Cancel removal', async () => show(await load('cancel-removal', connection)))
    );
    revealPrivate(body, ui.report);
  }
  function disconnect(data) {
    body.replaceChildren(
      el('h3', 'Disconnect this grant?'),
      note(
        'Forget all connected accounts, current feed balances and access in this Vault. Saved purchases and statements stay. To revoke at the provider, disable the app grant at bridge.simplefin.org.'
      ),
      row(
        button('Disconnect locally', async () =>
          show(await load('disconnect', { receipt: data.receipt }))
        ),
        button('Keep connection', () => show(data))
      )
    );
    revealPrivate(body, ui.report);
  }
  function show(data, intent = '') {
    body.replaceChildren(note(data.status || 'Not connected · No reads yet.'));
    if (intent === 'refresh' && data.status === 'Connected')
      body.append(
        el('strong', 'Update my accounts'),
        note(
          'Choose Refresh selected accounts below to read once. Nothing imports without your approval.'
        )
      );
    if (intent === 'history') body.append(el('strong', 'Last refreshed · local time'));
    if (intent === 'attention') body.append(el('strong', 'Accounts needing attention'));
    let affected = 0;
    if (data.simulated) body.append(el('strong', 'Fictional Bridge · offline demo'));
    for (const a of data.accounts || []) {
      const account = state.setup.accounts.find(item => item.id === a.parent);
      const stale = a.last_good && Date.now() - Date.parse(a.last_good) > 86400000;
      if (intent === 'attention' && !a.gap && a.last_good && !stale) continue;
      affected++;
      const item = el('div', null, 'feed-health');
      body.append(item);
      item.append(
        el('strong', `${a.name} → ${account?.name}`),
        note(
          a.last_good
            ? `Last successful refresh · ${new Date(a.last_good).toLocaleString()}`
            : 'No successful refresh yet.'
        )
      );
      if (stale) item.append(note('Older than one day. Check for newer information.'));
      if (a.balance)
        item.append(
          note(
            `Feed balance · USD ${a.balance} as of ${new Date(a.as_of * 1000).toLocaleString()} · Not a statement balance`
          )
        );
      if (a.gap) item.append(el('strong', 'Coverage gap · ' + a.gap));
    }
    if (intent === 'attention' && !affected) body.append(note('No connected accounts flagged.'));
    if (data.attempts?.length)
      body.append(
        note(
          `Last read attempt · ${new Date(data.attempts.at(-1)).toLocaleString()} · ${data.attempts.length} recent requests`
        )
      );
    if (data.status === 'Connected')
      body.append(
        button(
          'Refresh selected accounts',
          async () => preview(await load('refresh', { receipt: data.receipt })),
          true
        )
      );
    if (data.status !== 'Connected')
      body.append(button(data.status ? 'Reconnect' : 'Set up Bridge', () => setup(data), true));
    if (data.accounts?.length) body.append(button('Disconnect', () => disconnect(data)));
    if (data.status === 'Disconnected locally')
      body.append(button('Review saved data removal', () => removal(data)));
  }
  panel.manage = async intent => {
    show(await load('status'), intent);
    revealPrivate(body, ui.report);
  };
  panel.append(
    button('Manage connections', () => panel.manage()),
    body
  );
  return panel;
}

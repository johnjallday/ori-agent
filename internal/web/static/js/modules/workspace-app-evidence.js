// Trusted evidence controls, separate from proposed views. No raw document,
// browser URL or generated markup is inserted into the host.
import { editProposal, paymentDraft } from './workspace-app-changes.js';
import { transactionStatus } from './workspace-app-reports.js';
import { describeRule, preferenceControls } from './workspace-app-private.js';

export function evidenceControls(ui, info, state) {
  const { el, field, row, note, button, details, input, select, change } = ui;
  const price = cents => (cents / 100).toFixed(2);
  const modes = [
    ['off', 'Off'],
    ['ask', 'Ask each time']
  ];
  function manualTransactions(article, r) {
    const editor = el('div');
    const edit = entry => {
      const merchant = input(entry?.merchant);
      const date = input(entry?.date, 'date');
      const amount = input(entry ? price(entry.cents) : '');
      amount.inputMode = 'decimal';
      const category = input(entry?.category);
      merchant.maxLength = category.maxLength = 80;
      const fields = el('div', null, 'grid');
      fields.append(
        field('Merchant *', merchant),
        field('Transaction date *', date),
        field('Amount *', amount),
        field('Category', category)
      );
      editor.replaceChildren(
        el('h3', entry ? 'Correct manual transaction' : 'New manual transaction'),
        note(
          `${r.values.Account} · ${r.values.Period} · Spending only. Not an issuer posting or proof of payment.`
        ),
        fields,
        row(
          button(
            'Save transaction',
            () =>
              change('expense', {
                parent: r.id,
                id: entry?.id,
                values: {
                  merchant: merchant.value,
                  date: date.value,
                  amount: amount.value,
                  category: category.value
                }
              }),
            true
          ),
          button('Cancel', () => editor.replaceChildren())
        )
      );
      if (entry)
        editor.append(
          button('Remove transaction', () => {
            editor.replaceChildren(
              note('Permanently remove this manual transaction?'),
              row(
                button('Remove permanently', () =>
                  change('expense', { parent: r.id, id: entry.id, mode: 'remove' })
                ),
                button('Keep transaction', () => edit(entry))
              )
            );
          })
        );
      requestAnimationFrame(() => merchant.focus());
    };
    for (const expense of r.manual || []) {
      article.append(
        row(
          el(
            'strong',
            `${expense.merchant} · ${price(expense.cents)} · ${expense.category || 'Uncategorized'}`
          ),
          note(
            `Manual · ${expense.date}${expense.corrected ? ' · Corrected' : ''} · Not issuer-confirmed`
          ),
          button('Edit manual transaction', () => edit(expense))
        )
      );
    }
    article.append(
      button('Add manual transaction', () => edit()),
      editor
    );
  }
  function evidence(article, r) {
    const proof = r.evidence;
    for (const line of state.insights[r.id]) article.append(el('p', line));
    const coverage = state.facts[r.id].coverage;
    if (!r.deposit) {
      article.append(
        el('strong', r.values.Reviewed === 'true' ? 'Statement inspected' : 'Needs inspection'),
        note(transactionStatus(coverage))
      );
      if (
        !state.active.transactions &&
        coverage.issues?.some(issue => issue.startsWith('Possible duplicate'))
      ) {
        article.append(
          note(
            'To decide which charges are distinct, open Design this workspace and request Add linked transactions.'
          )
        );
      }
      if (coverage.can_confirm) {
        const check = input('', 'checkbox');
        const confirm = button('Confirm transaction coverage', async () => {
          if (!check.checked) return;
          const snapshot = { mode: 'coverage', id: r.id, values: { checked: 'all-purchases' } };
          const { review } = await ui.request('check-record', snapshot);
          if (check.isConnected && check.checked)
            await change('confirm-record', { ...snapshot, review });
        });
        confirm.disabled = true;
        check.onchange = () => {
          confirm.disabled = !check.checked;
        };
        article.append(
          note('Owner confirmation only. This does not verify issuer data or record payment.'),
          row(
            field(
              `I checked the original for ${r.values.Account} · ${r.values.Period}, including skipped rows and pages. All purchases are accounted for.`,
              check
            ),
            confirm
          )
        );
      }
      if (Object.values(proof.conflicts || {}).includes(false)) {
        const decision = details('Resolve conflicting evidence');
        decision.append(
          note(
            'Check each conflict above against the original. Keep the saved version only if correct. This does not mark it reviewed.'
          ),
          button('Keep saved values', () => change('keep-evidence', { id: r.id }))
        );
        article.append(decision);
      }
    }
    if (r.values.Reviewed !== 'true' && r.values.Balance && (r.deposit || r.values['Due date']))
      article.append(button('Mark reviewed', () => change('reviewed', { id: r.id })));
    if (!r.deposit && r.values.Balance) {
      const editor = el('div');
      const start = button('Record payment', () => {
        const confirm = async snapshot => {
          const { review } = await ui.request('check-record', snapshot);
          if (editor.isConnected) await change('confirm-record', { ...snapshot, review });
        };
        const draft = paymentDraft(state, '', r.id);
        const form = editProposal(ui, state, draft, confirm, () => editor.replaceChildren(start));
        editor.replaceChildren(form.pane);
        requestAnimationFrame(() => form.pane.querySelector('select')?.focus());
      });
      editor.append(start);
      article.append(editor);
    }
    if (!r.deposit && r.source !== 'Manual') {
      const due = input(r.values['Due date'], 'date');
      article.append(
        row(
          field('Correct due date', due),
          button('Save date', () => change('due', { id: r.id, values: { 'Due date': due.value } }))
        )
      );
    }
    if (state.active.transactions) {
      article.append(
        el('h3', 'Transactions'),
        note(`${r.source} → ${r.values.Account} → ${r.values.Period}`)
      );
      if (!proof.charges?.length)
        article.append(note('No issuer transaction evidence. Not zero spending.'));
      manualTransactions(article, r);
      for (const ref of Object.keys(proof.links || {})) {
        if (!proof.charges?.some(c => c.ref === ref))
          article.append(note(`Missing posting · ${ref} · link kept out of totals`));
      }
    }
    for (const charge of proof.charges || []) {
      const facts = state.facts[r.id];
      const labels = Object.hasOwn(facts.labels || {}, charge.ref) ? facts.labels[charge.ref] : [];
      const applied = key => labels.find(p => p.field === key && p.effect === 'apply')?.value;
      const shown =
        (Object.hasOwn(proof.corrections || {}, charge.ref) && proof.corrections[charge.ref]) ||
        applied('merchant') ||
        charge.merchant;
      const edit = details(
        `${charge.ref} · ${shown} · ${price(charge.cents)} · ${proof.origins?.[charge.ref] === 'Browser' ? 'Observed · unverified' : charge.pending ? 'Pending' : 'Posted'}`
      );
      edit.dataset.ref = charge.ref;
      const merchant = input(shown);
      const correct = mode =>
        change('merchant', {
          id: r.id,
          mode,
          values: { ref: charge.ref, merchant: merchant.value }
        });
      edit.append(
        note(
          `Statement ${r.values.Period} / ${charge.date} / Original: ${charge.merchant} · ${proof.origins?.[charge.ref] || r.source}`
        ),
        ...labels.map(p => note(describeRule(state, p))),
        field('Merchant', merchant),
        note(
          `Remember in this workspace applies the alias to “${charge.merchant}” on all cards. Use Teach a preference for one card.`
        ),
        row(
          button('This charge only', () => correct('once')),
          button('Remember in this workspace', () => correct('remember')),
          button('Forget correction', () => correct('forget'))
        )
      );
      const notPurchase = facts.postings?.some(
        p => p.ref === charge.ref && p.status === 'Not a purchase'
      );
      if (!r.deposit && !notPurchase) edit.append(preferenceControls(ui, state).teach(r, charge));
      if (notPurchase) {
        edit.append(
          note('Not a purchase · excluded from spending. This does not establish payment.')
        );
      } else if (state.active.transactions && !charge.pending) {
        const link = proof.links?.[charge.ref];
        const changed =
          link &&
          ['date', 'merchant', 'cents', 'pending'].some(key => link.posting[key] !== charge[key]);
        const category = input(link?.category);
        category.maxLength = 80;
        const decide = mode =>
          change('link-charge', {
            id: r.id,
            mode,
            values: { ref: charge.ref, category: category.value }
          });
        edit
          .querySelector('summary')
          .append(
            ` · ${changed ? 'Changed — verify link' : !link ? 'Not linked' : link.excluded ? 'Excluded' : link.category || applied('category') || 'Uncategorized'}`
          );
        edit.append(
          note(
            'Verify possible duplicates first. A typed category overrides preferences. Leave blank to use an applied preference or stay uncategorized.'
          ),
          field('Category', category),
          row(
            button('Link as distinct posting', () => decide('include')),
            button('Exclude duplicate', () => decide('exclude')),
            ...(link ? [button('Unlink', () => decide('unlink'))] : [])
          )
        );
      }
      article.append(edit);
    }
  }
  function preview(p, panel, act) {
    const data = p.preview;
    const controls = [];
    panel.append(
      el(
        'h3',
        p.phase === 'tested' ? 'Supervised result · not saved' : 'Import preview · not accepted'
      )
    );
    for (const [k, v] of Object.entries(data.values)) {
      if (k === 'Account' || k === 'Period' || p.phase === 'tested') {
        panel.append(el('p', `${k} · ${v || 'Missing'}`));
        continue;
      }
      const c = input(v, k === 'Due date' ? 'date' : 'text');
      controls.push([k, c]);
      panel.append(field(k, c));
    }
    for (const x of data.proof.payments || [])
      panel.append(el('p', `${x.ref} · ${x.status} · ${price(x.cents)}`));
    for (const x of data.proof.charges || [])
      panel.append(
        el(
          'p',
          `${x.ref} · ${x.merchant} · ${price(x.cents)} · ${x.pending ? 'Pending' : 'Posted'}`
        )
      );
    if (p.phase === 'tested')
      panel.append(button('Save procedure · replay off', () => act('keep'), true));
    else {
      const existing = state.records?.find(
        r =>
          r.values.Period === data.values.Period &&
          r.values.Account.toLowerCase() === p.account.toLowerCase()
      );
      const match = input('', 'checkbox');
      if (existing) {
        panel.append(
          note(
            `Refresh ${existing.values.Account} · ${existing.values.Period}. Known fields, manual transactions and corrections are kept. Check changed amounts after import.`
          )
        );
        if (existing.source !== p.site)
          panel.append(
            field(
              `This ${existing.source} record is the same fictional statement. Combine evidence, including any posted payments.`,
              match
            )
          );
      }
      panel.append(
        row(
          button(
            'Approve import',
            () =>
              act('import', {
                id: match.checked ? existing.id : '',
                values: Object.fromEntries(controls.map(([k, v]) => [k, v.value]))
              }),
            true
          ),
          button('Reject preview', () => act('reject'))
        )
      );
    }
  }
  function procedure(p) {
    const panel = el('article');
    panel.dataset.decision = p.id;
    const issuer = { site: p.site, account: p.account };
    const act = (action, extra) =>
      change(action, {
        issuer,
        ...(['keep', 'import'].includes(action)
          ? { preview: p.preview, review: state.review }
          : {}),
        ...extra
      });
    panel.append(
      el('h3', `${p.account} · ${p.phase}`),
      note(
        `${p.site} / Statements only · ${p.method === 'explore' ? 'Read-only exploration' : 'Demonstration'}`
      )
    );
    if (p.last_good)
      panel.append(note('Last successful read: ' + new Date(p.last_good).toLocaleString()));
    if (p.stop) panel.append(el('strong', 'Stale · ' + p.stop));
    if (p.phase === 'observing' && state.pages?.[p.account]) {
      const doc = el('div');
      doc.append(el('h3', `${p.site} / Statements`));
      for (const k of info.columns)
        doc.append(el('p', `${k}: ${state.pages[p.account][k] || 'Missing'}`));
      const frame = el('iframe');
      frame.title = 'Isolated fictional issuer';
      frame.setAttribute('sandbox', '');
      frame.referrerPolicy = 'no-referrer';
      frame.srcdoc = doc.outerHTML;
      panel.append(
        el('strong', 'Observation active · point out the fields below. No typing or recordings.'),
        frame
      );
    }
    if (['observing', 'proposed', 'tested'].includes(p.phase)) {
      const edit = p.phase === 'observing' ? el('div') : details('Edit steps');
      const fields = [];
      for (const k of info.columns) {
        const c = input('', 'checkbox');
        c.checked = p.select?.includes(k) || false;
        fields.push([k, c]);
        edit.append(field(k, c));
      }
      edit.append(
        note('Select the five statement fields. Payment and charge evidence are optional.'),
        button(p.phase === 'observing' ? 'Stop and review' : 'Review changed steps', () =>
          act('steps', { fields: fields.filter(([, c]) => c.checked).map(([k]) => k) })
        )
      );
      panel.append(edit);
    }
    if (p.select)
      panel.append(
        el(
          'p',
          `1. Open ${p.site} → Statements. 2. Match ${p.account}. 3. Read ${p.select.join(', ')}. Stop on sign-in, changed layout or ambiguity.`
        )
      );
    if (p.phase === 'proposed')
      panel.append(button('Approve supervised test', () => act('test'), true));
    if (p.phase === 'saved') {
      const mode = select(modes, p.mode);
      panel.append(
        row(
          field('Replay', mode),
          button('Set replay access', () => act('source', { mode: mode.value }))
        )
      );
      const portal = select(
        [
          ['current', 'Current period'],
          ['prior', 'Prior period'],
          ['next', 'Next period'],
          ...(p.account === 'Pine Green'
            ? [
                ['multiple', 'Second posting'],
                ['reversal', 'Payment reversed']
              ]
            : []),
          ['expired', 'Sign-in expired'],
          ['changed', 'Changed page'],
          ['redirect', 'Unexpected destination'],
          ['ambiguous', 'Ambiguous account']
        ],
        p.condition
      );
      panel.append(
        row(
          field('Fictional portal', portal),
          button('Update portal', () => act('portal', { mode: portal.value }))
        )
      );
      if (p.mode === 'ask')
        panel.append(
          note(
            'Authorize one local read of the fields above. Closing or locking discards the preview. Import is separate.'
          ),
          button('Read for preview', () => act('replay'), true)
        );
    }
    if (p.preview) preview(p, panel, act);
    panel.append(
      row(
        button(p.phase === 'saved' ? 'Disconnect · keep records' : 'Discard steps', () =>
          act('revoke')
        )
      )
    );
    return panel;
  }
  function sources() {
    const pane = el('section');
    pane.append(
      el('h2', 'Read-only sources'),
      note(
        'Isolated fictional sites only. No live sign-in, remote browsing, payments, transfers or account changes. Never enter credentials or codes. Procedures cannot run on a schedule. Manual entry always works.'
      )
    );
    const choices = info.issuers.filter(i => !state.sources?.[i.account]);
    if (choices.length) {
      const site = select(choices.map((v, i) => [String(i), `${v.site} / ${v.account}`]));
      const begin = action => change(action, { issuer: choices[Number(site.value)] });
      pane.append(
        field('Site and account · read statement fields only', site),
        row(
          button('Start demonstration', () => begin('observe')),
          button('Allow read-only exploration', () => begin('explore'))
        )
      );
    }
    for (const p of Object.values(state.sources || {})) pane.append(procedure(p));
    return pane;
  }
  return { sources, evidence };
}

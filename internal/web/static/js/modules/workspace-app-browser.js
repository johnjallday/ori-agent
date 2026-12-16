import { revealPrivate } from './workspace-app-private.js';

// Mounted only in the private Overview document. No parent messages contain
// the choice of site, instructions, preview, review token or account label.
export function browserPanel(ui, state, available) {
  const { el, note, row, field, button, select, request, change, report } = ui;
  const panel = el('div', null, 'browser-reader');
  const body = el('div');
  const saved = state.browser;
  const card = state.active.statements;
  const accounts = (state.setup?.accounts || []).filter(a => a.kind === 'Credit cards');
  const destination = select([['', 'Choose a local card'], ...accounts.map(a => [a.id, a.name])]);
  const site = card
    ? 'cedar.invalid / statement · Cedar Green'
    : 'books.invalid / loans · Maple Reader';
  panel.append(
    el('h3', 'Temporary browser'),
    el('strong', site),
    note(
      'Fictional site only. Sign in with the sample values in the Mac window. Observation stays off until you enable it. Close the window to cancel.'
    ),
    body
  );
  const manage = mode => change('browser', { mode, id: saved.id, parent: saved.parent });
  const revoke = () => button('Revoke procedure · keep records', () => manage('revoke'));
  async function read(teaching) {
    const parent = saved?.parent ?? (card ? destination.value : '');
    if (card && !parent) throw Error('Choose the local card for this fictional statement.');
    const target =
      saved?.name ?? (card ? destination.selectedOptions[0].textContent : state.active.collection);
    const id = saved?.id;
    body.replaceChildren(note('Waiting for you in the temporary browser…'));
    try {
      const { review, reading, changes, stopped } = await request('browser', {
        mode: teaching ? 'teach' : 'read',
        parent,
        id
      });
      if (stopped) {
        await change('open');
        revealPrivate(document.querySelector('.browser-reader'), report);
        return;
      }
      const decide = mode => ({ mode, parent, id, review });
      body.replaceChildren(
        el('h4', `${teaching ? 'Test read' : 'Private preview'} → ${target} · nothing imported`),
        note(
          'Browser closed. Review within five minutes. Only an explicit import saves values. Each read requires a fresh sign-in.'
        ),
        ...reading.plan.fields.map(name =>
          el('p', `${name} · ${reading.values[name].join(' / ')}`)
        ),
        el('strong', 'Changes if imported'),
        ...changes.map(line => note(line)),
        ...(card
          ? [note('Observations only. No proof of payment, reversal or complete coverage.')]
          : []),
        row(
          ...(teaching
            ? [button('Save procedure only', () => change('browser', decide('keep')), true)]
            : []),
          button(
            teaching ? 'Save procedure and import' : 'Confirm browser import',
            () => change('browser', decide(teaching ? 'keep-import' : 'import')),
            !teaching
          ),
          button(teaching ? 'Discard selection' : 'Decline browser import', async () => {
            await request('browser', decide('discard'));
            show();
          }),
          ...(saved ? [revoke()] : [])
        )
      );
      revealPrivate(panel, report);
    } catch (error) {
      show();
      throw error;
    }
  }
  function show() {
    body.replaceChildren();
    if (saved) {
      body.append(el('p', `Saved → ${saved.name} · ${saved.plan.fields.join(', ')}`));
      if (saved.paused) body.append(el('strong', 'Paused · no reads'));
      if (saved.failed)
        body.append(
          el('strong', `Stale · ${saved.stop} · ${new Date(saved.failed).toLocaleString()}`)
        );
      if (saved.imported) {
        const date = new Date(saved.imported);
        const stale = Date.now() - date.getTime() > 30 * 86400000;
        body.append(note(`${stale ? 'Stale · ' : ''}Last import · ${date.toLocaleString()}`));
      } else body.append(note('No browser imports yet.'));
      const controls = row();
      if (available && !saved.paused)
        controls.append(
          button('Open for one read', () => read(false), true),
          button('Reteach fields', () => read(true))
        );
      if (available)
        controls.append(
          button(saved.paused ? 'Resume procedure' : 'Pause procedure', () =>
            manage(saved.paused ? 'resume' : 'pause')
          )
        );
      controls.append(revoke());
      body.append(controls);
    }
    if (!available) {
      body.append(note('Browser unavailable. Use manual entry or a local file instead.'));
      return;
    }
    if (!saved) {
      if (card && !accounts.length) {
        body.append(note('Configure a local credit card in Overview first.'));
        return;
      }
      if (card) body.append(field('Save readings to', destination));
      body.append(button('Teach in temporary browser', () => read(true)));
    }
  }
  show();
  return panel;
}

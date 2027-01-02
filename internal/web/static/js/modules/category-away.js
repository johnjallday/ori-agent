import { button, node } from './personal-vault.js';
import { button as awayButton } from './away-file.js';

export function ticketDetails(ticket) {
  const card = node('section', '', 'hc-away-ticket');
  const depth = ticket.depth
    ? ticket.depth + (ticket.depth === 1 ? ' level deep' : ' levels deep')
    : 'Top level only';
  card.append(node('strong', ticket.category + ' · ' + depth));
  for (const path of ticket.roots) card.append(node('div', path, 'hc-full-path'));
  for (const path of ticket.excluded || [])
    card.append(node('div', 'Exclude · ' + path, 'hc-full-path'));
  return card;
}

export const awayLimits =
  'One local look at folder names, file types and project markers. No file contents, AI or sharing. Up to 500 folders or 5,000 entries per ticket. Skips hidden folders, links, protected and cloud-only items.';

export function awayInvitation(options, choose, current, cancel) {
  const { saved, body, actions, screen, request, refresh, dialog, finish } = options;
  const section = node('section', '', 'hc-away');
  const names = () =>
    (saved.confirmed || []).filter(
      name => name !== current && !saved.tickets?.some(t => t.category === name)
    );
  if (!names().length && !saved.tickets?.length) return section;
  const count = saved.tickets?.length || 0;
  section.append(
    node(
      'small',
      count ? count + ' pending · Next Away session' : 'Optional · Explore other categories later'
    ),
    button(options.goal ? 'Plan other interests for Away Mode' : 'Plan for Away Mode', plan)
  );
  async function change(action, look) {
    screen('Checking your tickets…');
    try {
      const latest = await request(action, {
        revision: saved.revision,
        look: { ...look, ...options.foreground?.fields() }
      });
      if (!dialog.open) return;
      options.foreground?.renew(latest.renewed || {});
      Object.assign(saved, latest, { tickets: latest.tickets || [] });
      plan();
    } catch (e) {
      if (dialog.open) await refresh(e.message);
    }
  }
  function plan() {
    screen(
      'Next Away session',
      'Choose one category at a time. Nothing runs until you confirm in Away Mode. You can withdraw pending tickets here.'
    );
    body.append(node('small', awayLimits));
    if (saved.tickets?.length) body.append(node('h3', 'Pending tickets'));
    for (const ticket of saved.tickets || []) {
      const card = ticketDetails(ticket);
      card.append(
        button('Withdraw ' + ticket.category, () =>
          change('away-withdraw', { category: ticket.category, ticket: ticket.id })
        )
      );
      body.append(card);
    }
    if (names().length) body.append(node('h3', 'Choose folders for a ticket'));
    for (const name of names()) {
      const add = button(name, () => choose(name, plan, look => change('away-queue', look)));
      add.className = 'hc-choose-category';
      body.append(add);
    }
    actions.append(
      button(options.goal ? 'Maybe later' : 'Back', cancel),
      button('Done', finish, true)
    );
  }
  return section;
}

export function categoryResults(rows, open) {
  const section = node('section', '', 'away-section');
  section.setAttribute('aria-label', 'Category tickets');
  section.append(node('h3', 'Category tickets'));
  for (const row of rows) {
    const card = node('article', '', 'hc-away-ticket');
    card.append(node('strong', row.category + ' · ' + row.status));
    if (row.reason) card.append(node('small', row.reason));
    if (row.revision) {
      card.append(
        node(
          'span',
          row.findings
            ? row.findings + (row.findings === 1 ? ' finding' : ' findings')
            : 'No matches'
        )
      );
      const findings = awayButton('View findings', () => open(row, false));
      findings.setAttribute('aria-label', 'View findings for ' + row.category);
      card.append(
        findings,
        awayButton('Ideas for ' + row.category, () => open(row, true))
      );
    }
    section.append(card);
  }
  return section;
}

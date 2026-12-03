// Suggestions stay outside the ticket's Markdown. Only the owner-facing
// result view reads them, scoped to this workspace and assessment ticket.
export async function showAssessmentRules(mount, workspace, ticket) {
  const base = `/api/workspaces/${encodeURIComponent(workspace)}/memory`;
  try {
    const response = await fetch(base);
    if (!response.ok) throw new Error('Suggested rules could not be loaded.');
    paint(await response.json());
  } catch (error) {
    mount.textContent = error.message;
  }

  function paint(payload) {
    mount.replaceChildren();
    const choices = (payload?.rules?.suggested || []).filter(
      p => p.source === 'Software assessment' && p.source_id === ticket
    );
    if (!choices.length) return;
    const doc = mount.ownerDocument;
    const heading = doc.createElement('h3');
    heading.textContent = 'Suggested rules';
    mount.append(heading);
    for (const rule of choices) {
      const row = doc.createElement('article');
      row.className = 'workspace-detail-memory-entry';
      const label = doc.createElement('label');
      const box = doc.createElement('input');
      box.type = 'checkbox';
      label.append(box, ` ${rule.text}`);
      const evidence = doc.createElement('p');
      evidence.textContent = `${rule.file} · ${rule.reason}`;
      const accept = doc.createElement('button');
      accept.type = 'button';
      accept.className = 'btn btn-outline-secondary btn-sm';
      accept.textContent = 'Accept';
      accept.disabled = true;
      box.addEventListener('change', () => {
        accept.disabled = !box.checked;
      });
      const message = doc.createElement('span');
      message.setAttribute('role', 'status');
      accept.addEventListener('click', async () => {
        if (!box.checked || accept.disabled) return;
        accept.disabled = box.disabled = true;
        try {
          const reply = await fetch(`${base}/suggestions/${encodeURIComponent(rule.id)}/accept`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ revision: payload.revision })
          });
          const next = await reply.json();
          if (!reply.ok)
            throw new Error(
              next.error?.message ||
                next.message ||
                'The rule was not accepted. Reload and try again.'
            );
          paint(next);
        } catch (error) {
          message.textContent = error.message;
          accept.disabled = box.disabled = false;
        }
      });
      row.append(label, evidence, accept, message);
      mount.append(row);
    }
  }
}

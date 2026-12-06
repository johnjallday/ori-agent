// Placement of an already-linked workspace is reviewed separately from setup
// and hiring. Never include catalog-only rows or infer destinations by name.
export function existingGroupMoves(rows) {
  const groups = new Map();
  for (const row of rows) {
    const move = row.mapMove;
    if (
      row.kind !== 'connected' ||
      !move?.review ||
      !move.group?.match ||
      !move.group.key ||
      move.workspace_id !== row.workspaceId
    )
      continue;
    const key = move.group.key;
    if (!groups.has(key)) groups.set(key, { group: move.group, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].filter(g => g.rows.length > 1 || !g.group.new);
}

export function renderMoveReview(doc, el, offer, { back, apply }) {
  const box = el(doc, 'section', 'ws-map-library-sheet-staffing');
  box.append(
    el(doc, 'strong', null, `Move existing workspaces into ${offer.group.label}?`),
    el(
      doc,
      'p',
      null,
      `${offer.group.new ? 'Create' : 'Use'} the ${offer.group.label} group in this Home. Only the Ori workspace folders move. Music files, history and assistants stay with their workspaces.`
    )
  );
  const selected = new Set(offer.rows);
  const go = el(doc, 'button', 'modern-btn modern-btn-primary', 'Confirm move');
  go.type = 'button';
  for (const row of offer.rows) {
    const label = el(doc, 'label');
    const input = el(doc, 'input');
    input.type = 'checkbox';
    input.checked = true;
    input.addEventListener('change', () => {
      if (input.checked) selected.add(row);
      else selected.delete(row);
      go.disabled = !selected.size;
    });
    label.append(input, el(doc, 'span', null, row.name));
    box.append(label);
  }
  go.addEventListener('click', () => {
    if (!go.disabled) {
      go.disabled = true;
      void apply([...selected]);
    }
  });
  const cancel = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Cancel move');
  cancel.type = 'button';
  cancel.addEventListener('click', back);
  box.append(go, cancel);
  return box;
}

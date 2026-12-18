export function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

export function button(text, action, primary = false) {
  const b = node('button', text);
  b.type = 'button';
  b.className = `modern-btn modern-btn-${primary ? 'primary' : 'quiet'} modern-btn-sm`;
  b.onclick = action;
  return b;
}

export async function post(body) {
  const res = await fetch('/api/heading-out/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export const depth = {
  readable: 'Read locally',
  partial: 'Partial local read',
  metadata: 'Metadata only',
  unsupported: 'Metadata only · unsupported format',
  unreadable: 'Metadata only · text unavailable'
};

// No ambient lookups or client-side finding cache. Even a click from a freshly
// rendered report must go back through current scope and version checks.
export function openAwayFiles(key, workspace, initial) {
  const dialog = node('dialog');
  dialog.className = 'away-file';
  dialog.setAttribute('aria-label', 'Away findings');
  const head = node('header');
  const body = node('section');
  body.tabIndex = -1;
  head.append(
    node('strong', 'Away findings'),
    button('Close', () => dialog.close())
  );
  dialog.append(head, body);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  let offset = 0;
  async function load(ref) {
    body.replaceChildren(node('p', 'Checking the saved review…'));
    try {
      const result = await post({ action: 'file', file: { key, workspace, ref, offset } });
      if (!dialog.open) return;
      const folder = result.folders[0];
      body.replaceChildren();
      if (ref) {
        if (!initial) body.append(button('← Reviewed files', () => load()));
        details(body, folder, folder.findings[0]);
      } else {
        body.append(node('h2', `${folder.manager} · Reviewed files`));
        if (!folder.findings?.length) body.append(node('p', 'No saved findings in this review.'));
        for (const d of folder.findings || []) {
          if (!d.ref) {
            body.append(node('p', 'Skipped · file changed or unavailable.'));
            continue;
          }
          const open = button('', () => load(d.ref));
          open.classList.add('away-file-entry');
          open.append(node('bdi', d.path), node('small', depth[d.status]));
          body.append(open);
        }
        const page = next => {
          offset = next;
          return load();
        };
        if (offset) body.append(button('Previous files', () => page(offset - 8)));
        if (folder.next) body.append(button('More files', () => page(folder.next)));
      }
    } catch (error) {
      body.replaceChildren(
        node(
          'p',
          error.message === '409'
            ? 'No current finding. The file, review or folder access may have changed.'
            : 'Couldn’t check this review. Check local access on this Mac.'
        )
      );
    }
    body.scrollTop = 0;
    body.focus();
  }
  void load(initial);
}

function details(body, folder, d) {
  const title = node('h2');
  title.append(node('bdi', d.path));
  body.append(
    title,
    node(
      'p',
      `${folder.manager} · Reviewed ${new Date(d.checked).toLocaleString()}${d.reused ? ' · reused' : ''}`
    ),
    node('strong', depth[d.status]),
    node('p', d.contents ? 'Approved for local reading' : 'Contents not requested'),
    node('p', `Modified ${new Date(d.modified).toLocaleString()}`)
  );
  if (d.arrival) body.append(node('p', `Downloaded ${new Date(d.arrival).toLocaleString()}`));
  if (d.category) body.append(node('p', `Possible category: ${d.category}`));
  if (d.edition) body.append(node('p', d.edition));
  for (const date of d.dates || []) body.append(node('p', date));
  if (d.related) body.append(node('p', `Similar filename: ${d.related}`));
}

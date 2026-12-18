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
  async function load(ref, source) {
    body.replaceChildren(node('p', 'Checking the saved review…'));
    try {
      const result = await post({ action: 'file', file: { key, workspace, ref, offset, source } });
      if (!dialog.open) return;
      const folder = result.folders[0];
      body.replaceChildren();
      if (ref) {
        if (!initial) body.append(button('← Reviewed files', () => load()));
        details(body, folder, folder.findings[0], load);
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
    const quote = body.querySelector('blockquote');
    body.scrollTop = 0;
    (quote || body).focus();
    quote?.scrollIntoView({ block: 'nearest' });
  }
  void load(initial);
}

function details(body, folder, d, load) {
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
  const u = d.understanding;
  if (u) {
    const coverage = [`${u.passages} passage${u.passages === 1 ? '' : 's'} read`];
    if (u.pages) coverage.push(`${u.pages} PDF pages total`);
    if (u.missing?.length) coverage.push(`No text on pages ${u.missing.join(', ')}`);
    if (u.unprocessed) coverage.push(`${u.unprocessed} pages not processed`);
    if (d.status === 'partial') coverage.push('Some text may be missing');
    body.append(node('small', coverage.join(' · ')));
  } else if (['readable', 'partial'].includes(d.status)) {
    body.append(node('p', 'This earlier review didn’t save supporting passages.'));
  }
  function finding(label, value, source) {
    const line = node('article');
    line.append(node('strong', label), node('p', value));
    if (source && u) {
      const quote = u.sources?.[source];
      const toggle = button(quote ? 'Hide evidence' : 'View evidence', () =>
        load(d.ref, quote ? undefined : source)
      );
      toggle.setAttribute('aria-expanded', String(!!quote));
      line.append(toggle);
      if (quote) {
        const block = node('blockquote');
        block.tabIndex = -1;
        const page = quote.page ? `PDF page ${quote.page} · ` : '';
        block.append(
          node('strong', `${page}Passage ${quote.passage}${quote.ocr ? ' · OCR' : ''}`),
          node('p', quote.text)
        );
        line.append(block);
      }
    }
    body.append(line);
  }
  if (u) finding('Summary · opening text', u.summary, 'summary');
  if (d.category) {
    const text = d.category_source === 'text';
    finding(
      text
        ? 'Possible category · text'
        : d.category_source
          ? 'Possible category · filename clue'
          : 'Possible category · earlier review',
      d.category,
      text && 'category'
    );
  }
  if (d.edition) finding('Filename clue', d.edition);
  for (const [i, date] of (d.dates || []).entries()) finding('Stated date', date, `date:${i}`);
  for (const match of d.matches || []) {
    const row = node('article');
    const other = node('p');
    other.append(node('bdi', match.path));
    row.append(node('strong', match.kind), other, node('p', match.reason));
    body.append(row);
  }
}

import { button, node } from './away-file.js';
import { matchList } from './scan-matches.js';

// Selections live only on this displayed page, not across a refresh or a
// citation change. Send the exact opaque references, never copied passages.
export function selectableMatches(view, shared, load, report) {
  const inspect = citation => load('inspect', { citation });
  if (shared || !view.matches.items?.length) return matchList(view, inspect, report);
  const selected = new Set();
  const preview = button('Preview sharing', () => load('preview', { citations: [...selected] }));
  preview.disabled = true;
  const select = (item, hit) => {
    const row = node('div');
    row.className = 'chat-scan-choice';
    const input = node('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', `Select ${item.name} for sharing`);
    input.onchange = () => {
      if (input.checked) selected.add(item.ref);
      else selected.delete(item.ref);
      preview.disabled = !selected.size || selected.size > 6;
      preview.textContent = selected.size
        ? `Preview sharing (${selected.size})`
        : 'Preview sharing';
    };
    row.append(input, hit);
    return row;
  };
  const matches = matchList(view, inspect, report, null, select);
  matches.append(
    node(
      'p',
      'Private by default. Select up to six matches on this page to preview. Opening a match or leaving this page clears the selection.'
    ),
    preview
  );
  return matches;
}

export function showDelivery(body, { delivery, approval, shared }, load, report) {
  const { recipient, findings, provider, model, prompt, data, sent, answer } = delivery;
  const section = node('section');
  section.className = 'scan-matches scan-help';
  section.append(
    node(
      'h2',
      !shared
        ? 'Preview sharing'
        : provider && approval
          ? 'Preview provider request'
          : 'Shared findings'
    ),
    node('strong', recipient)
  );
  if (!shared)
    section.append(
      node(
        'p',
        'Only these findings go to this requester’s local inbox on this Mac. No folder access, model request or automatic use in later replies.'
      )
    );
  for (const item of findings) {
    section.append(node('h3', item.file), node('small', `${item.folder} · ${item.status}`));
    if (item.modified_utc)
      section.append(node('small', `Modified ${item.modified_utc} UTC · not an expiry date`));
    if (!item.quotes?.length)
      section.append(node('p', 'No cited text. Metadata is not evidence of the contents.'));
    for (const q of item.quotes || []) {
      section.append(
        node(
          'small',
          `${q.page ? `Page ${q.page} · ` : ''}Passage ${q.passage}${q.ocr ? ' · OCR' : ''}`
        ),
        node('blockquote', q.text)
      );
    }
  }
  const decide = action => () => load(action, { approval });
  if (!shared) {
    section.append(
      button('Keep private', decide('private')),
      button('Share once', decide('share'), true)
    );
  } else if (provider && approval) {
    section.append(
      node('strong', `${provider} · ${model}`),
      node(
        'p',
        'One request, up to 512 output tokens. Provider charges may apply. No tools or chat history. Sending cannot be undone.'
      ),
      node('strong', 'Prompt'),
      node('p', prompt),
      node('strong', 'Exact data'),
      node('pre', data),
      button('Keep local', decide('local')),
      button('Approve and send once', decide('send'), true)
    );
  } else {
    section.append(
      node(
        'p',
        'Ask “Check shared findings” here for a local receipt. Available until Ori restarts or the request expires. Later chat turns do not send this evidence.'
      )
    );
    if (sent) {
      section.append(
        node('strong', 'Provider request used · cannot be repeated'),
        node('p', answer || 'No saved answer. Check the original passages.')
      );
    } else {
      section.append(
        node(
          'p',
          'No provider has received these findings. An optional summary needs a separate approval.'
        ),
        button('Preview provider request', () => load('provider-preview'))
      );
    }
    section.append(button('Back to report', () => report()));
  }
  body.replaceChildren(section);
}

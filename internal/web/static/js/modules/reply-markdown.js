// An agent's reply in the drawer, shown as formatted Markdown (PRD
// keep-reply-as-note FR1–FR13). The owner's own messages never come here.
// The same rules render every other Markdown that can come from a model, a
// plugin or an MCP server: the older chat thread, a ticket's result, and a
// capability's README and instructions (#948).
//
// Order matters, and is the whole safety argument:
//
//  1. marked turns the stored reply into HTML. Its own instance carries one
//     change: a Markdown image becomes a link that says the image's
//     alternative text, so no <img> is ever produced from a reply (FR7).
//  2. DOMPurify sanitizes that HTML with an allowlist of the tags Markdown
//     produces and nothing else, and returns the result as nodes of its own
//     inert document. Scripts, event handlers, frames, forms, objects, styles
//     and raw <img> never get past it (FR5).
//  3. Only the sanitized nodes are touched afterwards: a link whose scheme is
//     not http, https or mailto becomes its plain text, every other link opens
//     in a new tab without access to this page (FR6), and a table is wrapped
//     so it scrolls inside the reply (FR8). The HTML string is never edited
//     after sanitizing.
//
// When marked or DOMPurify is missing, or either fails, the reply is shown as
// plain text exactly as before (FR11). A reply is never shown unsanitized.
//
// The stored text of every row drawn here is kept beside the row, so anything
// that needs a reply's words (Remember, the folder report's lead-in, Keep as a
// note) reads what was stored, never the formatted page (FR12).

export const REPLY_BODY_CLASS = 'personal-assistant-message__body';
export const REPLY_BODY_ATTR = 'data-reply-body';
export const REPLY_TABLE_CLASS = 'personal-assistant-message__table';

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

// The tags marked emits for the Markdown FR2 lists. Anything else a model
// writes as raw HTML is removed (its text kept, except script/style/frames).
export const REPLY_ALLOWED_TAGS = Object.freeze([
  'a',
  'p',
  'br',
  'strong',
  'em',
  'b',
  'i',
  'del',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'code',
  'pre',
  'blockquote',
  'hr'
]);

export const REPLY_ALLOWED_ATTR = Object.freeze(['href', 'title', 'align', 'start']);

/** The DOMPurify configuration for one reply. */
export function replySanitizeConfig() {
  return {
    ALLOWED_TAGS: [...REPLY_ALLOWED_TAGS],
    ALLOWED_ATTR: [...REPLY_ALLOWED_ATTR],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true
  };
}

function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, character => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
  });
}

/**
 * The href a reply's link may keep, or '' when it must show as plain text.
 * Relative links resolve against the page, so they are the app's own http(s).
 */
export function safeLinkHref(href, base) {
  const raw = String(href ?? '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw, base);
  } catch (_) {
    return '';
  }
  return SAFE_SCHEMES.has(url.protocol) ? raw : '';
}

/**
 * marked's image renderer for replies: the image's alternative text as a link
 * to it, never an <img>. marked has already escaped `text`; `href` is raw.
 */
export function imageAsLink({ href, text }) {
  const label = String(text || '').trim();
  let url = '';
  try {
    url = encodeURI(String(href ?? '').trim()).replace(/%25/g, '%');
  } catch (_) {
    url = '';
  }
  if (!url) return label;
  return `<a href="${escapeAttribute(url)}">${label || escapeAttribute(url)}</a>`;
}

const parsers = new WeakMap();

function replyParser(marked) {
  if (!marked || typeof marked.Marked !== 'function') return null;
  let parser = parsers.get(marked);
  if (!parser) {
    // Its own instance: nothing another page module sets on the global marked
    // reaches a reply, and this image rule reaches nothing else.
    parser = new marked.Marked({ gfm: true, breaks: true, async: false });
    parser.use({ renderer: { image: imageAsLink } });
    parsers.set(marked, parser);
  }
  return parser;
}

/**
 * Applies the link and table rules to sanitized nodes, in place. Every node
 * here came out of DOMPurify; new elements are made in the same document.
 */
export function finishReplyNodes(root, base) {
  if (!root || typeof root.querySelectorAll !== 'function') return root;
  for (const link of Array.from(root.querySelectorAll('a'))) {
    if (!safeLinkHref(link.getAttribute('href'), base)) {
      link.replaceWith(...Array.from(link.childNodes));
      continue;
    }
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const table of Array.from(root.querySelectorAll('table'))) {
    const owner = table.ownerDocument;
    const scroller = owner.createElement('div');
    scroller.className = REPLY_TABLE_CLASS;
    table.replaceWith(scroller);
    scroller.append(table);
  }
  return root;
}

/**
 * The reply as sanitized nodes, or null when it must be shown as plain text:
 * the renderer or the sanitizer is missing, unsupported, or failed.
 */
export function renderReplyMarkdown(text, { win = globalThis.window } = {}) {
  const source = String(text ?? '');
  if (!source.trim()) return null;
  const purify = win?.DOMPurify;
  if (!purify || typeof purify.sanitize !== 'function' || purify.isSupported === false) return null;
  const parser = replyParser(win?.marked);
  if (!parser) return null;
  try {
    const html = parser.parse(source);
    if (typeof html !== 'string') return null;
    const fragment = purify.sanitize(html, replySanitizeConfig());
    if (!fragment || typeof fragment.querySelectorAll !== 'function') return null;
    return finishReplyNodes(fragment, win?.document?.baseURI || win?.location?.href);
  } catch (_) {
    return null;
  }
}

/**
 * The same rendering as an HTML string, for code that builds its markup as
 * strings, or null when it must be shown as plain text. The string is the
 * serialization of the sanitized, finished nodes; it is never edited as text.
 * With only the plain tags of REPLY_ALLOWED_TAGS (no svg, math, style or
 * template) there is nothing for the browser to parse differently when the
 * string is inserted again.
 */
export function renderReplyMarkdownHTML(text, env) {
  const fragment = renderReplyMarkdown(text, env);
  const owner = fragment?.ownerDocument;
  if (!owner || typeof owner.createElement !== 'function') return null;
  try {
    const holder = owner.createElement('div');
    holder.append(fragment);
    return typeof holder.innerHTML === 'string' ? holder.innerHTML : null;
  } catch (_) {
    return null;
  }
}

/**
 * Shows plain text in a reply's body, as every reply was shown before: line
 * breaks kept by the bubble's pre-wrap.
 */
export function showPlainReply(body, text) {
  if (!body) return;
  body.classList?.add(REPLY_BODY_CLASS);
  body.classList?.remove(`${REPLY_BODY_CLASS}--markdown`);
  body.setAttribute?.(REPLY_BODY_ATTR, '');
  if (body.style) body.style.whiteSpace = '';
  body.textContent = String(text ?? '');
}

/**
 * Fills a reply's body element. Returns true when the reply is shown as
 * Markdown, false when it is shown as plain text (FR11).
 */
export function fillReplyBody(body, text, env) {
  if (!body) return false;
  const fragment = renderReplyMarkdown(text, env);
  if (!fragment) {
    showPlainReply(body, text);
    return false;
  }
  body.classList?.add(REPLY_BODY_CLASS, `${REPLY_BODY_CLASS}--markdown`);
  body.setAttribute?.(REPLY_BODY_ATTR, '');
  // Inline, like the bubble's own styles: the bubble keeps pre-wrap for plain
  // text, and the line breaks between rendered blocks must not show as gaps
  // on a page that has not loaded the drawer's stylesheet.
  if (body.style) body.style.whiteSpace = 'normal';
  body.replaceChildren(fragment);
  return true;
}

// The stored text of each drawn row (FR12). A WeakMap, so a row that leaves
// the thread takes its text with it.
const storedText = new WeakMap();

export function rememberMessageText(row, text) {
  if (row && typeof row === 'object') storedText.set(row, String(text ?? ''));
}

// A row drawn before this module loaded, or by a page without it, still holds
// its words as the bubble's last text node, as every row did before.
function lastTextNode(row) {
  const nodes = Array.from(row?.firstElementChild?.childNodes || []);
  for (let i = nodes.length - 1; i >= 0; i -= 1) if (nodes[i].nodeType === 3) return nodes[i];
  return null;
}

/** The stored text of a drawn message row. */
export function messageTextOf(row) {
  if (row && storedText.has(row)) return storedText.get(row);
  return String(lastTextNode(row)?.textContent ?? '');
}

/** The element that holds a row's rendered reply, or null. */
export function replyBodyOf(row) {
  return row?.firstElementChild?.querySelector?.(`[${REPLY_BODY_ATTR}]`) || null;
}

// The drawer's message drawing lives in a classic script (dashboard.js), and
// so do the older chat thread's (app.js) and the MCP page's (mcp.js); they
// reach this module through one global. `render` returns the sanitized nodes
// without the drawer's classes, for a thread that keeps its own look; `html`
// returns the same as a string.
if (typeof window !== 'undefined') {
  window.OriReplyMarkdown = Object.freeze({
    fill: fillReplyBody,
    render: text => renderReplyMarkdown(text),
    html: text => renderReplyMarkdownHTML(text),
    remember: rememberMessageText,
    textOf: messageTextOf,
    bodyOf: replyBodyOf
  });
}

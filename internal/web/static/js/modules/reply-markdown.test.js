import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  REPLY_ALLOWED_ATTR,
  REPLY_ALLOWED_TAGS,
  REPLY_TABLE_CLASS,
  fillReplyBody,
  finishReplyNodes,
  imageAsLink,
  messageTextOf,
  rememberMessageText,
  renderReplyMarkdown,
  renderReplyMarkdownHTML,
  replySanitizeConfig,
  safeLinkHref
} from './reply-markdown.js';

const BASE = 'http://127.0.0.1:8765/workspaces/duck-course';

// The vendored marked, run as the page runs it: a UMD that sets a global.
function vendoredMarked() {
  const source = readFileSync(new URL('../vendor/marked-14.1.4.min.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context.marked;
}

// A DOM just big enough for the node rules: elements with attributes,
// children, querySelectorAll by tag, replaceWith and append.
function fakeDocument() {
  const doc = {};
  class Node {
    constructor(type, value) {
      this.nodeType = type;
      this.ownerDocument = doc;
      this.parent = null;
      if (type === 3) this.text = value;
      else {
        this.tagName = value.toUpperCase();
        this.attributes = {};
        this.childNodes = [];
        this.className = '';
      }
    }
    get textContent() {
      return this.nodeType === 3 ? this.text : this.childNodes.map(c => c.textContent).join('');
    }
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
    append(...nodes) {
      for (const node of nodes) {
        node.parent?.childNodes.splice(node.parent.childNodes.indexOf(node), 1);
        node.parent = this;
        this.childNodes.push(node);
      }
    }
    replaceWith(...nodes) {
      const siblings = this.parent.childNodes;
      const at = siblings.indexOf(this);
      for (const node of nodes) {
        node.parent?.childNodes.splice(node.parent.childNodes.indexOf(node), 1);
        node.parent = this.parent;
      }
      siblings.splice(siblings.indexOf(this), 1, ...nodes);
      if (at < 0) throw new Error('not attached');
      this.parent = null;
    }
    querySelectorAll(tag) {
      const found = [];
      const walk = node => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 1 && child.tagName === tag.toUpperCase()) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
  }
  doc.createElement = tag => new Node(1, tag);
  doc.text = value => new Node(3, value);
  doc.el = (tag, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    Object.assign(node.attributes, attrs);
    node.append(...children.map(c => (typeof c === 'string' ? doc.text(c) : c)));
    return node;
  };
  return doc;
}

test('only http, https and mailto links stay links; relative links are the app’s own', () => {
  for (const href of [
    'https://example.com/menu',
    'http://example.com',
    'mailto:chef@example.com',
    '/notes/123',
    '?mode=details#notes',
    '//example.com/x'
  ]) {
    assert.equal(safeLinkHref(href, BASE), href, href);
  }
  for (const href of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ori://open',
    '',
    null
  ]) {
    assert.equal(safeLinkHref(href, BASE), '', String(href));
  }
});

test('a Markdown image becomes a link that says its alternative text', () => {
  assert.equal(
    imageAsLink({ href: 'https://example.com/duck.png', text: 'Roast duck' }),
    '<a href="https://example.com/duck.png">Roast duck</a>'
  );
  // The raw href cannot close the attribute.
  assert.equal(
    imageAsLink({ href: 'https://e.com/a"onmouseover="x', text: 'x' }),
    '<a href="https://e.com/a%22onmouseover=%22x">x</a>'
  );
  assert.equal(imageAsLink({ href: '', text: 'Only words' }), 'Only words');
  assert.equal(
    imageAsLink({ href: 'https://e.com/i.png', text: '' }),
    '<a href="https://e.com/i.png">https://e.com/i.png</a>'
  );
});

test('the sanitizer allows only what Markdown produces', () => {
  const config = replySanitizeConfig();
  for (const tag of [
    'script',
    'style',
    'iframe',
    'frame',
    'form',
    'input',
    'object',
    'embed',
    'img',
    'svg',
    'math',
    'link',
    'meta',
    'base'
  ]) {
    assert.ok(!config.ALLOWED_TAGS.includes(tag), tag);
  }
  for (const tag of [
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'strong',
    'em',
    'h1',
    'h6',
    'ul',
    'ol',
    'li',
    'code',
    'pre',
    'blockquote',
    'hr',
    'a',
    'br',
    'p'
  ]) {
    assert.ok(config.ALLOWED_TAGS.includes(tag), tag);
  }
  assert.deepEqual(config.ALLOWED_ATTR, ['href', 'title', 'align', 'start']);
  assert.equal(config.ALLOW_DATA_ATTR, false);
  assert.equal(config.RETURN_DOM_FRAGMENT, true);
  // Each call gets its own copy: nothing can widen the shared lists.
  config.ALLOWED_TAGS.push('script');
  assert.ok(!replySanitizeConfig().ALLOWED_TAGS.includes('script'));
  assert.ok(Object.isFrozen(REPLY_ALLOWED_TAGS) && Object.isFrozen(REPLY_ALLOWED_ATTR));
});

test('the vendored marked draws the Duck Course reply as a table, with images as links', () => {
  const marked = vendoredMarked();
  let sanitized = '';
  const win = {
    marked,
    document: { baseURI: BASE },
    DOMPurify: {
      isSupported: true,
      sanitize(html, config) {
        sanitized = html;
        assert.equal(config.RETURN_DOM_FRAGMENT, true);
        return { querySelectorAll: () => [] };
      }
    }
  };
  const reply = [
    'This looks like a good three-course duck dinner for four.',
    'Second line of the same paragraph.',
    '',
    '| Course | How I’d serve it |',
    '|---|:-:|',
    '| **Appetizer** | Duck rillettes |',
    '',
    '![Plated duck](https://example.com/duck.png)',
    '',
    '<img src=x onerror="alert(1)">'
  ].join('\n');
  assert.ok(renderReplyMarkdown(reply, { win }));
  assert.match(sanitized, /<table>/);
  assert.match(sanitized, /<th>Course<\/th>/);
  assert.match(sanitized, /<th align="center">How I’d serve it<\/th>/);
  assert.match(sanitized, /<strong>Appetizer<\/strong>/);
  // A single line break stays a line break (FR3).
  assert.match(sanitized, /dinner for four\.<br>Second line/);
  assert.match(sanitized, /<a href="https:\/\/example.com\/duck.png">Plated duck<\/a>/);
  // Markdown makes no image; raw HTML is left to the sanitizer, which has no <img>.
  assert.doesNotMatch(sanitized.replace('<img src=x onerror="alert(1)">', ''), /<img/);
  // The page's global marked is untouched by the reply's image rule.
  assert.match(marked.parse('![a](https://e.com/a.png)'), /<img/);
});

test('without the renderer or the sanitizer a reply is plain text, never unsanitized', () => {
  const marked = vendoredMarked();
  const purify = { isSupported: true, sanitize: () => ({ querySelectorAll: () => [] }) };
  assert.equal(renderReplyMarkdown('**x**', { win: { marked } }), null);
  assert.equal(renderReplyMarkdown('**x**', { win: { DOMPurify: purify } }), null);
  assert.equal(
    renderReplyMarkdown('**x**', { win: { marked, DOMPurify: { ...purify, isSupported: false } } }),
    null
  );
  assert.equal(
    renderReplyMarkdown('**x**', {
      win: {
        marked,
        DOMPurify: {
          sanitize() {
            throw new Error('broken');
          }
        }
      }
    }),
    null
  );
  // A sanitizer that hands back a string instead of nodes is not trusted.
  assert.equal(
    renderReplyMarkdown('**x**', { win: { marked, DOMPurify: { sanitize: () => '<b>x</b>' } } }),
    null
  );
  // An older marked without its own instances is not used.
  assert.equal(
    renderReplyMarkdown('**x**', {
      win: { marked: { parse: () => '<b>x</b>' }, DOMPurify: purify }
    }),
    null
  );
  assert.equal(renderReplyMarkdown('   ', { win: { marked, DOMPurify: purify } }), null);
});

test('sanitized links open in a new tab without access to Ori; unsafe ones become their text', () => {
  const doc = fakeDocument();
  const root = doc.el(
    'div',
    {},
    doc.el('p', {}, doc.el('a', { href: 'https://example.com' }, 'Recipe')),
    doc.el('p', {}, doc.el('a', { href: 'javascript:alert(1)' }, doc.el('strong', {}, 'Click'))),
    doc.el('p', {}, doc.el('a', {}, 'no href'))
  );
  finishReplyNodes(root, BASE);
  const [safe] = root.querySelectorAll('a');
  assert.equal(root.querySelectorAll('a').length, 1);
  assert.equal(safe.getAttribute('target'), '_blank');
  assert.equal(safe.getAttribute('rel'), 'noopener noreferrer');
  // The unsafe link's words, and their formatting, remain as text.
  assert.equal(root.childNodes[1].childNodes[0].tagName, 'STRONG');
  assert.equal(root.childNodes[1].textContent, 'Click');
  assert.equal(root.childNodes[2].textContent, 'no href');
});

test('a table is wrapped so it scrolls inside the reply', () => {
  const doc = fakeDocument();
  const table = doc.el('table', {}, doc.el('tr', {}, doc.el('th', {}, 'Course')));
  const root = doc.el('div', {}, table);
  finishReplyNodes(root, BASE);
  const wrapper = root.childNodes[0];
  assert.equal(wrapper.tagName, 'DIV');
  assert.equal(wrapper.className, REPLY_TABLE_CLASS);
  assert.equal(wrapper.childNodes[0], table);
});

test('a reply body shows Markdown when it can and plain text when it cannot', () => {
  const classes = new Set();
  const body = {
    style: {},
    attributes: {},
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: name => classes.delete(name)
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    replaceChildren(fragment) {
      this.children = fragment;
    }
  };
  assert.equal(fillReplyBody(body, '**plain**', { win: {} }), false);
  assert.equal(body.textContent, '**plain**');
  assert.ok(!classes.has('personal-assistant-message__body--markdown'));
  assert.ok(Object.hasOwn(body.attributes, 'data-reply-body'));

  const fragment = { querySelectorAll: () => [] };
  const win = {
    marked: vendoredMarked(),
    DOMPurify: { isSupported: true, sanitize: () => fragment }
  };
  assert.equal(fillReplyBody(body, '**bold**', { win }), true);
  assert.equal(body.children, fragment);
  assert.equal(body.style.whiteSpace, 'normal');
  assert.ok(classes.has('personal-assistant-message__body--markdown'));
});

test('the string form is the serialization of the sanitized, finished nodes', () => {
  const held = [];
  const owner = {
    createElement: tag => ({
      tag,
      innerHTML: '<p><strong>bold</strong></p>',
      append: node => held.push(node)
    })
  };
  const fragment = { ownerDocument: owner, querySelectorAll: () => [] };
  const win = {
    marked: vendoredMarked(),
    document: { baseURI: BASE },
    DOMPurify: { isSupported: true, sanitize: () => fragment }
  };
  assert.equal(renderReplyMarkdownHTML('**bold**', { win }), '<p><strong>bold</strong></p>');
  assert.deepEqual(held, [fragment]);

  // Plain text for the caller whenever there are no trusted nodes to serialize.
  assert.equal(renderReplyMarkdownHTML('**bold**', { win: { marked: win.marked } }), null);
  assert.equal(renderReplyMarkdownHTML('   ', { win }), null);
  const orphan = { querySelectorAll: () => [] };
  assert.equal(
    renderReplyMarkdownHTML('**x**', { win: { ...win, DOMPurify: { sanitize: () => orphan } } }),
    null
  );
  const unserializable = {
    ownerDocument: { createElement: () => ({ append() {} }) },
    querySelectorAll: () => []
  };
  assert.equal(
    renderReplyMarkdownHTML('**x**', {
      win: { ...win, DOMPurify: { sanitize: () => unserializable } }
    }),
    null
  );
});

test('the older chat thread renders a reply through the page global with the reply rules', async t => {
  // app.js is a classic script and reaches the module only through
  // window.OriReplyMarkdown. Load a second instance with a window present, as
  // the page does, and render through that global.
  let config = null;
  let html = '';
  const fragment = { querySelectorAll: () => [] };
  const previous = globalThis.window;
  globalThis.window = {
    marked: vendoredMarked(),
    document: { baseURI: BASE },
    DOMPurify: {
      isSupported: true,
      sanitize(markup, options) {
        html = markup;
        config = options;
        return fragment;
      }
    }
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  await import('./reply-markdown.js?legacy-thread');
  const global = globalThis.window.OriReplyMarkdown;
  assert.equal(typeof global.render, 'function');
  // mcp.js builds strings and reaches the string form through the same global.
  assert.equal(typeof global.html, 'function');

  const hostile = '**Hi** <style>body{display:none}</style>\n\n![x](/api/agents)';
  assert.equal(global.render(hostile), fragment);
  // The drawer's allowlist, not DOMPurify's default (which keeps style, img, form).
  assert.deepEqual(config, replySanitizeConfig());
  // Markdown images reach the sanitizer as links, so none can fire a request.
  assert.match(html, /<a href="\/api\/agents">x<\/a>/);
  assert.doesNotMatch(html, /<img/);
  // Nothing to render, or nothing to render with, is plain text for the caller.
  assert.equal(global.render('   '), null);
  delete globalThis.window.DOMPurify;
  assert.equal(global.render('**x**'), null);
});

test('a row keeps its stored text; a row drawn without it falls back to its words', () => {
  const row = { firstElementChild: { childNodes: [] } };
  rememberMessageText(row, '| a |\n|---|\n| **b** |');
  assert.equal(messageTextOf(row), '| a |\n|---|\n| **b** |');
  const author = { nodeType: 1, textContent: 'Duck Course Manager' };
  const words = { nodeType: 3, textContent: 'Plain words' };
  const actions = { nodeType: 1, textContent: 'Message actions' };
  assert.equal(
    messageTextOf({ firstElementChild: { childNodes: [author, words, actions] } }),
    'Plain words'
  );
  assert.equal(messageTextOf(null), '');
});

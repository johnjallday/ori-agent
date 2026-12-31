// Rows the workspace page draws in its manager's chat, on this device only.
// They are no messages: nothing stores or sends them. The drawer draws its
// thread again whenever it opens, so they go back in then.
let count = 0;

export function localThread({ manager, shown }) {
  let rows = [];
  const doc = globalThis.document;
  const transcript = () => globalThis.PersonalAssistantTranscript;

  function node(tag, text = '', style = '') {
    const el = doc.createElement(tag);
    el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  function button(label, fn, style = 'documents-talk__quiet') {
    const control = node('button', label, style);
    control.type = 'button';
    control.onclick = fn;
    return control;
  }
  const primary = (label, fn) =>
    button(label, fn, 'btn btn-primary personal-assistant-message__offer-send');
  const choice = (label, fn) => button(label, fn, 'documents-talk__choice');
  function group(style, ...controls) {
    const box = node('div', '', `documents-talk__${style}`);
    box.append(...controls);
    return box;
  }

  function author() {
    const line = node('p', '', 'personal-assistant-message__author');
    const face = node('span', '', 'personal-assistant-message__author-avatar');
    face.setAttribute('aria-hidden', 'true');
    face.innerHTML =
      globalThis.PersonalAssistantPanel?.avatarMarkup?.(manager.name, manager.appearance, 20) || '';
    line.append(face, node('span', manager.name));
    return line;
  }
  // Another conversation can be open by the time an answer arrives. The row
  // then waits until the owner comes back to this one.
  function place(row) {
    if (shown()) globalThis.OriAskRouting?.appendContextEvent?.(row);
  }
  function insert(row) {
    rows.push(row);
    transcript()?.send?.();
    place(row);
    return row;
  }
  function message(role, content, style = '') {
    const row = node('div', '', `documents-talk documents-talk--${role} ${style}`.trim());
    row.dataset.messageRole = role === 'owner' ? 'user' : 'assistant';
    const bubble = node('div', '', 'documents-talk__bubble');
    if (role === 'manager') bubble.append(author());
    bubble.append(...content);
    row.append(bubble);
    insert(row);
    if (role === 'manager' && row.isConnected) transcript()?.reply?.(row);
    return row;
  }

  return {
    node,
    button,
    primary,
    choice,
    group,
    say: (...content) =>
      message(
        'manager',
        content.map(part => (typeof part === 'string' ? node('p', part) : part))
      ),
    // A card the owner acts on. It takes focus as a whole, so a held Enter key
    // never answers the next question.
    card(content, label) {
      const row = message('manager', content, 'documents-talk--wide');
      const bubble = row.firstElementChild;
      bubble.tabIndex = -1;
      bubble.setAttribute('role', 'group');
      if (typeof label === 'string') bubble.setAttribute('aria-label', label);
      else {
        label.id ||= `documents-talk-${++count}`;
        bubble.setAttribute('aria-labelledby', label.id);
      }
      return row;
    },
    owner: text => message('owner', [doc.createTextNode(text)]),
    // What an answer turned into, close under it.
    note(title, text, control, quiet = false) {
      const row = node('div', '', `documents-talk__noted${quiet ? ' is-quiet' : ''}`);
      const words = node('span', '');
      words.append(node('b', title), node('span', text));
      row.append(words, ...(control ? [control] : []));
      return insert(row);
    },
    remove(row) {
      rows = rows.filter(other => other !== row);
      row?.remove();
    },
    // A card that was dealt with stays as text.
    settle(row) {
      for (const part of row.querySelectorAll(
        ['choices', 'row', 'under', 'names', 'how', 'status']
          .map(name => `.documents-talk__${name}`)
          .join()
      ))
        part.remove();
      row.classList.remove('documents-talk--wide');
      row.firstElementChild.removeAttribute('tabindex');
    },
    // Chat may have moved on since this card was drawn. `quiet` leaves the
    // view on the reply that just arrived.
    raise(row, quiet = false) {
      if (!rows.includes(row) || row === row.parentElement?.lastElementChild) return;
      if (row.contains(doc.activeElement)) return;
      rows = [...rows.filter(other => other !== row), row];
      if (!quiet) transcript()?.send?.();
      place(row);
      if (!quiet) transcript()?.reply?.(row);
    },
    // Someone who types their answers keeps their place in the message box.
    focus(row) {
      const at = doc.activeElement;
      if (row?.isConnected && at?.tagName !== 'TEXTAREA' && at?.tagName !== 'INPUT')
        row.firstElementChild.focus({ preventScroll: true });
    },
    has: row => rows.includes(row),
    keep(wanted) {
      rows = rows.filter(wanted);
    },
    draw() {
      const at = doc.activeElement;
      const lost = !at || at === doc.body;
      for (const row of rows) place(row);
      return lost;
    },
    clear() {
      const any = rows.some(row => row.isConnected);
      for (const row of rows) row.remove();
      rows = [];
      return any;
    }
  };
}

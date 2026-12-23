// Server-authored tool requests. Never turn message text (including imported
// history) into controls, or interpret tool names, values or errors as markup.
(() => {
  'use strict';
  const add = (parent, tag, text = '') => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };

  // "last talked yesterday", from the date the server read in Beeper.
  function lastTalked(value) {
    const at = value ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime())) return '';
    const midnight = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const now = new Date();
    const days = Math.round((midnight(now) - midnight(at)) / 86400000);
    if (days <= 0) return 'last talked today';
    if (days === 1) return 'last talked yesterday';
    if (days < 7) return `last talked ${days} days ago`;
    const year = at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' };
    return `last talked ${at.toLocaleDateString(undefined, { month: 'long', day: 'numeric', ...year })}`;
  }

  // One message to one person. The words and the pick are this page's until the
  // press: draft keeps them while the card is drawn again.
  function messageBody(section, card, draft) {
    const message = card.calls[0].message;
    const people = message.people || [];
    const waiting = card.state === 'Waiting' && !message.asking;
    const controls = [];
    const about = person =>
      [person.app, lastTalked(person.last_talked)].filter(Boolean).join(' · ');
    // Once a press counted, the card says who it goes to, not this page's pick:
    // the press may have come from another tab.
    const chosen = waiting ? (draft.person ?? message.person) : message.person;
    add(section, 'h4', waiting ? 'Review message' : 'Message');
    if (waiting && people.length > 1) {
      const choice = add(section, 'fieldset');
      choice.className = 'mb-2';
      const legend = add(choice, 'legend', `Which ${message.asked || 'one'}?`);
      legend.className = 'fs-6 mb-1';
      for (const person of people) {
        const label = add(choice, 'label');
        label.className = 'd-flex gap-2 align-items-baseline mb-1';
        const radio = add(label, 'input');
        radio.type = 'radio';
        radio.name = `message-to-${card.id}`;
        radio.value = person.key;
        radio.checked = person.key === chosen;
        controls.push(radio);
        radio.addEventListener('change', () => {
          draft.person = person.key;
        });
        const words = add(label, 'span');
        words.style.overflowWrap = 'anywhere';
        add(words, 'strong', person.name);
        add(words, 'span', ` · ${about(person)}`);
      }
    } else {
      const to = add(section, 'p', 'To ');
      to.className = 'mb-2';
      to.style.overflowWrap = 'anywhere';
      const person = people.find(one => one.key === chosen);
      add(to, 'strong', person ? person.name : message.asked || 'nobody picked');
      if (person) add(to, 'span', ` · ${waiting ? about(person) : person.app}`);
    }
    if (waiting && message.partial)
      add(section, 'small', 'Ori did not look through older chats.').className = 'd-block mb-2';
    if (!waiting) {
      const words = add(section, 'p', message.text);
      words.style.whiteSpace = 'pre-wrap';
      words.style.overflowWrap = 'anywhere';
      return controls;
    }
    const box = add(section, 'textarea');
    box.className = 'form-control mb-1';
    box.rows = 3;
    box.maxLength = message.max_text;
    box.value = draft.text ?? message.text;
    box.setAttribute('aria-label', 'Message');
    box.addEventListener('input', () => {
      draft.text = box.value;
    });
    const limit = Number(message.max_text).toLocaleString();
    add(section, 'small', `Text only, up to ${limit} characters.`).className = 'd-block mb-2';
    controls.push(box);
    return controls;
  }

  // What a message card says under its words.
  function messageLine(card) {
    const { line, asking, asks_beeper: asksBeeper } = card.calls[0].message;
    if (asking) return 'Waiting for your yes on Beeper’s page. This message goes right after it.';
    if (line) return line;
    if (card.state === 'Waiting')
      return asksBeeper
        ? 'Nothing leaves until you press Send. Beeper then asks you once whether Ori may send.'
        : 'Nothing leaves until you press Send.';
    if (card.state === 'Running') return 'Sending…';
    return ['Not sent.', card.notice].filter(Boolean).join(' ');
  }

  function mount(host, initial, onReply) {
    if (!host || !initial?.id || !Array.isArray(initial.calls)) return;
    const section = document.createElement('section');
    section.className = 'modern-card p-3 mb-2';
    const isMessage = initial.calls.length === 1 && Boolean(initial.calls[0].message);
    section.setAttribute('aria-label', isMessage ? 'Message to send' : 'Connected tool request');
    host.append(section);
    let pending = false;
    let told = false;
    let timer;
    let statusLine;
    let draft = {};
    let approvalURL = ''; // Beeper's own page, while a pressed message waits for it
    async function answer(choice, words) {
      const response = await fetch('/api/chat/write-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Session-ID': initial.session_id },
        body: JSON.stringify({ id: initial.id, choice, ...words })
      });
      if (!response.ok) {
        const said = isMessage ? await response.json().catch(() => ({})) : {};
        throw new Error(said.message || 'Could not read this request. Reopen the conversation.');
      }
      const data = await response.json();
      approvalURL = data.approval_url || '';
      return data;
    }
    function draw(card) {
      clearTimeout(timer);
      // A card drawn again by its own polling must not interrupt typing.
      const typing = isMessage && section.querySelector?.('textarea:focus');
      const caret = typing ? [typing.selectionStart, typing.selectionEnd] : null;
      section.replaceChildren();
      if (isMessage) {
        drawMessage(card);
        const box = caret && section.querySelector('textarea');
        box?.focus({ preventScroll: true });
        box?.setSelectionRange(...caret);
        watch(card);
        return;
      }
      const waiting = card.state === 'Waiting';
      const count = card.calls.length;
      const setup = count === 1 && card.calls[0].setup;
      const action = setup?.action === 'install' ? 'Install' : 'Connect';
      const title = action === 'Install' ? 'Install a plugin' : 'Connect a server';
      add(
        section,
        'h4',
        setup
          ? `${title} · ${card.state}`
          : waiting
            ? `${card.agent} wants to make ${count} ${count === 1 ? 'change' : 'changes'}`
            : `${card.agent} · ${card.state}`
      );
      const list = add(section, setup ? 'div' : 'ol', '');
      list.style.maxHeight = '45vh';
      list.style.overflow = 'auto';
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      const working = `${action === 'Install' ? 'Installing' : 'Connecting'} and checking the server…`;
      status.textContent = card.notice || (setup && card.state === 'Running' ? working : '');
      const button = (parent, label, choice, primary = false) => {
        const b = add(parent, 'button', label);
        b.type = 'button';
        b.className = primary ? 'btn btn-primary btn-sm ms-2' : 'btn btn-outline-secondary btn-sm';
        b.addEventListener('click', async () => {
          if (pending) return;
          pending = true;
          clearTimeout(timer);
          for (const control of section.querySelectorAll('button')) control.disabled = true;
          status.textContent = setup && choice === 'confirm' ? working : 'Sending decision…';
          try {
            const data = await answer(choice);
            const current = data.write_card?.id === initial.id ? data : await answer('status');
            if (!section.isConnected) return;
            draw(current.write_card);
            if (onReply && data.conversation?.stored) await onReply(data);
            else if (data.write_card && data.write_card.id !== card.id)
              mount(host, data.write_card, onReply);
            else if (!data.write_card && data.response) add(host, 'p', data.response);
          } catch (error) {
            status.textContent = error.message || 'Reopen this conversation to see the result.';
          } finally {
            pending = false;
          }
        });
      };
      const choices = new Set();
      for (const call of card.calls) {
        const item = add(list, setup ? 'div' : 'li', '');
        if (setup) {
          item.style.overflowWrap = 'anywhere';
          if (setup.action === 'install') {
            const icon = window.PluginLifecycle?.icon?.(setup);
            if (icon) item.append(icon);
          }
          add(item, 'strong', [setup.name, setup.version].filter(Boolean).join(' '));
          add(item, 'p', `From: ${setup.source}`);
          if (setup.action === 'install') {
            add(
              item,
              'p',
              setup.reviewed ? 'On Ori’s reviewed list.' : 'Not on Ori’s reviewed list.'
            );
            if (setup.installed)
              add(item, 'p', 'Already installed. This will not update the plugin.');
          }
          add(item, 'p', 'Runs on this Mac, with your access:');
          for (const command of setup.commands) {
            const pre = add(item, 'pre', command);
            pre.style.whiteSpace = 'pre-wrap';
            pre.style.overflowWrap = 'anywhere';
          }
          for (const [key, label] of [
            ['skills', 'Skills (not given to the agent)'],
            ['unsupported', 'Not supported'],
            ['warnings', 'Warnings']
          ]) {
            if (setup[key]?.length) add(item, 'p', `${label}: ${setup[key].join('; ')}`);
          }
          const steps = add(item, 'ol', '');
          if (setup.action === 'install' && !setup.installed)
            add(steps, 'li', 'Install and enable the plugin on this Mac.');
          if (setup.action === 'install' && setup.installed)
            add(steps, 'li', 'Use the installed copy. Enable it if it is switched off.');
          add(steps, 'li', `Connect to ${setup.workspace} and check that the server answers.`);
          add(steps, 'li', `Give ${card.agent} access. Other agents are not changed.`);
          add(item, 'p', 'Tools that delete start switched off.');
          if (call.error) add(item, 'p', call.error);
          continue;
        }
        add(item, 'strong', `${call.connection} · ${call.tool}`);
        if (call.can_delete) add(item, 'p', 'This tool can delete');
        const pre = add(item, 'pre', call.arguments);
        pre.style.whiteSpace = 'pre-wrap';
        pre.style.overflowWrap = 'anywhere';
        for (const path of call.locations || []) add(item, 'p', `Location: ${path}`);
        if (call.error || call.state !== 'Waiting')
          add(item, 'p', [call.state, call.error].filter(Boolean).join(': '));
        if (
          waiting &&
          call.read_choice &&
          !choices.has(call.read_choice) &&
          call.state === 'Waiting'
        ) {
          choices.add(call.read_choice);
          button(item, 'This tool only reads, don’t ask again', call.read_choice);
        }
      }
      window.PersonalAssistantConversation?.renderServerReads?.(section, card.server_reads);
      section.append(status);
      if (waiting) {
        button(section, 'Decline', 'decline');
        button(section, setup ? action : 'Confirm', 'confirm', true);
      }
      watch(card);
    }
    function drawMessage(card) {
      const message = card.calls[0].message;
      const waiting = card.state === 'Waiting';
      const controls = messageBody(section, card, draft);
      window.PersonalAssistantConversation?.renderServerReads?.(section, card.server_reads);
      const status = add(section, 'p', messageLine(card));
      statusLine = status;
      status.className = 'mb-2';
      status.setAttribute('role', 'status');
      // The Contacts station's list and its count follow a message that was sent.
      if (card.state === 'Sent' && !told && initial.state !== 'Sent') {
        told = true;
        document.dispatchEvent?.(new CustomEvent('ori:message-sent'));
      }
      if (!waiting) return;
      const row = add(section, 'div');
      row.className = 'd-flex flex-wrap gap-2 align-items-center';
      const look = 'btn btn-outline-secondary btn-sm';
      const button = (label, act, className = look) => {
        const b = add(row, 'button', label);
        b.type = 'button';
        b.className = className;
        b.addEventListener('click', act);
        controls.push(b);
        return b;
      };
      const link = (label, href, newTab) => {
        const a = add(row, 'a', label);
        a.className = look;
        a.href = href;
        if (newTab) {
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
        }
      };
      // One press at a time. After a request that failed on the way to Ori the
      // card is read again: the press may have counted all the same.
      const press = async (doing, act, after = '') => {
        if (pending) return;
        pending = true;
        clearTimeout(timer);
        for (const control of controls) control.disabled = true;
        status.textContent = doing;
        let next = card;
        let said = after;
        try {
          next = (await act()) || card;
        } catch (error) {
          said =
            error instanceof TypeError
              ? 'Ori did not answer. Open this conversation again to see how it went.'
              : error.message;
          next = await answer('status').then(
            data => data.write_card || card,
            () => card
          );
        }
        pending = false;
        if (!section.isConnected) return;
        draw(next);
        if (said && next.state === 'Waiting' && !next.calls[0].message.asking)
          statusLine.textContent = said;
        focusCard();
      };
      const send = () => {
        const person = draft.person ?? message.person ?? '';
        const text = draft.text ?? message.text;
        const problem = !person
          ? 'Pick who it goes to first.'
          : text.trim()
            ? ''
            : 'Write a message first.';
        if (problem) {
          status.textContent = problem;
          return;
        }
        // The browser opens a tab only with the press itself, so it opens before
        // Ori has the address of Beeper's page.
        const tab = message.asks_beeper ? window.open('', '_blank') : null;
        if (tab) tab.opener = null;
        void press('Sending…', async () => {
          let data = {};
          try {
            data = await answer('send', { person, text });
          } finally {
            if (!data.approval_url) tab?.close();
          }
          if (data.approval_url) tab?.location.replace(data.approval_url);
          draft = {}; // the card holds the pressed words now
          return data.write_card;
        });
      };
      const ask = path => async () => {
        const response = await fetch(path, { method: 'POST' });
        if (response.ok) return null;
        const said = await response.json().catch(() => ({}));
        throw new Error(said.message || 'Ori could not do that. Try again.');
      };
      if (message.asking) {
        if (approvalURL) link('Show Beeper’s page', approvalURL, true);
      } else {
        button('Send', send, 'btn btn-primary btn-sm');
        if (message.fix === 'open')
          button('Open Beeper', () =>
            press(
              'Opening Beeper…',
              ask('/api/contacts/open-beeper'),
              'Press Send once Beeper is open.'
            )
          );
        if (message.fix === 'unlock')
          button('Unlock', () =>
            press('Unlocking…', ask('/api/contacts/unlock'), 'The vault is open. Press Send.')
          );
        if (message.fix === 'station' && message.station) link('Open Contacts', message.station);
      }
      button('Cancel', () =>
        press('Cancelling…', async () => (await answer('decline')).write_card)
      );
    }
    // Drawing replaces the controls; keyboard focus stays on the card.
    function focusCard() {
      section.tabIndex = -1;
      section.focus?.({ preventScroll: true });
    }
    // Another tab, a new message or a restart can settle this card. Polling
    // is display-only and ends when the view is removed or the card settles.
    function watch(card) {
      if (card.state === 'Waiting' || card.state === 'Running') {
        const asking = isMessage && card.calls[0].message.asking;
        const every = asking ? 2000 : 4000;
        const refresh = async () => {
          if (!section.isConnected || pending) return;
          const page = approvalURL;
          try {
            const data = await answer('status');
            if (
              !pending &&
              section.isConnected &&
              (page !== approvalURL || JSON.stringify(card) !== JSON.stringify(data.write_card))
            ) {
              draw(data.write_card);
              return;
            }
          } catch (_) {
            /* A temporarily unavailable server never runs a call. */
          }
          if (!pending && section.isConnected) timer = setTimeout(refresh, every);
        };
        // A card that was saved while it waited does not hold that page's address.
        timer = setTimeout(refresh, asking && !approvalURL ? 0 : every);
      }
    }
    draw(initial);
    return section;
  }
  // Inline surfaces with no selected session adopt the conversation the host
  // created for their card. Their next message then withdraws that card, not
  // a request belonging to another workspace or agent.
  const conversations = new Map();
  const key = payload =>
    JSON.stringify([payload?.route_context?.workspace_id || '', payload?.agent_name || '']);
  function implicitHeaders(payload) {
    const id = conversations.get(key(payload));
    return id ? { 'X-Session-ID': id } : {};
  }
  function remember(payload, card) {
    if (card?.session_id && card.workspace_id === payload?.route_context?.workspace_id)
      conversations.set(key(payload), card.session_id);
  }
  window.OriWriteCard = { mount, implicitHeaders, remember };
})();

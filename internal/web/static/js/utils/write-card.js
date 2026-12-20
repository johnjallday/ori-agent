// Server-authored tool requests. Never turn message text (including imported
// history) into controls, or interpret tool names, values or errors as markup.
(() => {
  'use strict';
  function mount(host, initial, onReply) {
    if (!host || !initial?.id || !Array.isArray(initial.calls)) return;
    const section = document.createElement('section');
    section.className = 'modern-card p-3 mb-2';
    section.setAttribute('aria-label', 'Connected tool request');
    host.append(section);
    let pending = false;
    let timer;
    async function answer(choice) {
      const response = await fetch('/api/chat/write-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Session-ID': initial.session_id },
        body: JSON.stringify({ id: initial.id, choice })
      });
      if (!response.ok) throw new Error('Could not read this request. Reopen the conversation.');
      return response.json();
    }
    function draw(card) {
      clearTimeout(timer);
      section.replaceChildren();
      const add = (parent, tag, text) => {
        const el = document.createElement(tag);
        el.textContent = text;
        parent.append(el);
        return el;
      };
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
      // Another tab, a new message or a restart can settle this card. Polling
      // is display-only and ends when the view is removed or the card settles.
      if (waiting || card.state === 'Running') {
        const refresh = async () => {
          if (!section.isConnected || pending) return;
          try {
            const data = await answer('status');
            if (
              !pending &&
              section.isConnected &&
              JSON.stringify(card) !== JSON.stringify(data.write_card)
            ) {
              draw(data.write_card);
              return;
            }
          } catch (_) {
            /* A temporarily unavailable server never runs a call. */
          }
          if (!pending && section.isConnected) timer = setTimeout(refresh, 4000);
        };
        timer = setTimeout(refresh, 4000);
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

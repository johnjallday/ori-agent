import { button, memoryDialog, memoryRequest, node } from './memory-dialog.js';

const knowledge = '/api/personal-assistant/knowledge';

export function exportChoices(items) {
  if (!Array.isArray(items)) throw new Error('Memory unavailable');
  return items.filter(
    item =>
      item?.state === 'approved' &&
      item.scope === 'personal_hq' &&
      !item.review_unavailable &&
      item.id &&
      item.revision_id &&
      Number.isSafeInteger(item.version) &&
      item.text &&
      !['file_janitor', 'setup_batch'].includes(item.source_kind)
  );
}

export function openMemoryExport() {
  const { dialog, show, cancel, status } = memoryDialog('Use with another AI');
  const intro = node(
    'p',
    'Choose the facts to take with you. Your profile, My Notes, workspace entries, connected sources and chats stay out.'
  );
  const snapshot = node(
    'p',
    'Copies are independent. Editing or forgetting a fact in Ori won’t change earlier copies. Nothing is sent to another AI.',
    'reviewed-knowledge-footnote'
  );

  async function load() {
    show('Use with another AI', [intro], []);
    status.textContent = 'Checking your approved facts…';
    try {
      const facts = exportChoices((await memoryRequest(knowledge)).items);
      if (!facts.length) {
        status.textContent = 'No approved facts to share yet. Add one in My Memory.';
        return;
      }
      choose(facts);
    } catch {
      show('Memory unavailable', [intro], [button('Try again', load)]);
      status.textContent =
        'Could not check your current approvals. Open Global memory in Profile to review setup.';
    }
  }

  function choose(facts, checked = new Set()) {
    const list = node('div', '', 'memory-choices');
    const copy = button('Preview text', () => preview(), true);
    const folder = button('Save a folder…', () => destination());
    function update() {
      folder.disabled = !checked.size;
      copy.disabled = !checked.size;
      status.textContent = checked.size + ' of ' + facts.length + ' selected';
    }
    for (const fact of facts) {
      const label = node('label');
      const input = node('input');
      input.type = 'checkbox';
      input.checked = checked.has(fact);
      input.onchange = () => {
        if (input.checked) checked.add(fact);
        else checked.delete(fact);
        update();
      };
      label.append(input, node('span', fact.text));
      list.append(label);
    }
    show('Use with another AI', [intro, list, snapshot], [copy, folder]);
    update();

    function selection() {
      return facts
        .filter(fact => checked.has(fact))
        .map(({ id, version, revision_id }) => ({ id, version, revision_id }));
    }

    function destination() {
      const label = node('label', 'Or paste the path to an existing folder');
      const input = node('input', '', 'form-control my-2');
      input.type = 'text';
      input.placeholder = '~/Documents';
      label.append(input);
      const back = button('Back', () => choose(facts, checked));
      const pick = button('Choose folder…', () => review(''), true);
      const typed = button('Preview folder', () => review(input.value.trim()));
      typed.disabled = true;
      input.oninput = () => {
        typed.disabled = !input.value.trim();
      };
      const disclosure = node(
        'p',
        'Ori creates a new Ori Memory folder with one file, About me.md. Saving gives Ori no ongoing access.'
      );
      show('Where should the copy go?', [disclosure, label, snapshot], [pick, typed, back]);

      async function review(path) {
        back.disabled = pick.disabled = typed.disabled = input.disabled = true;
        status.textContent = 'Checking the destination…';
        try {
          const result = await memoryRequest(knowledge + '/folder-preview', {
            selected: selection(),
            path
          });
          if (!dialog.open) return;
          if (result.cancelled) {
            status.textContent = 'No folder chosen. Nothing was saved.';
            return;
          }
          if (!result.token || !result.path || !result.markdown) throw new Error();
          const save = button(
            'Save folder',
            async () => {
              save.disabled = change.disabled = cancel.disabled = true;
              dialog.oncancel = event => event.preventDefault();
              status.textContent = 'Checking your selection and saving…';
              try {
                const response = await memoryRequest(knowledge + '/folder-save', {
                  token: result.token
                });
                if (response.saved !== true) throw new Error();
                show('Folder saved', [node('p', result.path), snapshot], []);
                cancel.textContent = 'Done';
              } catch (error) {
                if (error.status === 409) return changed();
                status.textContent = error.status
                  ? error.message
                  : 'Could not confirm the save. Check the destination before trying again.';
                change.disabled = false;
              } finally {
                cancel.disabled = false;
                dialog.oncancel = null;
              }
            },
            true
          );
          const change = button('Change folder', destination);
          show(
            'Review About me.md',
            [
              node('p', result.path),
              node('p', result.warning),
              node('pre', result.markdown),
              snapshot
            ],
            [save, change]
          );
        } catch (error) {
          if (error.status === 409) return changed();
          status.textContent = error.status
            ? error.message
            : 'Could not check that folder. Try again.';
          input.focus();
        } finally {
          back.disabled = pick.disabled = input.disabled = false;
          typed.disabled = !input.value.trim();
        }
      }
    }

    async function preview() {
      const selected = selection();
      const request = () => memoryRequest(knowledge + '/export', { selected });
      const back = button('Back', () => choose(facts, checked));
      show('Review your copy', [], []);
      status.textContent = 'Checking these facts…';
      let text;
      try {
        text = (await request()).text;
        if (!text) throw new Error();
      } catch {
        return changed();
      }
      if (!dialog.open) return;
      const confirm = button(
        'Copy text',
        async () => {
          back.disabled = confirm.disabled = true;
          status.textContent = 'Rechecking your selection…';
          try {
            if ((await request()).text !== text) return changed();
          } catch {
            return changed();
          }
          if (!dialog.open) return;
          try {
            await navigator.clipboard.writeText(text);
            show('Copied to clipboard', [node('pre', text), snapshot], []);
            cancel.textContent = 'Done';
          } catch {
            status.textContent = 'Could not copy. Allow clipboard access, then try again.';
            confirm.textContent = 'Retry copy';
            back.disabled = confirm.disabled = false;
          }
        },
        true
      );
      show(
        'Review your copy',
        [node('p', 'This is exactly what will go on your clipboard.'), node('pre', text), snapshot],
        [confirm, back]
      );
    }
  }

  function changed() {
    show(
      'Review again',
      [
        node(
          'p',
          'A fact changed or could not be verified. Choose again from your current approvals.'
        )
      ],
      [button('Review current facts', load, true)]
    );
  }
  void load();
}

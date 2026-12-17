// Catalog access is separate from both the interview and the default-folder
// consent. Only this dialog and the Studio catalog handle the local path.
import { setUpURL } from './home-resource-workspaces.js';
import { ResourceCatalogClient, sourceStateWords } from './resource-catalog.js';

// Never adopt another tab's revision while keeping unsaved answers on screen.
export async function currentStudioView(panel, target = panel.view.studio_folder) {
  const view = await panel.request();
  const folder = view.studio_folder;
  if (
    view.read_only ||
    view.revision !== panel.view.revision ||
    !folder ||
    folder.category !== target.category ||
    (target.studio_id && folder.studio_id !== target.studio_id)
  ) {
    const error = Error('Your studio changed. Reload before continuing.');
    error.code = 'home_profile_changed';
    throw error;
  }
  return view;
}

function checked(result, fallback) {
  if (!result.ok) throw Error(result.body?.message || fallback);
  return result.body;
}

export async function reviewTemplateFolder(client, category, path) {
  const { folder, warning_note } = checked(
    await client.addFolder(category, path),
    'The folder could not be added.'
  );
  const review = checked(await client.reviewSources(), 'The folder could not be reviewed.');
  // Never use a label or a path to guess which source was just registered.
  const source = review.sources?.find(s => s.source_id === folder?.id);
  if (
    !folder?.id ||
    !folder.path ||
    folder.category !== category ||
    !review.review_token ||
    !review.installation?.label ||
    !source?.folder ||
    source.category !== category ||
    source.access !== 'file'
  )
    throw Error('The catalog did not return this template folder. Review it in the Studio.');
  if (source.state !== 'ready')
    throw Error(sourceStateWords(source.state) || 'This folder is unavailable.');
  return { folder, warning_note, review, source };
}

export async function inspectTemplateFolder(
  client,
  { review, source },
  { onRunning, isOpen } = {}
) {
  // No default sources, previously approved folders or other categories.
  let { operation } = checked(
    await client.approveSources(review.review_token, [source.source_id]),
    'Check the Studio catalog before trying again.'
  );
  if (operation?.state === 'running') onRunning?.();
  while (operation?.state === 'running') {
    await new Promise(resolve => setTimeout(resolve, 600));
    if (isOpen && !isOpen()) return;
    const url = client.api(`/inspections/${encodeURIComponent(operation.id)}`);
    operation = checked(
      await client.request(url),
      'Check inspection progress in the Studio.'
    ).operation;
  }
  const result = operation?.sources?.find(s => s.source_id === source.source_id);
  if (operation?.state !== 'published' || !['complete', 'partial'].includes(result?.state))
    throw Error('The inspection did not finish. Check the folder in the Studio catalog.');
}

export function openTemplateFolder(panel, { node, action }) {
  let target = panel.view.studio_folder;
  let client;
  let busy = false;
  let refresh = false;
  const dialog = node('dialog', '', 'studio-interview');
  dialog.setAttribute('aria-labelledby', 'studioFolderTitle');
  const title = node('h2');
  title.id = 'studioFolderTitle';
  title.tabIndex = -1;
  const body = node('div', '', 'studio-answer');
  const message = node('p', '', 'studio-message');
  message.setAttribute('role', 'alert');
  const footer = node('footer');
  const cancel = action('Not now', () => dialog.close());
  dialog.append(node('small', target.label), title, body, message, footer);
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  function screen(heading, ...content) {
    title.textContent = heading;
    body.replaceChildren(...content);
    footer.replaceChildren(cancel);
    message.textContent = '';
    dialog.scrollTop = 0;
    title.focus();
  }
  function button(label, work, primary = true) {
    return action(
      label,
      async () => {
        if (busy) return;
        busy = dialog.inert = true;
        message.textContent = '';
        try {
          await work();
        } catch (error) {
          message.textContent = error.message;
        } finally {
          busy = dialog.inert = false;
          if (dialog.open) title.focus({ preventScroll: true });
        }
      },
      primary
    );
  }
  function choose() {
    client = new ResourceCatalogClient({
      workspaceId: target.studio_id,
      fetchImpl: panel.fetchImpl
    });
    const input = node('input', '', 'form-control');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.addEventListener('input', () => {
      message.textContent = '';
    });
    const label = node('label', 'Folder path on this computer', 'studio-field');
    label.append(input);
    const browse = button(
      'Choose folder…',
      async () => {
        const result = await client.pickFolder();
        if (result.ok && result.body?.selected && result.body.path) input.value = result.body.path;
        else if (!result.ok || !result.body?.success)
          message.textContent = result.body?.note || 'Type or paste the folder path instead.';
      },
      false
    );
    screen(
      'Choose a template folder',
      node(
        'p',
        `Choose a folder or paste its path. ${target.label} saves the location on this computer. Adding it doesn’t read its contents.`
      ),
      browse,
      label
    );
    footer.append(
      button('Add and review', async () => {
        const path = input.value.trim();
        if (!path) throw Error('Choose a folder or paste its path first.');
        await currentStudioView(panel, target);
        const scope = await reviewTemplateFolder(client, target.category, path);
        review(scope);
      })
    );
  }
  function review(scope) {
    const { source, folder, review: disclosure, warning_note } = scope;
    screen(
      'Review template access',
      node('p', `${disclosure.installation.label} · ${source.category_label}: ${source.label}`),
      node('strong', folder.path)
    );
    if (warning_note) body.append(node('p', warning_note));
    if (source.detail) body.append(node('p', source.detail));
    if (disclosure.replaces_installation)
      body.append(
        node(
          'p',
          'This replaces the previously approved installation. Its results stay as history.'
        )
      );
    body.append(
      node(
        'p',
        'Only this folder will be inspected. Ori reads names and limited details without opening, applying or changing templates. Assistants in this Base’s projects can look up the results.'
      ),
      node(
        'p',
        'The Studio catalog will supply your template choices instead of any earlier list. Remove the folder there to withdraw access.'
      ),
      node(
        'p',
        source.approved
          ? 'Already approved. Not now skips another inspection.'
          : 'Not now leaves the folder saved but does not approve a read.'
      )
    );
    footer.append(
      button('Approve and inspect', async () => {
        await currentStudioView(panel, target);
        refresh = true;
        // Remove the single-use approval button before posting. Only offer
        // to leave the inspection running once the Studio accepts it.
        screen('Approving folder…');
        cancel.textContent = 'Return to templates';
        try {
          await inspectTemplateFolder(client, scope, {
            onRunning() {
              screen(
                'Inspecting templates…',
                node(
                  'p',
                  'You can return to setup. Check the Studio catalog for progress or to cancel.'
                )
              );
              busy = dialog.inert = false;
              cancel.focus();
            },
            isOpen: () => dialog.open
          });
        } catch (error) {
          screen('Check the Studio catalog');
          throw error;
        }
        if (dialog.open) dialog.close();
      })
    );
  }
  if (target.studio_id) choose();
  else {
    const link = node('a', `Set up ${target.label} ↗`);
    link.href = setUpURL(target.template_id, panel.workspaceId);
    link.target = '_blank';
    link.rel = 'noopener';
    screen(
      'Use a custom template folder',
      node(
        'p',
        `Custom folders are managed by ${target.label}. Review its setup in a new tab, then return here. Setup alone does not read templates.`
      ),
      link
    );
    footer.append(
      button('Continue to folder', async () => {
        const view = await currentStudioView(panel, target);
        if (!view.studio_folder.studio_id) throw Error(`Finish setting up ${target.label} first.`);
        target = view.studio_folder;
        refresh = true;
        choose();
      })
    );
  }
  document.body.append(dialog);
  dialog.showModal();
  title.focus();
  return new Promise(resolve =>
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(refresh ? target : null);
      },
      { once: true }
    )
  );
}

// A modal over the existing map: no navigation, no second map or saved camera.
const base = (workspace, link) =>
  `/api/workspaces/${encodeURIComponent(workspace)}/directories/${encodeURIComponent(link)}`;

export async function readDesktop(workspace, link, signal) {
  try {
    const res = await fetch(`${base(workspace, link)}/desktop`, { cache: 'no-store', signal });
    if (res.ok) return await res.json();
  } catch {
    // Failed and cancelled checks must never look like an empty Desktop.
  }
  return { status: 'Unavailable' };
}

export function openDesktopWorkbench({ workspace, dir, files, report, back }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'desktop-bench';
  dialog.setAttribute('aria-labelledby', 'desktop-bench-title');
  dialog.innerHTML = `<header><div class="desktop-desk" aria-hidden="true"><img alt="" src="/characters/operations-keeper/static.svg"><i></i></div>
    <div><small>Desktop Manager</small><h2 id="desktop-bench-title">Desktop workbench</h2>
    <strong role="status">Checking…</strong></div></header>
    <section></section><footer><button data-files>Open Files</button>${report ? '<button data-report>Folder report</button>' : ''}<button data-back autofocus>Back to map</button></footer>`;
  const controller = new AbortController();
  let view = { status: 'Checking…' };
  let leave;
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
    if (leave) leave();
    else back(view.status);
  });
  dialog.querySelector('[data-files]').onclick = () => {
    leave = files;
    dialog.close();
  };
  if (report)
    dialog.querySelector('[data-report]').onclick = () => {
      leave = report;
      dialog.close();
    };
  dialog.querySelector('[data-back]').onclick = () => dialog.close();
  document.body.append(dialog);
  dialog.showModal();
  const refresh = async () => {
    view = await readDesktop(workspace, dir.id, controller.signal);
    if (!dialog.open) return;
    dialog.querySelector('strong').textContent = view.status;
    const panel = dialog.querySelector('section');
    panel.textContent = {
      'Check incomplete': 'Only part of Desktop could be checked. Open Files to see more.',
      Unavailable: 'Check the link and folder permissions in Files.',
      'In use': 'Recent work can stay right where it is.',
      Clear: 'Nothing needs sorting. Kept items can stay here.',
      'Needs attention': `${view.suggestions} to review. Nothing moves without your approval.`
    }[view.status];
  };
  void refresh();
}

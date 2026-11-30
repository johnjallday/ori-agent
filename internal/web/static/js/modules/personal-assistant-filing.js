// A local, one-visit action in the Personal Assistant drawer. Never turn model
// text, a folder attachment or an earlier conversation into an install target.
const HERE = '(?:here|(?:in|to) (?:this|the current) (?:workspace|project))';
const REQUEST = new RegExp(
  `^(?:(?:please|can you|could you) )?(?:help me )?(?:(?:organize|organise|sort|file) (?:the |my )?(?:(?:incoming|loose|new) )?files|(?:add|open|set up|install) filing) ${HERE}[.!?]?$`,
  'i'
);

export function requestsFilingHere(text) {
  return REQUEST.test(
    String(text || '')
      .trim()
      .replace(/\s+/g, ' ')
  );
}

const COPY = {
  add: [
    'Add Filing',
    'Add Filing to this workspace only. Folder access, scans, monitoring and file moves are separate choices. No agent is hired.'
  ],
  setup: [
    'Continue Filing setup',
    'Filing is already here. Pick up at the current setup without reinstalling.'
  ],
  review: ['Open Filing review', 'See the saved review. Opening it does not run a scan.']
};

async function json(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

export async function readFilingOffer(context, read = json) {
  if (
    !['workspace_detail', 'workspace_task'].includes(context.surface) ||
    !context.workspace_id ||
    !context.workspace_slug
  )
    return null;
  const turn = await read('/api/home-assistant/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ context })
  });
  const ws = turn.location;
  if (
    turn.version !== 1 ||
    turn.status !== 'available' ||
    ws?.kind !== 'project' ||
    ws.id !== context.workspace_id ||
    ws.slug !== context.workspace_slug ||
    turn.subject?.id !== ws.id ||
    !ws.name
  )
    return null;
  const base = `/api/workspaces/${encodeURIComponent(ws.id)}`;
  const { offer } = await read(`${base}/file-janitor/workspace-offer`);
  if (
    offer?.workspace_id !== ws.id ||
    !Object.hasOwn(COPY, offer.action) ||
    (offer.action !== 'add' && !offer.installed_at)
  )
    return null;
  return {
    id: ws.id,
    slug: ws.slug,
    name: ws.name,
    action: offer.action,
    install: offer.installed_at || '',
    wizard: offer.action === 'setup' && offer.wizard === true
  };
}

const UNAVAILABLE =
  'I couldn’t verify Filing for this workspace. Open the project you mean and ask again.';

export async function confirmFilingOffer(offer, context, current, navigate, read = json) {
  if (!current()) throw new Error('Workspace changed');
  const fresh = await readFilingOffer(context, read);
  if (
    !current() ||
    !fresh ||
    ['id', 'slug', 'name', 'install', 'action', 'wizard'].some(key => fresh[key] !== offer[key])
  )
    throw new Error('Offer changed');
  if (fresh.action === 'add') {
    // Only the idempotent in-place install is authorized by this press. Do
    // not send a path, grant, prepare-review, scan, companion or station build.
    const result = await read(
      `/api/workspaces/${encodeURIComponent(fresh.id)}/capabilities/file-janitor/install`,
      { method: 'POST' }
    );
    if (result.success !== true || result.record?.id !== 'file-janitor')
      throw new Error('Install not verified');
  }
  if (current())
    navigate(
      `/workspaces/${encodeURIComponent(fresh.slug)}?${fresh.wizard ? 'setup=1' : 'view=details&panel=file-janitor&tab=review'}`
    );
}

export async function showFilingOffer({ host, context, isCurrent, dismiss, navigate }) {
  const current = () => host.isConnected && isCurrent();
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  message.textContent = 'Checking Filing in this workspace…';
  host.replaceChildren(message);
  const offer = await readFilingOffer(context).catch(() => null);
  if (!current() || !offer) {
    message.textContent = UNAVAILABLE;
    return;
  }
  const [label, detail] = COPY[offer.action];
  const heading = document.createElement('strong');
  heading.textContent = `Filing in ${offer.name}`;
  const actions = document.createElement('div');
  actions.className = 'd-flex flex-wrap gap-2';
  const button = (text, style) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `modern-btn modern-btn-${style} modern-btn-sm`;
    node.textContent = text;
    actions.append(node);
    return node;
  };
  const primary = button(label, 'primary');
  const later = button('Not now', 'secondary');
  const finish = text => {
    actions.remove();
    message.textContent = text;
    dismiss();
  };
  later.onclick = () => finish('Not now. Nothing changed.');
  primary.onclick = async () => {
    if (primary.disabled) return;
    primary.disabled = later.disabled = true;
    try {
      await confirmFilingOffer(offer, context, current, navigate);
    } catch {
      finish('This offer is no longer verified. Ask again to check Filing.');
    }
  };
  message.textContent = detail;
  host.insertBefore(heading, message);
  host.append(actions);
}

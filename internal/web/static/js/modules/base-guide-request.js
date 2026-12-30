export async function guideRequest(id, body, request = fetch, signal) {
  const response = await request('/api/workspaces/' + encodeURIComponent(id) + '/base-guide', {
    cache: 'no-store',
    signal,
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      : {})
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = Error(
      data?.error?.message ||
        data?.message ||
        (typeof data?.error === 'string' && data.error) ||
        'Couldn’t verify setup. Reopen to check.'
    );
    error.status = response.status;
    throw error;
  }
  if (body?.action?.startsWith('look_')) {
    if (body.action === 'look_guide_read' && data.introductions?.length) return data;
    if (body.action === 'look_guide_draft' && data.proof && data.draft?.projects?.length)
      return data;
    if (body.action === 'look_guide_save' && data.revision && data.manager && data.project_guide)
      return data;
    if (body.action === 'look_follow' && data.answer && data.quote) return data;
    if (
      ['look_preview', 'look_read', 'look_guide_preview'].includes(body.action) &&
      data.provider &&
      data.model &&
      data.payload &&
      data.instructions &&
      data.review &&
      Array.isArray(data.positions)
    )
      return data;
    if (
      body.action === 'look_suggest' &&
      (data.observation || data.summaries?.length) &&
      data.question &&
      data.choices?.length >= 2
    )
      return data;
    if (
      Array.isArray(data.labels) &&
      (body.action === 'look_sources'
        ? data.snapshot
        : body.action === 'look_inspect' && data.inspection)
    )
      return data;
    throw Error('Couldn’t verify this review. Reopen to check.');
  }
  if (body?.action?.startsWith('group_')) {
    if (
      body.action === 'group_preview' &&
      data.review &&
      data.snapshot &&
      Array.isArray(data.labels) &&
      Array.isArray(data.selection) &&
      data.provider &&
      data.model
    )
      return data;
    if (body.action === 'group_suggest' && data.proof && data.groups?.length) return data;
    if (body.action === 'group_apply' && data.saved === true) return data;
    throw Error('Couldn’t verify the response. Reopen to check.');
  }
  if (body?.action === 'open_guide_folder') {
    if (typeof data.opened === 'boolean') return data;
    throw Error('Couldn’t confirm the workspace folder opened.');
  }
  if (body?.action === 'preview_guide_file') {
    if (data.review && data.guide?.projects?.length) return data;
    throw Error('Couldn’t verify BASE.md. Reopen the file to try again.');
  }
  if (
    body?.action === 'preview'
      ? !data.review || !data.provider || !data.model
      : body?.action === 'suggest'
        ? !Array.isArray(data.areas) || !data.areas.length
        : !data.revision || !data.manager
  )
    throw Error('Couldn’t verify the response. Reopen to check.');
  return data;
}

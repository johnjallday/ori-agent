// Blank and older untemplated projects share the same first actions. A group,
// HQ or specialized blueprint keeps its own setup and workspace header.
export function isOrdinaryWorkspace(ws) {
  if (!ws?.id || ws.kind === 'group' || ws.designation === 'personal_hq') return false;
  const template = ws.template_provenance?.template_id;
  return !template || template === 'blank';
}

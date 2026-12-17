// Explicit organization requests are local directions, not authorization to
// run a tool, send folder data to a model or create a workspace.
export function organizationDirections(text) {
  const request = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would) you )?(?:please )?(?:help me )?/i, '')
    .replace(/[.!?]$/, '')
    .replace(/ (?:here|(?:in|to) (?:this|the current) (?:workspace|project))$/i, '');
  const legacy = /^(?:add|open|set up|install) filing$/i.test(request);
  const target = /^(?:organi[sz]e|sort|tidy(?: up)?|clean up|file) (.+)$/i.exec(request)?.[1] || '';
  const match =
    /^(?:(?:the|my|these|this|our) )?(?:(?:incoming|loose|new) )?(?:files?(?: (?:in|on|from) (?:my |the |this )?(?:folder|directory|downloads|desktop|documents)(?: folder)?)?|folders?|directory|(?:downloads|desktop|documents)(?: folder| files)?)$/i.test(
      target
    );
  if (!legacy && !match) return '';
  const folder = target.match(/\b(downloads|desktop|documents)\b/i)?.[1]?.toLowerCase();
  const where = {
    downloads: 'Open the Mailroom in Downloads to review files and choose linked folders.',
    desktop: 'Open the Desktop Workbench to group items or review cleanup.',
    documents: 'Open the Documents Library to browse collections and shelves.'
  };
  return (
    (where[folder] ||
      'Use Files for a linked folder, the Mailroom for Downloads, the Library for Documents, or the Workbench for Desktop.') +
    ' Nothing was started or moved.'
  );
}

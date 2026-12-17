// Explicit organization requests are local directions, not authorization to
// run a tool, send folder data to a model or create a workspace.
export function organizationDirections(text) {
  const request = String(text || '')
    .trim()
    .replace(/\s+/g, ' ');
  const match =
    /^(?:(?:please|can you|could you|would you) )?(?:help me )?(?:(?:organize|organise|sort|tidy(?: up)?|clean up|file) (?:the |my |these )?(?:(?:incoming|loose|new) )?(?:files(?: in (?:my |the )?)?|folder |)(downloads|desktop|documents)?(?: folder| files)?|(?:add|open|set up|install) filing)(?: here| (?:in|to) (?:this|the current) (?:workspace|project))?[.!?]?$/i.exec(
      request
    );
  if (!match || !/\b(?:files|downloads|desktop|documents|filing)\b/i.test(request)) return '';
  const where = {
    downloads: 'Open the Mailroom in Downloads to review files and choose linked folders.',
    desktop: 'Open the Desktop Workbench to group items or review cleanup.',
    documents: 'Open the Documents Library to browse collections and shelves.'
  };
  return (
    (where[match[1]?.toLowerCase()] ||
      'Use Files for a linked folder, the Mailroom for Downloads, the Library for Documents, or the Workbench for Desktop.') +
    ' Nothing was started or moved.'
  );
}

// No text extraction, titles, free-form labels or fallback rule. Keep the
// replaceable classifier synchronous: only the result can outlive this call.
export const sites = ['https://developer.mozilla.org/*', 'https://docs.python.org/*'];

export function classify(raw) {
  if (!raw || !URL.canParse(raw)) return null;
  const { origin, username, password, search, hash, pathname } = new URL(raw);
  if (username || password || search || hash || !/^[\w./-]+$/.test(pathname)) return null;
  const site = origin + '/*';
  if (site === sites[0]) {
    if (/^\/en-US\/docs\/Web\/CSS\//.test(pathname)) return { site, topic: 'css' };
    if (/^\/en-US\/docs\/Web\/JavaScript\//.test(pathname)) return { site, topic: 'javascript' };
  }
  if (site === sites[1]) {
    if (/^\/3\/library\/.+\.html$/.test(pathname)) return { site, topic: 'library' };
    if (/^\/3\/(tutorial|reference)\/.+\.html$/.test(pathname)) return { site, topic: 'python' };
  }
  return null;
}

// No text extraction, titles, free-form labels or fallback rule. Keep the
// replaceable classifier synchronous: only the result can outlive this call.
export const sites = ['https://developer.mozilla.org/*', 'https://docs.python.org/*'];

export function eligibleSite(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const { origin, username, password, search, hash, pathname } = parsed;
  if (username || password || search || hash || !/^[\w./-]+$/.test(pathname)) return null;
  const site = origin + '/*';
  if (site === sites[0] && pathname.startsWith('/en-US/docs/Web/')) return site;
  if (site === sites[1] && pathname.startsWith('/3/')) return site;
  return null;
}

export function classify(raw) {
  const site = eligibleSite(raw);
  if (!site) return null;
  const { pathname } = new URL(raw);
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

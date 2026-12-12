const base = '/api/file-search/';
export async function request(op, body) {
  const res = await fetch(base + op, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: { 'X-Ori-Search': '1', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!res.ok) {
    const text = (await res.text()).trim();
    const error = new Error(
      text.length < 140 && !text.includes('<') && text
        ? text
        : 'Search is unavailable. Please try again.'
    );
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}
export function scopeNames(sources) {
  return new Map(
    sources.map(s => [
      s.id,
      sources.some(x => x.id !== s.id && x.label === s.label)
        ? `${s.label} · ${s.id.slice(0, 6)}`
        : s.label
    ])
  );
}

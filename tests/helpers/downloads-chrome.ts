import { createHmac, randomBytes } from 'node:crypto';

// Downloads for Ori's side of its socket, as extensions/downloads/bridge.js
// speaks it, with the extension's exact origin. Real Chrome with the unpacked
// extension is the manual check in extensions/downloads/README.md.
export const ORIGIN = 'chrome-extension://cabmhlokdpnhppmbimdhdooepcfkibep';
export const mac = (key: string, text: string) =>
  createHmac('sha256', key).update(text).digest('hex');
export const secret = () => randomBytes(32).toString('hex');

// One exchange.
export async function chrome(base: string, kind: 'pair' | 'report' | 'revoke', key: string) {
  const protocol = `ori-downloads-v1-${kind}`;
  // The extension always dials 127.0.0.1, the only host its socket answers on.
  const ws = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/api/downloads/chrome`, {
    protocols: [protocol],
    headers: { Origin: ORIGIN }
  } as unknown as string[]);
  const inbox: (string | null)[] = [];
  const waiting: ((value: string | null) => void)[] = [];
  const put = (value: string | null) =>
    waiting.length ? waiting.shift()!(value) : inbox.push(value);
  ws.onmessage = ({ data }) => put(String(data));
  ws.onclose = () => put(null);
  ws.onerror = () => put(null);
  const next = () =>
    inbox.length
      ? Promise.resolve(inbox.shift()!)
      : new Promise<string | null>(resolve => waiting.push(resolve));
  const nonce = await next();
  if (!nonce) return { answer: null };
  const client = secret();
  const transcript = `${protocol}:${nonce}:${client}`;
  ws.send(`${client}:${mac(key, 'client:' + transcript)}`);
  const reply = await next();
  const send = (data: string) => ws.send(data);
  const close = () => ws.close();
  if (kind === 'revoke')
    return { answer: reply === mac(key, 'revoked:' + transcript) ? 'revoked' : null, close };
  const [answer, proof] = (reply || '').split(':');
  if (!reply || proof !== mac(key, `server:${transcript}:${answer}`)) return { answer: null };
  return { answer, transcript, next, send, close };
}

/** Pairs with a one-time code; the key Chrome would keep, or null. */
export async function pair(base: string, code: string) {
  const talk = await chrome(base, 'pair', code);
  if (talk.answer !== 'pair') return null;
  talk.send!(mac(code, 'stored:' + talk.transcript));
  const confirmed = (await talk.next!()) === mac(code, 'paired:' + talk.transcript);
  talk.close!();
  return confirmed ? mac(code, 'key:' + talk.transcript) : null;
}

/** One finished download: Ori's answer, with the location sent only after a yes. */
export async function report(base: string, key: string, location: string) {
  const talk = await chrome(base, 'report', key);
  if (talk.answer === 'want') {
    talk.send!(`${mac(key, `location:${talk.transcript}:${location}`)}:${location}`);
    while ((await talk.next!()) !== null);
  } else talk.close?.();
  return talk.answer;
}

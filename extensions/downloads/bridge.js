// One short loopback socket per exchange. Ori challenges; Chrome proves it
// holds the key; Ori proves it too, with its answer; then only the one message
// that answer allows. Neither the code nor the key is ever sent. Nothing here,
// or in any caller, retries an exchange or keeps one for later.
export const PATH = '/api/downloads/chrome';
export const PROTOCOLS = {
  pair: 'ori-downloads-v1-pair',
  report: 'ori-downloads-v1-report',
  revoke: 'ori-downloads-v1-revoke'
};
const SECRET = /^[a-f0-9]{64}$/;
// Longer than Ori's whole exchange (chromeExchange, 10 s), so Ori has always
// finished, kept a key or not, and closed before Chrome gives up on a pairing.
const LIMIT = 15000;

const bytes = text => new TextEncoder().encode(text);
const hex = buffer =>
  Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');

export function validPairing(pairing) {
  return (
    Number.isInteger(pairing?.port) &&
    pairing.port >= 1 &&
    pairing.port <= 65535 &&
    SECRET.test(pairing.key ?? '')
  );
}

/** "8765.<64 hex>" as Ori's Mailroom shows it, or null. */
export function parseCode(text) {
  const [port, key, extra] = String(text ?? '')
    .trim()
    .split('.');
  const code = { port: Number(port), key };
  return extra === undefined && /^\d{1,5}$/.test(port) && validPairing(code) ? code : null;
}

async function signer(key) {
  const secret = await crypto.subtle.importKey(
    'raw',
    bytes(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return async text => hex(await crypto.subtle.sign('HMAC', secret, bytes(text)));
}

// Messages are handled one at a time, in order, and a close waits behind them:
// Ori's last word can arrive just before it closes.
function exchange({ port, key }, kind, signal, steps) {
  if (!validPairing({ port, key })) return Promise.reject(new Error('Invalid pairing'));
  const protocol = PROTOCOLS[kind];
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    let queue = Promise.resolve();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', stop);
      try {
        socket?.close();
      } catch {}
      if (error) reject(error);
      else resolve(value);
    };
    const stop = () => finish(new Error('Stopped'));
    const deadline = setTimeout(() => finish(new Error('Timed out')), LIMIT);
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    socket = new WebSocket(`ws://127.0.0.1:${port}${PATH}`, protocol);
    const send = data => {
      if (settled || socket.readyState !== WebSocket.OPEN) throw new Error('Disconnected');
      socket.send(data);
    };
    let mac, transcript;
    let stage = 'challenge';
    async function receive(data) {
      if (settled) return;
      mac ??= await signer(key);
      if (stage === 'challenge') {
        if (!SECRET.test(data)) throw new Error('Unexpected challenge');
        const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
        transcript = `${protocol}:${data}:${nonce}`;
        stage = 'proven';
        send(nonce + ':' + (await mac('client:' + transcript)));
        return;
      }
      const outcome = await steps({ stage, data, mac, transcript, send, signal });
      if (settled) return;
      if (outcome?.next) stage = outcome.next;
      else if (outcome && 'done' in outcome) finish(null, outcome.done);
      else throw new Error('Refused');
    }
    socket.onmessage = ({ data }) => {
      queue = queue.then(() => receive(String(data))).catch(error => finish(error));
    };
    socket.onclose = socket.onerror = () => {
      queue = queue.then(() => finish(new Error('Disconnected')));
    };
  });
}

// Ori's answer, checked: it must hold the key to sign it for this exchange.
async function answered({ data, mac, transcript }, ...allowed) {
  const at = data.indexOf(':');
  const answer = data.slice(0, at);
  if (at < 0 || !allowed.includes(answer)) return null;
  return data.slice(at + 1) === (await mac(`server:${transcript}:${answer}`)) ? answer : null;
}

/**
 * Pairs with a one-time code. save(pairing) must have stored the derived key
 * before Ori is told it was stored; Ori keeps it only then. Resolves with the
 * pairing once Ori confirms it kept the same key.
 */
export function pair(code, signal, save) {
  let pairing;
  return exchange(code, 'pair', signal, async step => {
    if (step.stage === 'proven') {
      if ((await answered(step, 'pair')) !== 'pair') return null;
      pairing = { port: code.port, key: await step.mac('key:' + step.transcript) };
      signal?.throwIfAborted();
      await save(pairing);
      signal?.throwIfAborted();
      step.send(await step.mac('stored:' + step.transcript));
      return { next: 'stored' };
    }
    if (step.stage === 'stored' && step.data === (await step.mac('paired:' + step.transcript)))
      return { done: pairing };
    return null;
  });
}

/**
 * Reports one finished download. The location goes only after Ori's signed
 * yes, bound to this exchange. Resolves true when it was sent, false when Ori
 * said it does not want it.
 */
export function report(pairing, location, signal) {
  return exchange(pairing, 'report', signal, async step => {
    if (step.stage !== 'proven') return null;
    const answer = await answered(step, 'want', 'skip');
    if (answer === 'skip') return { done: false };
    if (answer !== 'want') return null;
    step.send((await step.mac(`location:${step.transcript}:${location}`)) + ':' + location);
    return { done: true };
  });
}

/** Asks Ori to forget this pairing. Resolves true when Ori proves it did. */
export function revoke(pairing, signal) {
  return exchange(pairing, 'revoke', signal, async step =>
    step.stage === 'proven' && step.data === (await step.mac('revoked:' + step.transcript))
      ? { done: true }
      : null
  );
}

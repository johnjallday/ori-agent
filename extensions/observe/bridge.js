const bytes = text => new TextEncoder().encode(text);
const hex = buffer =>
  Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');

// One connection, one challenge, at most one visit. Neither the code nor the
// derived pairing key is sent. Never retry or queue a visit across disconnects.
export async function connect({ port, key }, signal, recheck, persist) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('Invalid pairing');
  }
  const secret = await crypto.subtle.importKey(
    'raw',
    bytes(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = async text => hex(await crypto.subtle.sign('HMAC', secret, bytes(text)));
  const mode = recheck ? 'visit' : 'pair';
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/observe/chrome`, `ori-v1-${mode}`);
    const stop = () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      socket.close();
      reject(new Error('Disconnected'));
    };
    let timer, transcript;
    const deadline = setTimeout(stop, recheck ? 20000 : 6000);
    signal.addEventListener('abort', stop, { once: true });
    socket.onclose = socket.onerror = stop;
    let stage = 'challenge';
    function send(data) {
      if (signal.aborted || socket.readyState !== WebSocket.OPEN) return stop();
      socket.send(data);
    }
    async function receive({ data }) {
      if (stage === 'challenge' && /^[a-f0-9]{64}$/.test(data)) {
        stage = 'proof';
        const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
        transcript = `ori-v1-${mode}:${data}:${nonce}`;
        send(nonce + ':' + (await mac('client:' + transcript)));
      } else if (stage === 'stored' && data === (await mac('paired:' + transcript))) {
        clearTimeout(deadline);
        resolve();
        socket.close();
      } else if (stage === 'proof') {
        stage = 'verifying';
        const [categories, proof] = data.split(':');
        if (proof !== (await mac(`server:${transcript}:${categories}`)) || signal.aborted)
          return stop();
        if (!recheck) {
          if (categories !== 'pair') return stop();
          const pairing = { port, key: await mac('key:' + transcript) };
          signal.throwIfAborted();
          await persist(pairing);
          stage = 'stored';
          send(await mac('stored:' + transcript));
          return;
        }
        if (categories !== 'both' && categories !== recheck.category) return stop();
        stage = 'done';
        timer = setTimeout(async () => {
          try {
            const topic = await recheck.topic();
            if (!topic) return stop();
            send(await mac(`topic:${transcript}:${topic}`));
            resolve();
          } catch {
            stop();
          }
        }, 12000);
      } else stop();
    }
    socket.onmessage = event => {
      // The final acknowledgement can race socket close during Web Crypto.
      if (!recheck && stage === 'stored') socket.onclose = socket.onerror = null;
      return receive(event).catch(stop);
    };
  });
}

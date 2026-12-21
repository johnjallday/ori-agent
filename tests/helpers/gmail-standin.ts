import { createServer } from 'node:http';

// Gmail on this Mac. It keeps every message Ori sends it, new emails and HQ's
// replies alike, and answers as the test says. Start the demo with
// ORI_GMAIL_ENDPOINT=http://127.0.0.1:<port>/ (Ori accepts loopback only).

export type StandInMessage = {
  from: string;
  to: string;
  subject: string;
  text: string;
  attachments: { name: string; type: string; data: Buffer }[];
  raw: Buffer;
  // What the stand-in did with it.
  answer: 'accepted' | 'dropped' | number;
};

// accept: Gmail sent it. drop: Gmail took it and the connection broke before
// it answered. A number: Gmail refused it with that status.
export type StandInAnswer = 'accept' | 'drop' | number;

export async function gmailStandIn(port: number, account = 'jamie@example.com') {
  const messages: StandInMessage[] = [];
  const requests: string[] = [];
  const fixture = {
    messages,
    requests,
    answer: 'accept' as StandInAnswer,
    // Held sends wait until release() is called.
    hold: false,
    release: () => {},
    threads: [] as { id: string; from: string; subject: string; text: string }[],
    accepted: () => messages.filter(m => m.answer === 'accepted'),
    close: () =>
      new Promise<void>(done => {
        server.close(() => done());
        server.closeAllConnections();
      })
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    res.setHeader('Content-Type', 'application/json');
    const send = (status: number, value: unknown) =>
      res.writeHead(status).end(JSON.stringify(value));

    if (req.method === 'GET' && url.pathname.endsWith('/users/me/threads'))
      return send(200, { threads: fixture.threads.map(t => ({ id: t.id })) });
    const thread = url.pathname.match(/\/users\/me\/threads\/([^/]+)$/);
    if (req.method === 'GET' && thread) {
      const t = fixture.threads.find(one => one.id === thread[1]);
      if (!t) return send(404, { error: { code: 404, message: 'Not Found' } });
      return send(200, {
        id: t.id,
        messages: [
          {
            id: `${t.id}-m1`,
            threadId: t.id,
            labelIds: ['INBOX', 'UNREAD'],
            internalDate: String(Date.now()),
            snippet: t.text,
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'From', value: t.from },
                { name: 'To', value: account },
                { name: 'Subject', value: t.subject }
              ],
              body: { data: Buffer.from(t.text).toString('base64url') }
            }
          }
        ]
      });
    }
    if (req.method !== 'POST' || !url.pathname.endsWith('/users/me/messages/send'))
      return send(404, { error: { code: 404, message: 'Not Found' } });

    // A new email is one multipart upload; a reply is base64 in JSON.
    const raw = url.pathname.startsWith('/upload/')
      ? uploaded(String(req.headers['content-type']), body)
      : Buffer.from(JSON.parse(body.toString()).raw, 'base64url');
    const message = { ...parse(raw), raw, answer: 'accepted' } as StandInMessage;
    messages.push(message);
    if (fixture.hold) await new Promise<void>(go => (fixture.release = go));
    const answer = fixture.answer;
    if (answer === 'drop') {
      message.answer = 'dropped';
      return void req.socket.destroy();
    }
    if (typeof answer === 'number') {
      message.answer = answer;
      return send(answer, { error: { code: answer, message: 'Refused by the stand-in' } });
    }
    send(200, { id: `standin-${messages.length}`, threadId: `standin-thread-${messages.length}` });
  });
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return fixture;
}

// The message/rfc822 part of a multipart/related upload.
function uploaded(contentType: string, body: Buffer) {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) throw new Error(`no boundary in ${contentType}`);
  for (const part of split(body, boundary)) {
    const { headers, content } = headed(part);
    if ((headers['content-type'] || '').startsWith('message/rfc822')) return content;
  }
  throw new Error('no message in the upload');
}

function split(body: Buffer, boundary: string) {
  const text = body.toString('latin1');
  return text
    .split(`--${boundary}`)
    .slice(1, -1)
    .map(part => Buffer.from(part.replace(/^\r\n/, '').replace(/\r\n$/, ''), 'latin1'));
}

function headed(part: Buffer) {
  const text = part.toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  const head = end < 0 ? text : text.slice(0, end);
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const at = line.indexOf(':');
    if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return { headers, content: Buffer.from(end < 0 ? '' : text.slice(end + 4), 'latin1') };
}

// Encoded words, as Ori writes them (B) and as Go writes names (Q).
function words(value: string) {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, _charset, kind, text) =>
      kind.toUpperCase() === 'B'
        ? Buffer.from(text, 'base64').toString('utf8')
        : Buffer.from(
            text
              .replace(/_/g, ' ')
              .replace(/=([0-9A-F]{2})/gi, (_m: string, hex: string) =>
                String.fromCharCode(parseInt(hex, 16))
              ),
            'latin1'
          ).toString('utf8')
    );
}

function quotedPrintable(content: Buffer) {
  const text = content.toString('latin1').replace(/=\r\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '=' && /^[0-9A-F]{2}$/i.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(text.charCodeAt(i));
  }
  return Buffer.from(bytes).toString('utf8').replace(/\r\n/g, '\n');
}

function decoded(headers: Record<string, string>, content: Buffer) {
  const encoding = (headers['content-transfer-encoding'] || '').toLowerCase();
  if (encoding === 'base64')
    return Buffer.from(content.toString('latin1').replace(/\s+/g, ''), 'base64');
  if (encoding === 'quoted-printable') return Buffer.from(quotedPrintable(content));
  return content;
}

function fileName(disposition: string) {
  const star = /filename\*=(?:utf-8|UTF-8)''([^;]+)/.exec(disposition);
  if (star) return decodeURIComponent(star[1]);
  return words(/filename="?([^";]+)"?/.exec(disposition)?.[1] || '');
}

function parse(raw: Buffer) {
  const { headers, content } = headed(raw);
  const message = {
    from: words(headers.from || ''),
    to: headers.to || '',
    subject: words(headers.subject || ''),
    text: '',
    attachments: [] as StandInMessage['attachments']
  };
  const type = headers['content-type'] || 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (!boundary) {
    message.text = decoded(headers, content).toString('utf8').replace(/\r\n/g, '\n');
    return message;
  }
  for (const part of split(content, boundary)) {
    const inner = headed(part);
    const disposition = inner.headers['content-disposition'] || '';
    if (disposition.startsWith('attachment'))
      message.attachments.push({
        name: fileName(disposition),
        type: (inner.headers['content-type'] || '').split(';')[0],
        data: decoded(inner.headers, inner.content)
      });
    else
      message.text = decoded(inner.headers, inner.content).toString('utf8').replace(/\r\n/g, '\n');
  }
  return message;
}

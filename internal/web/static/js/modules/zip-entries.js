// Reads a few files out of a ZIP the person chose, here in the page. It knows
// nothing about what is in them. Opening reads the archive's own index and no
// file; read() inflates one entry, in memory. A name is only a label: nothing
// is extracted, and no path is opened or made.
//
// Every number in an archive is the archive's own claim, so each one is checked
// against the bytes, and inflating stops at the size the index declared.

export const ARCHIVE_LIMITS = {
  archive: 512 * 1024 * 1024,
  index: 4 * 1024 * 1024,
  entries: 10000,
  entry: 4 * 1024 * 1024
};

/**
 * Why an archive is refused. It is refused whole. `code` is `too_big`, `parts`
 * for one that is not complete by itself, `unsafe` for a name, `encrypted`,
 * `unreadable` or `changed` when the file is not there as it was.
 */
export class ArchiveError extends Error {
  constructor(code) {
    super(`archive refused: ${code}`);
    this.code = code;
  }
}

const refuse = code => {
  throw new ArchiveError(code);
};

const END = 0x06054b50;
const INDEX = 0x02014b50;
const LOCAL = 0x04034b50;
const END_SIZE = 22;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function bytes(file, from, to) {
  let buffer;
  try {
    buffer = await file.slice(from, to).arrayBuffer();
  } catch {
    refuse('changed'); // a browser stops reading a file that was moved or edited
  }
  if (buffer.byteLength !== to - from) refuse('changed');
  return new DataView(buffer);
}

const part = (view, from, size) => new Uint8Array(view.buffer, view.byteOffset + from, size);

function nameOf(raw) {
  let name;
  try {
    name = UTF8.decode(raw);
  } catch {
    refuse('unsafe');
  }
  const unsafe =
    !name ||
    /[\\\p{Cc}\u2028\u2029]/u.test(name) ||
    /^(?:\/|[a-z]:)/i.test(name) ||
    name.split('/').some(step => step === '..' || step === '.');
  return unsafe ? refuse('unsafe') : name;
}

/** Finds the record that ends the archive and says where its index is. */
async function findIndex(file, limits) {
  if (file.size < END_SIZE) refuse('unreadable');
  const from = Math.max(0, file.size - END_SIZE - 0xffff);
  const tail = await bytes(file, from, file.size);
  let at = tail.byteLength - END_SIZE;
  while (
    at >= 0 &&
    !(
      tail.getUint32(at, true) === END &&
      at + END_SIZE + tail.getUint16(at + 20, true) === tail.byteLength
    )
  ) {
    at--;
  }
  if (at < 0) refuse('unreadable');
  const count = tail.getUint16(at + 10, true);
  const size = tail.getUint32(at + 12, true);
  const start = tail.getUint32(at + 16, true);
  // All ones means the real number is in a larger record, for larger archives.
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) refuse('too_big');
  if (
    tail.getUint16(at + 4, true) ||
    tail.getUint16(at + 6, true) ||
    tail.getUint16(at + 8, true) !== count
  ) {
    refuse('parts');
  }
  if (count > limits.entries || size > limits.index) refuse('too_big');
  if (start + size > from + at) refuse('unreadable');
  return { count, size, start };
}

/**
 * Opens an archive and returns its files: `{ name, size }`, with the size the
 * index declares. An archive that is over a limit, unsafe or encrypted throws
 * an ArchiveError, whichever of its files is wanted.
 */
export async function openArchive(file, limits = ARCHIVE_LIMITS) {
  if (file.size > limits.archive) refuse('too_big');
  const { count, size, start } = await findIndex(file, limits);
  const index = await bytes(file, start, start + size);
  const entries = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > size || index.getUint32(at, true) !== INDEX) refuse('unreadable');
    const flags = index.getUint16(at + 8, true);
    const nameSize = index.getUint16(at + 28, true);
    const next =
      at + 46 + nameSize + index.getUint16(at + 30, true) + index.getUint16(at + 32, true);
    if (next > size) refuse('unreadable');
    // Bit 0 is an encrypted file, 6 strong encryption, 13 a hidden index.
    if (flags & 0x2041) refuse('encrypted');
    const raw = part(index, at + 46, nameSize);
    const entry = {
      name: nameOf(raw),
      raw,
      method: index.getUint16(at + 10, true),
      crc: index.getUint32(at + 16, true),
      packed: index.getUint32(at + 20, true),
      size: index.getUint32(at + 24, true),
      offset: index.getUint32(at + 42, true)
    };
    at = next;
    if (!entry.name.endsWith('/')) entries.push(entry);
  }
  if (at !== size) refuse('unreadable');

  /** The bytes of one file. Its size is checked before, while and after. */
  async function read(entry) {
    if (entry.size > limits.entry) refuse('too_big');
    if (entry.method !== 0 && entry.method !== 8) refuse('unreadable');
    const headEnd = entry.offset + 30 + entry.raw.length;
    if (headEnd > start) refuse('unreadable');
    const head = await bytes(file, entry.offset, headEnd);
    const same =
      head.getUint32(0, true) === LOCAL &&
      head.getUint16(26, true) === entry.raw.length &&
      part(head, 30, entry.raw.length).every((byte, i) => byte === entry.raw[i]);
    if (!same) refuse('changed');
    const from = headEnd + head.getUint16(28, true);
    if (from + entry.packed > start) refuse('unreadable');
    const packed = file.slice(from, from + entry.packed);
    const data = await take(
      entry.method === 8
        ? packed.stream().pipeThrough(new DecompressionStream('deflate-raw'))
        : packed.stream(),
      entry.size
    );
    if (crc32(data) !== entry.crc) refuse('unreadable');
    return data;
  }

  return {
    entries: entries.map(({ name, size }, i) => ({ name, size, read: () => read(entries[i]) }))
  };
}

// Collects a stream that must give exactly `size` bytes, and stops it at the
// first byte more.
async function take(stream, size) {
  const reader = stream.getReader();
  const data = new Uint8Array(size);
  let got = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch {
      refuse('unreadable');
    }
    if (step.done) break;
    if (got + step.value.length > size) {
      reader.cancel().catch(() => {});
      refuse('too_big');
    }
    data.set(step.value, got);
    got += step.value.length;
  }
  return got === size ? data : refuse('unreadable');
}

let table;
function crc32(data) {
  table ||= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  let crc = ~0;
  for (const byte of data) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

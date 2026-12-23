// Builds a ZIP in memory for tests, also one that lies about itself. An entry is
// { name, text, size?, crc?, flags?, method?, rawName?, localName? }: `size` is
// what the archive declares, whatever `text` inflates to.
import { crc32, deflateRawSync } from 'node:zlib';

export function makeZip(entries, { count = entries.length, disk = 0, comment = '' } = {}) {
  const files = [];
  const index = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.from(entry.text ?? '');
    const method = entry.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(entry.rawName ?? entry.name);
    const localName = Buffer.from(entry.localName ?? name);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(entry.flags ?? 0x800, 2);
    shared.writeUInt16LE(method, 4);
    shared.writeUInt32LE(entry.crc ?? crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(entry.size ?? data.length, 18);
    shared.writeUInt16LE(name.length, 22);

    const local = Buffer.from('PK\x03\x04', 'latin1');
    const localShared = Buffer.from(shared);
    localShared.writeUInt16LE(localName.length, 22);
    files.push(local, localShared, localName, packed);

    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, rest, name);
    offset += 30 + localName.length + packed.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(disk, 4);
  end.writeUInt16LE(disk, 6);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...files, directory, end, Buffer.from(comment)]);
}

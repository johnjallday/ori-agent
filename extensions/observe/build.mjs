// Run with node extensions/observe/build.mjs. Only these files ship.
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const src = new URL('./', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('manifest.json', src)));
const out = new URL(`../../bin/observe-${version}/`, src);
await mkdir(out, { recursive: true });
for (const file of [
  'manifest.json',
  'worker.js',
  'options.js',
  'options.html',
  'rules.js',
  'bridge.js'
]) {
  await copyFile(new URL(file, src), new URL(file, out));
}
console.log('Load unpacked:', fileURLToPath(out));

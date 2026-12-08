// One side of Split view. Paths restore navigation, never action authority:
// a destination is either the signed root or an actual listed child.
import { isFolder, movable, movePlace } from './workspace-files-actions.js';

export const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export class SplitDirectory {
  constructor(root, read, changed) {
    this.root = root;
    this.read = read;
    this.changed = changed;
    this.path = '';
    this.turn = 0;
    this.picked = new Set();
  }

  async refresh(path = this.path, seeds = []) {
    return this.load(this.root, path, seeds);
  }

  async open(row) {
    if (isFolder(row) && this.page?.entries.includes(row)) return this.load(row, row.meta.path);
  }

  async load(folder, path, seeds = []) {
    const turn = ++this.turn;
    this.path = path;
    this.page = this.anchor = null;
    this.error = '';
    this.picked.clear();
    this.changed();
    try {
      for (;;) {
        const page = await this.read(folder);
        if (turn !== this.turn) return;
        if (folder === this.root)
          folder = { ...folder, destinationSelection: page.destinationSelection };
        const entries = page.rows
          .filter(
            r =>
              (r.kind === 'linkedFile' || isFolder(r)) && parentOf(r.meta.path) === folder.meta.path
          )
          .map(r => ({
            ...r,
            parent: folder.id,
            destinationSelection: r.meta.destinationSelection
          }));
        if (folder.meta.path === path) {
          this.page = { folder, entries, partial: page.rows.some(r => r.kind === 'status') };
          // Move to… carries the originally selected tokens across. A new
          // listing must never silently upgrade a stale or incomplete batch.
          if (seeds.length) {
            const matches = seeds.map(seed =>
              entries.find(r => movable(r) && r.meta.path === movePlace(seed).path)
            );
            if (matches.every(Boolean))
              matches.forEach((r, i) => {
                r.meta = { ...r.meta, moveSelection: seeds[i].meta.moveSelection };
                r.song = seeds[i].song;
                this.picked.add(r);
              });
            else this.error = 'The selection changed. Select the items again.';
          }
          break;
        }
        folder = entries.find(
          r => isFolder(r) && (r.meta.path === path || path.startsWith(`${r.meta.path}/`))
        );
        if (!folder) throw new Error('Folder no longer listed. Go up or refresh.');
      }
    } catch (err) {
      if (turn !== this.turn) return;
      this.error = err.message || 'Folder unavailable.';
    }
    this.changed();
  }

  pick(row, { range = false, toggle = false } = {}) {
    const entries = this.page?.entries;
    if (!entries?.includes(row)) return;
    if (range && entries.includes(this.anchor)) {
      const a = entries.indexOf(this.anchor),
        b = entries.indexOf(row);
      this.picked = new Set(entries.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else {
      if (!toggle) this.picked.clear();
      if (toggle && this.picked.has(row)) this.picked.delete(row);
      else this.picked.add(row);
      this.anchor = row;
    }
  }
}

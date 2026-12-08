// One pane's open folder and inline disclosures. Paths remember which branches
// to show; only live rows from a parent's listing carry action authority.
import { isFolder, movable, movePlace } from './workspace-files-actions.js';

export const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));

function children(page, folder) {
  return {
    entries: page.rows
      .filter(
        r => (r.kind === 'linkedFile' || isFolder(r)) && parentOf(r.meta.path) === folder.meta.path
      )
      .map(r => ({ ...r, parent: folder.id, destinationSelection: r.meta.destinationSelection })),
    partial: page.rows.some(r => r.kind === 'status')
  };
}

export class SplitDirectory {
  constructor(root, read, changed) {
    this.root = root;
    this.read = read;
    this.changed = changed;
    this.path = '';
    this.turn = 0;
    this.picked = new Set();
    this.expanded = new Set();
    this.branches = new Map();
  }

  containing(row) {
    if (!this.page || !row) return null;
    const path = parentOf(row.meta.path);
    return path === this.path ? this.page : this.branches.get(path);
  }

  listed(row) {
    return !!this.containing(row)?.entries?.includes(row);
  }

  async refresh(path = this.path, seeds = []) {
    return this.load(this.root, path, seeds);
  }

  async open(row) {
    if (isFolder(row) && this.listed(row)) return this.load(row, row.meta.path);
  }

  async load(folder, path, seeds = []) {
    const turn = ++this.turn;
    if (path !== this.path) this.expanded.clear();
    this.branches.clear();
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
        const contents = children(page, folder);
        if (folder.meta.path === path) {
          this.page = { folder, ...contents };
          // Carry the original selection tokens, never silently upgrade or
          // shrink a batch when entering from Contents → Move to….
          if (seeds.length) {
            const matches = seeds.map(seed =>
              contents.entries.find(r => movable(r) && r.meta.path === movePlace(seed).path)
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
        folder = contents.entries.find(
          r => isFolder(r) && (r.meta.path === path || path.startsWith(`${r.meta.path}/`))
        );
        if (!folder) throw new Error('Folder no longer listed. Go up or refresh.');
      }
    } catch (err) {
      if (turn !== this.turn) return;
      this.error = err.message || 'Folder unavailable.';
    }
    this.changed();
    if (this.page) await this.restore(this.page.entries);
  }

  restore(entries) {
    return Promise.all(
      entries.filter(r => isFolder(r) && this.expanded.has(r.meta.path)).map(r => this.expand(r))
    );
  }

  async expand(row) {
    if (!isFolder(row) || !this.listed(row) || this.branches.has(row.meta.path)) return;
    const path = row.meta.path,
      turn = this.turn;
    const branch = { folder: row };
    this.expanded.add(path);
    this.branches.set(path, branch);
    this.changed();
    try {
      const page = await this.read(row);
      if (turn !== this.turn || this.branches.get(path) !== branch) return;
      Object.assign(branch, children(page, row));
    } catch (err) {
      if (turn !== this.turn || this.branches.get(path) !== branch) return;
      branch.error = err.message || 'Folder unavailable.';
    }
    this.changed();
    if (branch.entries) await this.restore(branch.entries);
  }

  collapse(row) {
    if (!isFolder(row) || !this.listed(row)) return;
    const path = row.meta.path;
    for (const key of this.expanded)
      if (key === path || key.startsWith(`${path}/`)) {
        this.expanded.delete(key);
        this.branches.delete(key);
      }
    for (const r of this.picked) if (!this.listed(r)) this.picked.delete(r);
    if (!this.listed(this.anchor)) this.anchor = null;
    this.error = '';
    this.changed();
  }

  pick(row, { range = false, toggle = false } = {}) {
    if (!this.listed(row)) return;
    if (
      (range || toggle) &&
      this.picked.size &&
      !this.picked.has(row) &&
      this.picked.values().next().value.parent !== row.parent
    ) {
      this.error = 'Select items from one folder at a time.';
      return;
    }
    this.error = '';
    const entries = this.containing(row).entries;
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

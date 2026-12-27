import { namedInterest } from './workspace-discovery.js';
import { folderIdeas } from './first-folders.js';
import { createdPlace, discoveryFetch } from './discovery-creation.js';
import {
  observeCreationOperation,
  releaseCreationReference
} from './workspace-creation-operation.js';

// Only a confirmed selection survives a reload. Store the expected identity,
// never a path, permission witness, scan result, plugin plan or hire choice.
// The ordinary creation slot still owns every outstanding Base confirmation.
export function firstSetup(hq, storage) {
  const key = 'ori.firstSteps.setup.v1.' + hq;
  let batch;
  try {
    storage ||= sessionStorage;
    const value = JSON.parse(storage.getItem(key));
    if (
      value?.hq === hq &&
      Array.isArray(value.items) &&
      value.items.every(item => typeof item?.name === 'string' && item.name.trim()) &&
      Number.isSafeInteger(value.first) &&
      value.first >= 0
    )
      batch = value;
  } catch {
    // A write must still succeed before the first effect.
  }
  const save = () => {
    try {
      storage.setItem(key, JSON.stringify(batch));
    } catch {
      throw Error('Can’t save setup progress in this tab. Check browser storage and try again.');
    }
  };
  const find = name => batch?.items.find(item => item.name === name);
  return {
    get current() {
      return batch;
    },
    choices() {
      if (!batch) return [];
      return batch.items.flatMap(item => {
        const idea = item.folder
          ? folderIdeas().find(row => row.folder === item.folder)
          : typeof item.name === 'string' && namedInterest(item.name);
        return idea && idea.name === item.name ? [idea] : [];
      });
    },
    begin(rows, excluded, first, adding) {
      if (batch?.pending) throw Error('Check the previous Base request before continuing.');
      const items = rows
        .filter(
          row =>
            !excluded.has(row.idea.name) &&
            !row.problem &&
            (row.folder || row.plan || row.target?.kind === 'new' || find(row.idea.name)?.id)
        )
        .map(({ idea, folder }) => {
          if (folder && !folder.link_id) throw Error('Review the folder location again.');
          return {
            name: idea.name,
            folder: idea.folder,
            link: folder?.link_id,
            id: find(idea.name)?.id
          };
        });
      batch = { hq, first: batch?.first ?? first, adding, items };
      save();
    },
    failed(name) {
      const item = find(name);
      if (item) {
        item.failed = true;
        save();
      }
    },
    reviewLocation(folder) {
      // Drop only the failed, unlinked choice. A new review is not an
      // approval and cannot replace a recorded link or another operation.
      if (!batch) return;
      batch.items = batch.items.filter(item => item.folder !== folder || item.id);
      save();
    },
    pending(idea, reference) {
      batch.pending = { name: idea.name, reference };
      save();
    },
    record(ref) {
      if (!batch) return;
      const item = ref.folder
        ? batch.items.find(item => item.folder === ref.folder)
        : find(ref.music ? 'Music Production' : batch.pending?.name);
      if (!item) return;
      item.id = ref.id;
      delete item.failed;
      if (ref.base) delete batch.pending;
      save();
    },
    async observe(record) {
      const pending = batch?.pending;
      if (!pending) return;
      const { reference, name } = pending;
      const outcome = await observeCreationOperation(discoveryFetch(hq), reference);
      if (outcome.state === 'refused' || outcome.state === 'abandoned') {
        releaseCreationReference(localStorage, reference);
        delete batch.pending;
        save();
        return;
      }
      const place = await createdPlace(hq, reference, outcome, true);
      record({ ...place, interest: namedInterest(name)?.id || 'custom' });
      releaseCreationReference(localStorage, reference);
    },
    // The host derives the expected folder workspace ID from the original
    // HQ and root identity. A link made elsewhere is a visit only.
    reconcile(rows, record) {
      for (const row of rows) {
        const item = find(row.idea.name);
        if (row.problem) {
          row.reviewLocation = row.idea.folder && !item?.id;
          continue;
        }
        if (!item) continue;
        const id = row.existing?.workspace_id || row.target?.id;
        if (
          (item.id && item.id !== id) ||
          (item.link && row.folder && row.folder.link_id !== item.link)
        ) {
          row.problem = 'This destination changed. Check your map before choosing it again.';
          row.reviewLocation = row.idea.folder && !item.id;
          delete row.folder;
          continue;
        }
        if (
          !item.id &&
          item.link &&
          item.link === row.existing?.workspace_id &&
          row.existing.hire_review
        )
          record({ id: item.link, folder: item.folder, vacancy: row.existing.hire_review });
        row.saved = !!item.id;
        row.pending = !row.saved && !id;
        row.failed = row.pending && item.failed;
      }
    },
    clear() {
      if (!batch) return;
      batch = undefined;
      try {
        storage.removeItem(key);
      } catch {
        // A blocked browser store must not trap someone in setup.
      }
    }
  };
}

import { node, button } from './personal-vault.js';
import { guideEditor } from './base-guide-editor.js';

const limit = 6;
const key = name => name.trim().toLowerCase();

// Take one introduction per branch before taking siblings. With one
// Projects folder, each immediate child is a branch. With several links,
// give each linked root a turn. Never use these local paths in the prompt.
function balancedIntroductions(labels, projects) {
  const candidates = projects.map(row => {
    const path = [];
    for (let i = row.file.parent; i; i = labels[i - 1].parent) path.unshift(i);
    return { row, root: path[0], branch: path[1] || path[0] };
  });
  const suggested = [];
  const names = new Set();
  const used = new Map();
  const count = id => used.get(id) || 0;
  for (let turn = 0; turn < limit; turn++) {
    let next;
    for (const item of candidates) {
      if (names.has(key(item.row.project.title))) continue;
      if (
        !next ||
        count(item.root) < count(next.root) ||
        (count(item.root) === count(next.root) && count(item.branch) < count(next.branch))
      )
        next = item;
    }
    if (!next) break;
    suggested.push(next.row);
    names.add(key(next.row.project.title));
    used.set(next.root, count(next.root) + 1);
    if (next.branch !== next.root) used.set(next.branch, count(next.branch) + 1);
  }
  return suggested;
}

export function introductionOptions(result, look) {
  const labels = result.labels;
  const omitted = new Set(look.omit);
  const focus = new Set(look.focus);
  function included(id) {
    let match = !focus.size;
    for (let i = id; i; i = labels[i - 1].parent) {
      if (omitted.has(i)) return false;
      if (focus.has(i)) match = true;
    }
    return match;
  }
  const preferred = new Map();
  const options = [];
  const folders = (result.folders || []).filter(folder => included(folder.id));
  const marked = new Set(folders.filter(f => f.markers?.length).map(f => f.id));
  for (const id of result.introductions || []) {
    if (!included(id)) continue;
    const file = labels[id - 1];
    const project = labels[file.parent - 1];
    const group = project.parent || 0;
    const row = {
      id,
      file,
      project,
      group,
      parent: labels[group - 1],
      marked: marked.has(file.parent)
    };
    options.push(row);
    if (!preferred.has(file.parent) || /^readme\.md$/i.test(file.title))
      preferred.set(file.parent, row);
  }
  if (!options.length) return null;
  const projects = [...preferred.values()].sort((a, b) => Number(b.marked) - Number(a.marked));
  const suggested = balancedIntroductions(labels, projects);
  const ids = new Set(suggested.map(row => row.id));
  const containers = new Set();
  for (const folder of folders) {
    for (let i = labels[folder.id - 1].parent; i; i = labels[i - 1].parent) containers.add(i);
  }
  const withoutIntro = folders
    .filter(({ id }) => !preferred.has(id) && (marked.has(id) || !containers.has(id)))
    .map(({ id, markers }) => ({ folder: labels[id - 1], markers }));
  return {
    suggested,
    options: [...suggested, ...options.filter(row => !ids.has(row.id))],
    total: new Set([...marked, ...preferred.keys()]).size,
    readable: preferred.size,
    withoutIntro
  };
}

export function reportGuide(active, draft) {
  const group = active[0].group;
  const name =
    active.length === 1
      ? active[0].project.title
      : group && active.every(row => row.group === group)
        ? active[0].parent.title
        : 'My projects';
  return {
    name,
    scope: 'context',
    overview: draft.overview,
    ...(draft.connections && { connections: draft.connections }),
    first: draft.first,
    reason: draft.reason,
    projects: active.map((row, i) => ({
      title: row.project.title,
      description: draft.projects[i].description
    }))
  };
}

export function projectGuideFlow(ui) {
  const {
    body,
    footer,
    screen,
    primary,
    run,
    current,
    request,
    disclosure,
    progress,
    runManagerReview,
    leave
  } = ui;
  const editor = guideEditor(ui);
  function begin(proposal, inspection, returnToInspection, partial, previous) {
    const { options, suggested, total, readable, withoutIntro } = proposal;
    const selected = previous ?? new Set(suggested.map(row => row.id));
    const back = () => returnToInspection(selected);
    let excerpts = [];
    let sharing;
    const chosen = () => options.filter(row => selected.has(row.id));
    const introductionRequest = () => ({
      ...inspection,
      introductions: excerpts.filter(item => sharing.has(item.document))
    });
    const found = 'Found ' + total + ' possible project' + (total === 1 ? '' : 's');
    function sources() {
      body.append(
        node(
          'p',
          found +
            (readable < total ? ' · ' + readable + ' with readable introductions' : '') +
            (readable === 1
              ? '. I can explain what this introduction says and where to start.'
              : '. Choose up to six introductions. I’ll explain each project and look for connections.'),
          'look-lead'
        )
      );
      const list = node('div', '', 'guide-intros');
      const more = node('details', '', 'init-sources');
      const tally = node('small', '', 'look-safety');
      footer.prepend(tally);
      const next = primary('Read locally', () => {
        progress('Reading…', [found], 'Reading the selected introductions on this device…');
        return run(
          'Files stay on this device. You’ll choose what to share.',
          async signal => {
            const introductions = chosen().map(row => ({ document: row.id }));
            try {
              const local = await request(
                'look_guide_read',
                { ...inspection, introductions },
                undefined,
                signal
              );
              if (!current() || signal.aborted) return;
              if (
                local.introductions.length !== introductions.length ||
                local.introductions.some(
                  (item, i) =>
                    item.document !== introductions[i].document || !item.excerpt || !item.proof
                )
              )
                throw Error('Couldn’t verify the selected introductions. Start a fresh review.');
              excerpts = local.introductions;
              sharing = new Set(selected);
              await checkPreview(signal);
            } finally {
              if (current() && (signal.aborted || !excerpts.length)) back();
            }
          },
          true
        );
      });
      const fields = [];
      const update = () => {
        tally.textContent =
          selected.size +
          ' selected · Up to 1 MiB each. You’ll see the excerpts before anything is sent.';
        next.disabled = !selected.size;
        const used = new Set(chosen().map(row => key(row.project.title)));
        for (const [field, row] of fields)
          field.disabled =
            !field.checked && (selected.size >= limit || used.has(key(row.project.title)));
      };
      const visible = new Set([...suggested.map(row => row.id), ...selected]);
      more.append(node('summary', 'More introductions (' + (options.length - visible.size) + ')'));
      for (const row of options) {
        const label = node('label', '', 'guide-intro');
        const input = node('input');
        input.type = 'checkbox';
        input.checked = selected.has(row.id);
        input.onchange = () => {
          if (input.checked) selected.add(row.id);
          else selected.delete(row.id);
          update();
        };
        fields.push([input, row]);
        const name = node('div');
        name.append(node('strong', row.project.location.trail), node('small', row.file.title));
        label.append(input, name);
        (visible.has(row.id) ? list : more).append(label);
      }
      body.append(list);
      if (options.length > visible.size) body.append(more);
      if (withoutIntro.length) {
        const other = node('details', '', 'init-sources');
        other.append(
          node('summary', 'Folders without a readable introduction (' + withoutIntro.length + ')'),
          node(
            'small',
            'These stay out of the report. Open the inspection details to review names and project markers.'
          )
        );
        for (const { folder, markers } of withoutIntro)
          other.append(
            node('strong', folder.location.trail),
            node('small', markers?.length ? markers.join(' · ') : 'No project marker seen')
          );
        other.ontoggle = () => {
          if (other.open) other.scrollIntoView({ block: 'nearest' });
        };
        body.append(other);
      }
      update();
    }

    function draft(plan) {
      const look = introductionRequest();
      const active = chosen().filter(row => sharing.has(row.id));
      const n = active.length;
      progress(
        'Reviewing…',
        [
          found,
          'Read ' +
            excerpts.length +
            (excerpts.length === 1 ? ' introduction' : ' introductions') +
            ' on this device'
        ],
        n === 1 ? 'Finding a starting point…' : 'Checking how the projects fit together…'
      );
      return runManagerReview(
        'look_guide_draft',
        look,
        plan,
        [
          button('Back to preview', review),
          button('Change sources', back),
          button('Done', () => leave())
        ],
        answer => {
          const data = answer.draft;
          if (
            !data.overview ||
            !data.reason ||
            !Number.isInteger(data.first) ||
            data.first < 1 ||
            data.first > n ||
            data.projects.length !== n ||
            data.projects.some(
              (p, i) =>
                p.id !== i + 1 ||
                !p.description ||
                !p.quote ||
                !look.introductions[i].excerpt.includes(p.quote)
            )
          )
            throw Error('Couldn’t match the report to these excerpts.');
          editor.draft(reportGuide(active, data), { answer, look, active, total, partial });
        }
      );
    }
    function showPreview(plan) {
      screen('Review before sending', 'Ready to share');
      body.append(
        node(
          'p',
          'Check for private details. Only checked project names, titles and excerpts go to the manager. Each excerpt is up to 1,536 bytes.'
        )
      );
      const list = node('div', '', 'guide-intros');
      for (const row of chosen()) {
        const item = excerpts.find(intro => intro.document === row.id);
        const label = node('label', '', 'guide-intro');
        const input = node('input');
        input.type = 'checkbox';
        input.checked = sharing.has(row.id);
        input.onchange = () => {
          if (input.checked) sharing.add(row.id);
          else sharing.delete(row.id);
          review();
        };
        const info = node('div');
        info.append(
          node('strong', row.file.location.trail),
          node('blockquote', item.excerpt, 'look-quote'),
          node('small', item.truncated ? 'Truncated · Beginning only' : 'End of excerpt')
        );
        label.append(input, info);
        list.append(label);
      }
      body.append(list);
      footer.replaceChildren(button('Keep on this device', back));
      if (!sharing.size) {
        body.append(node('small', 'Select at least one excerpt for the report.'));
      } else if (!plan) {
        footer.append(button('Check preview', review));
      } else {
        disclosure(body, plan);
        footer.prepend(
          node(
            'small',
            sharing.size + ' selected · ' + plan.provider + ' · ' + plan.model,
            'look-safety'
          )
        );
        primary('Send and review', () => draft(plan));
      }
    }
    async function checkPreview(signal) {
      showPreview();
      if (!sharing.size) return;
      const look = introductionRequest();
      const plan = await request('look_guide_preview', look, undefined, signal);
      if (!current() || signal.aborted) return;
      const items = JSON.parse(plan.payload);
      const active = chosen().filter(row => sharing.has(row.id));
      if (
        items.length !== active.length ||
        active.some(
          (row, i) =>
            plan.positions[i] !== row.id ||
            items[i].project !== row.project.title ||
            items[i].title !== row.file.title ||
            items[i].excerpt !== look.introductions[i].excerpt
        )
      )
        throw Error('Couldn’t verify this preview. Start a fresh review.');
      showPreview(plan);
    }
    function review() {
      return run('Checking the manager and your selection…', checkPreview);
    }
    sources();
  }
  return { begin, open: editor.open };
}

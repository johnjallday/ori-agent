import { node, button } from './personal-vault.js';
import { guideEditor } from './base-guide-editor.js';

const limit = 6;
const key = name => name.trim().toLowerCase();

// Keep sibling introductions together without claiming a shared purpose.
export function introductionOptions(result, look) {
  const labels = result.labels;
  const omitted = new Set(look.omit);
  const focus = new Set(look.focus);
  const groups = new Map();
  const options = [];
  const marked = new Set((result.folders || []).filter(f => f.markers?.length).map(f => f.id));
  for (const id of result.introductions || []) {
    let included = !focus.size;
    for (let i = id; i; i = labels[i - 1].parent) {
      if (omitted.has(i)) {
        included = false;
        break;
      }
      if (focus.has(i)) included = true;
    }
    if (!included) continue;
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
    if (!groups.has(group)) groups.set(group, new Map());
    const projects = groups.get(group);
    const name = key(project.title);
    if (!projects.has(name) || /^readme\.md$/i.test(file.title)) projects.set(name, row);
  }
  if (!options.length) return null;
  const clusters = [...groups.values()].map(rows =>
    [...rows.values()].sort((a, b) => Number(b.marked) - Number(a.marked))
  );
  const rank = rows => {
    if (rows.length < 2) return 0;
    if (rows[0].parent?.parent) return 3;
    return rows[0].group ? 2 : 1;
  };
  clusters.sort((a, b) => rank(b) - rank(a) || b.length - a.length);
  // Review the folder as a whole. Keep related projects together, but
  // don't drop an independent one when there is room for its introduction.
  const suggested = [];
  const names = new Set();
  for (const row of clusters.flat()) {
    const name = key(row.project.title);
    if (names.has(name)) continue;
    names.add(name);
    suggested.push(row);
    if (suggested.length === limit) break;
  }
  const ids = new Set(suggested.map(row => row.id));
  return {
    suggested,
    options: [...suggested, ...options.filter(row => !ids.has(row.id))],
    total: new Set([...marked, ...options.map(row => row.file.parent)]).size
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
    const { options, suggested, total } = proposal;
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
          found + '. Choose up to six introductions to explain what’s here and where to start.',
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

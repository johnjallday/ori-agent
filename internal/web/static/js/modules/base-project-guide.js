import { node, button } from './personal-vault.js';
import { guideEditor } from './base-guide-editor.js';

const limit = 6;
const num = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const key = name => name.trim().toLowerCase();

// A shared parent is a reason to ask, never proof of a relationship. Prefer
// a group nested under a collection to a grab bag of its top-level folders.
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
  const suggested = clusters[0].slice(0, limit);
  const ids = new Set(suggested.map(row => row.id));
  return {
    suggested,
    options: [...suggested, ...options.filter(row => !ids.has(row.id))],
    parent: suggested[0].parent,
    total: new Set([...marked, ...options.map(row => row.file.parent)]).size
  };
}

export function showGuideOffer(body, screen, proposal) {
  const { suggested, parent, total } = proposal;
  const n = suggested.length;
  const together = n > 1 && parent;
  const what = suggested.every(row => /^readme\./i.test(row.file.title)) ? 'README' : 'project';
  screen(
    together
      ? num[n] + ' projects look connected'
      : n > 1
        ? 'Get to know these projects'
        : 'Get to know ' + suggested[0].project.title
  );
  const count = total > 1 ? 'I found ' + total + ' possible projects. ' : '';
  const where = together
    ? 'These ' + num[n].toLowerCase() + ' sit together in “' + parent.title + '”. '
    : '';
  const why = n > 1 ? ' to see how they fit together?' : ' to draft a guide for this Base?';
  body.append(
    node(
      'p',
      count +
        where +
        'Can I read ' +
        (n > 1 ? 'their ' : 'the ') +
        what +
        ' introduction' +
        (n > 1 ? 's' : '') +
        why,
      'look-lead'
    )
  );
  const box = node('div', '', 'project-guide-box');
  if (parent) box.append(node('strong', parent.location.trail, 'guide-parent'));
  const tree = node('ul', '', 'guide-branch');
  for (const row of suggested) tree.append(node('li', row.project.title));
  box.append(tree);
  if (total > n)
    box.append(
      node(
        'small',
        (total - n === 1 ? 'One other project' : total - n + ' other projects') +
          ' left for later. You can change the selection.'
      )
    );
  body.append(box);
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
    leave,
    manager,
    savedGuide,
    saveGuide,
    refresh
  } = ui;
  const editor = guideEditor({
    body,
    footer,
    screen,
    primary,
    run,
    current,
    leave,
    manager,
    savedGuide,
    saveGuide,
    refresh
  });
  function begin(proposal, inspection, back) {
    const { options, suggested } = proposal;
    const selected = new Set(suggested.map(row => row.id));
    let excerpts = [];
    let sharing;
    const chosen = () => options.filter(row => selected.has(row.id));
    const introductionRequest = () => ({
      ...inspection,
      introductions: excerpts.filter(item => sharing.has(item.document))
    });
    function sources() {
      screen('Which introductions can I read?');
      body.append(
        node(
          'p',
          'Choose one document per project, up to six. I’ll read up to 1 MiB each on this device and show the first 1,536 bytes of text. Nothing is sent.'
        )
      );
      const list = node('div', '', 'guide-intros');
      const tally = node('small');
      footer.replaceChildren(button('Back', back));
      const next = primary('Read locally', () =>
        run('Reading the selected introductions on this device…', async signal => {
          const introductions = chosen().map(row => ({ document: row.id }));
          const local = await request(
            'look_guide_read',
            { ...inspection, introductions },
            undefined,
            signal
          );
          if (!current()) return;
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
        })
      );
      const fields = [];
      const update = () => {
        tally.textContent = selected.size + ' selected';
        next.disabled = !selected.size;
        const used = new Set(chosen().map(row => key(row.project.title)));
        for (const [field, row] of fields)
          field.disabled =
            !field.checked && (selected.size >= limit || used.has(key(row.project.title)));
      };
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
        list.append(label);
      }
      body.append(tally, list);
      update();
    }

    function showPreview(plan) {
      screen('What ' + manager + ' will receive');
      body.append(
        node(
          'p',
          'Check for private details. Only the checked project names, document titles and excerpts will be used for this draft.'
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
      footer.replaceChildren(button('Back', sources), button('Keep on this device', back));
      if (!sharing.size) {
        body.append(node('small', 'Select at least one excerpt to draft a guide.'));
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
        primary('Send and draft guide', () =>
          run('Asking ' + manager + ' to draft your guide…', async signal => {
            // Require a new preview before another call if the reply gets lost.
            footer.replaceChildren(
              button('Back to preview', review),
              button('Keep on this device', back)
            );
            const look = introductionRequest();
            const answer = await request('look_guide_draft', look, plan.review, signal);
            if (!current()) return;
            const active = chosen().filter(row => sharing.has(row.id));
            if (
              answer.draft.projects.length !== active.length ||
              answer.draft.projects.some(
                (p, i) =>
                  p.id !== i + 1 ||
                  !p.description ||
                  !p.quote ||
                  !look.introductions[i].excerpt.includes(p.quote)
              )
            )
              throw Error('Couldn’t match the guide to these excerpts.');
            const group = active[0].group;
            const name =
              active.length === 1
                ? active[0].project.title
                : group && active.every(row => row.group === group)
                  ? active[0].parent.title
                  : 'My projects';
            const guide = {
              name,
              scope: '',
              projects: active.map((row, i) => ({
                title: row.project.title,
                description: answer.draft.projects[i].description
              }))
            };
            editor.draft(guide, { answer, look, active, back: review });
          })
        );
      }
    }
    async function checkPreview(signal) {
      showPreview();
      if (!sharing.size) return;
      const look = introductionRequest();
      const plan = await request('look_guide_preview', look, undefined, signal);
      if (!current()) return;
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

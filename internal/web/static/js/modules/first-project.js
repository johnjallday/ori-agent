import { node, button } from './personal-vault.js';
import { reviewName } from './blank-workspace.js';
import { discoveryList, discoveryTwin, twinWarning } from './workspace-destination.js';
import { canCreate, confirmDiscovery, createdPlace, discoveryFetch } from './discovery-creation.js';
import { releaseCreationReference } from './workspace-creation-operation.js';

// This branch has no access to the checklist, survey, Music plan or team.
// Use the same solo operation as Add workspace, with an explicit review.
export function projectStep({ body, actions, error, screen, active, run }, hq, back) {
  let name = '';
  function edit() {
    screen(
      'project',
      'What project are you starting?',
      'Give it a workspace of its own. You can start without a Base.'
    );
    const label = node('label', 'Project name', 'first-project-name');
    const input = node('input');
    input.value = name;
    input.maxLength = 60;
    input.placeholder = 'e.g. Summer exhibition';
    const review = button('Review project', () => run(preview), true);
    input.oninput = () => {
      name = input.value.trim().replace(/\s+/g, ' ');
      review.disabled = !name;
    };
    input.oninput();
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        review.click();
      }
    };
    label.append(input);
    body.append(label);
    actions.append(button('Cancel', back), review);
    input.focus();
  }
  async function check(owner) {
    canCreate(active);
    const list = await discoveryList(hq);
    if ((owner && owner !== list.owner) || !active())
      throw Error('Personal HQ changed. Reopen First steps.');
    if (
      list.workspaces.some(
        ws => ws.status !== 'trashed' && ws.name?.trim().toLowerCase() === name.toLowerCase()
      )
    )
      throw Error('That name is in use. Choose a different project name.');
    return list.owner;
  }
  async function preview() {
    const owner = await check();
    const twin = await discoveryTwin(name);
    if (!active()) return;
    screen('project', 'Create ' + name + '?', 'One standalone workspace · Solo');
    body.append(
      node(
        'p',
        'No Base, linked folder, manager or ticket. Your other selections won’t be applied.',
        'first-scope'
      )
    );
    if (twin) body.append(node('p', twinWarning(twin), 'first-scope'));
    const validate = async () => {
      await check(owner);
      if (JSON.stringify(await discoveryTwin(name)) !== JSON.stringify(twin))
        throw Error('Trash changed. Review the project name again.');
      canCreate(active);
    };
    const create = button(
      twin ? 'Start fresh' : 'Create workspace',
      () =>
        run(async () => {
          const send = discoveryFetch(hq);
          await validate();
          const ref = await reviewName(
            name,
            crypto.randomUUID(),
            null,
            !!twin,
            false,
            '',
            '',
            send
          );
          const outcome = await confirmDiscovery(send, ref, validate);
          const created = await createdPlace(hq, ref, outcome, false);
          releaseCreationReference(localStorage, ref);
          if (active()) window.location.assign(created.url);
        }),
      true
    );
    actions.append(button('Cancel', back), button('Edit name', edit), create);
    error.textContent = '';
  }
  edit();
}

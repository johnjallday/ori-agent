import { miniFolder } from './documents-folder-art.js';

export const chooseNames = 'Choose files and folders';

function icon(node, name) {
  const art = node('i', '', 'bi bi-' + name);
  art.setAttribute('aria-hidden', 'true');
  return art;
}

export function nameIcon(node, folder) {
  if (!folder) return icon(node, 'file-earmark-text-fill');
  const art = node('span', '', 'doc-name-folder');
  art.innerHTML = miniFolder();
  return art;
}

export function namesPrivacy(node, text) {
  const note = node('p', text, 'doc-names-privacy');
  note.prepend(icon(node, 'lock'));
  return note;
}

// Use the actual review batch. Some listed names can be outside the current
// page or ineligible for model review.
export function reviewFolders(data) {
  const folders = new Set(data.folders);
  return new Set(data.review_names?.filter(name => folders.has(name)));
}

export function canGroupNames(data) {
  return Boolean(data.can_ask && reviewFolders(data).size >= 2);
}

function travelExample(node) {
  const example = node('div', '', 'doc-example');
  const pair = node('div', '', 'doc-example-pair');
  const item = (text, art) => {
    const label = node('span', text);
    label.prepend(art);
    return label;
  };
  pair.append(
    item('Flights', nameIcon(node, true)),
    icon(node, 'plus-lg'),
    item('Hotels', nameIcon(node, true)),
    icon(node, 'arrow-right'),
    item('Travel', icon(node, 'collection-fill'))
  );
  example.append(node('small', 'Example'), pair);
  return example;
}

// This view is only for the saved local listing. A real suggestion or model
// observation takes precedence over the example.
export function insideDocuments({ node, button, panel }, data, { view, options, library, share }) {
  const file = data.files?.[0]?.name;
  const name = file || data.folders?.[0];
  const count = data.names_listed;
  const partial = data.partial || data.more;
  const location = node('div', '', 'doc-location');
  const root = node('strong', 'Documents');
  root.prepend(nameIcon(node, true));
  location.append(root);
  if (name) {
    const label = `${count} ${count === 1 ? 'item' : 'items'}`;
    const all = button(partial ? `View ${label}` : `View all ${label}`, view);
    all.append(icon(node, 'chevron-right'));
    const child = node('div', '', 'doc-location-child');
    child.append(nameIcon(node, !file), node('span', name));
    if (file) {
      const tag = node('small', 'Loose file');
      tag.title = 'Saved directly in Documents, outside any subfolder.';
      child.append(tag);
    }
    location.append(all, child);
  }
  panel.append(location);
  if (!name) panel.append(node('p', data.observation));
  if (partial)
    panel.append(node('p', 'Partial listing. See More options for progress.', 'doc-note'));

  const actions = node('div', '', 'doc-actions doc-intro-actions');
  if (library) actions.append(button('Open Library', () => library({})));
  const more = button('More options', options);
  more.classList.add('doc-options');
  actions.append(more);
  if (canGroupNames(data)) {
    const intro = node('section', '', 'doc-intro');
    intro.append(
      node('h3', 'Help me get to know your folders'),
      node(
        'p',
        'I’ll look for patterns in the names you choose and suggest ways to make your folders easier to find.'
      ),
      travelExample(node),
      node('p', 'Next time you’re looking for travel documents, you’ll know where to look.'),
      namesPrivacy(
        node,
        'Your files and folders stay exactly where they are. Only the names you approve will be shared with AI.'
      )
    );
    panel.append(intro);
    actions.append(button(chooseNames, share, true));
  } else if (name) {
    panel.append(
      namesPrivacy(node, 'I’ve only looked at names on this Mac. No files were opened.')
    );
  }
  panel.append(actions);
}

// The selection stays inspectable even when a destination is unavailable.
export function selectedNames(node, selected, folders, expanded) {
  const review = node('details', '', 'doc-selected');
  review.open = expanded;
  const list = node('ul', '');
  list.setAttribute('aria-label', 'Names to share');
  for (const name of selected) {
    const item = node('li', '');
    item.append(nameIcon(node, folders.has(name)), node('span', name));
    list.append(item);
  }
  const count = selected.length;
  review.append(
    node('summary', `Review ${count} selected ${count === 1 ? 'name' : 'names'}`),
    list
  );
  return review;
}

export function namesPreview({ node, preview, manager }, model, folders) {
  const heading = node('div', '', 'doc-between doc-question');
  const title = node('strong', `What you’re asking ${manager}`);
  title.prepend(icon(node, 'chat-left-text'));
  heading.append(title, node('small', model));
  const question =
    folders.size >= 2
      ? '“Which folders go together, and why?”'
      : '“What stands out about these names?”';
  preview.prepend(heading, node('p', question));
}

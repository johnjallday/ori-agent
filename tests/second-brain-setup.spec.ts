import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

import { customNotebook, notesLocation } from './helpers/notes-setup';
import { installLocalCdn } from './helpers/offline-cdn';
test.beforeEach(async ({ page }) => installLocalCdn(page));

// Set one up for me, in the browser, against the sandbox that
//   ./scripts/second-brain-demo.sh --create 8947
// prints. Its READY line carries DOCUMENTS, FOLLOW_UPS and PEOPLE:
//
//   PLAYWRIGHT_BASE_URL=http://localhost:8947 SECOND_BRAIN_DOCUMENTS="<DOCUMENTS>" \
//     SECOND_BRAIN_FOLLOW_UPS=3 SECOND_BRAIN_PEOPLE=2 \
//     npx playwright test tests/second-brain-setup.spec.ts --project=chromium --workers=1
//
// The sandbox has an empty Documents, no vault list, three open follow-ups and
// two approved People entries. The native folder dialog is never driven: the
// parent is pasted into the same path field the dialog's answer fills. The
// cases share one sandbox, so they run in order; each makes a differently
// named folder, so a re-run needs no cleanup beyond the disconnect it does.

// The server records the canonical path (on macOS /var is /private/var).
const documents = process.env.SECOND_BRAIN_DOCUMENTS
  ? realpathSync(process.env.SECOND_BRAIN_DOCUMENTS)
  : '';
const followUps = Number(process.env.SECOND_BRAIN_FOLLOW_UPS || 0);
const people = Number(process.env.SECOND_BRAIN_PEOPLE || 0);

test.describe.configure({ mode: 'serial' });
test.skip(
  !documents,
  'Run against scripts/second-brain-demo.sh --create: set PLAYWRIGHT_BASE_URL and SECOND_BRAIN_DOCUMENTS from its READY line.'
);

const ENDPOINT = '/api/personal-assistant/second-brain';
const stamp = Date.now();

type SecondBrain = {
  status: string;
  version: number;
  ask: { state: string };
  source?: { name: string; path: string; origin: string; open_link?: string };
  written_by_ori?: { count: number; last_at?: string };
  projects?: { name: string; rel: string; path: string }[];
};

async function secondBrain(request: APIRequestContext): Promise<SecondBrain> {
  const response = await request.get(ENDPOINT);
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).second_brain;
}

async function disconnect(request: APIRequestContext) {
  const current = await secondBrain(request);
  if (current.status === 'not_connected') return;
  const response = await request.post(`${ENDPOINT}/disconnect`, {
    data: { request_id: `spec-disconnect-${Date.now()}`, if_version: current.version }
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function resetGettingStarted(request: APIRequestContext) {
  const response = await request.post('/api/progression/reset', { data: {} });
  expect(response.ok(), await response.text()).toBeTruthy();
  await expect.poll(async () => (await secondBrain(request)).ask.state).toBe('pending');
}

async function openDrawer(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() =>
    Boolean(
      (
        window as unknown as {
          PersonalAssistantPanel?: { _state?: { personalAssistant?: unknown } };
        }
      ).PersonalAssistantPanel?._state?.personalAssistant
    )
  );
  const open = await page.evaluate(() =>
    Boolean(
      (
        window as unknown as { PersonalAssistantPanel?: { isOpen?: () => boolean } }
      ).PersonalAssistantPanel?.isOpen?.()
    )
  );
  if (!open) await page.locator('#personalAssistantLauncher').click();
  await expect(page.locator('#personalAssistantPanel')).toBeVisible();
}

const card = (page: Page) => page.locator('#personalAssistantSecondBrain');
const action = (page: Page, id: string) => card(page).locator(`[data-second-brain-action="${id}"]`);

// Start a named notebook in the sandbox's Documents from the real page.
async function startSetup(page: Page, request: APIRequestContext) {
  await disconnect(request);
  return customNotebook(page, documents);
}

const wizard = (page: Page) => page.locator('#notesSetupWizard');
const nameField = (page: Page) => wizard(page).getByLabel('Folder name');
const create = (page: Page) => wizard(page).getByRole('button', { name: 'Set it up' });

test('opening the drawer no longer offers setup when no vault is found', async ({
  page,
  request
}) => {
  await disconnect(request);
  await resetGettingStarted(request);
  await openDrawer(page);
  await expect(card(page)).toBeHidden();
  expect((await secondBrain(request)).ask.state).toBe('pending');
});

test('set one up in one click: the Workspace Directory, no picker, and Somewhere else comes back', async ({
  page,
  request
}) => {
  await disconnect(request);
  await resetGettingStarted(request);
  const place = (await secondBrain(request)) as SecondBrain & {
    setup_default?: { parent_name: string; path: string };
  };
  expect(place.setup_default?.path.endsWith('/My Notes')).toBe(true);
  await notesLocation(page);
  await expect(wizard(page)).toContainText(place.setup_default?.path as string);
  await create(page).click();
  // The server records the canonical path (on macOS /var is /private/var).
  await expect
    .poll(async () => (await secondBrain(request)).source?.path, { timeout: 25_000 })
    .toBe(join(realpathSync(join(place.setup_default?.path as string, '..')), 'My Notes'));
  await expect(card(page)).not.toContainText('Where should I set up');
  await disconnect(request);
  // The folder stays after a disconnect; move it so later cases start clean.
  renameSync(place.setup_default?.path as string, `${place.setup_default?.path} ${stamp}`);
});

test('a default place that is already taken says so and asks where, changing nothing', async ({
  page,
  request
}) => {
  await disconnect(request);
  await resetGettingStarted(request);
  const place = (await secondBrain(request)) as SecondBrain & {
    setup_default?: { path: string };
  };
  const taken = place.setup_default?.path as string;
  mkdirSync(taken);
  writeFileSync(join(taken, 'mine.md'), 'mine');
  await notesLocation(page);
  await create(page).click();
  await expect(wizard(page)).toContainText('already has something in it');
  await expect(nameField(page)).toBeVisible();
  expect(readdirSync(taken)).toEqual(['mine.md']);
  expect((await secondBrain(request)).status).toBe('not_connected');
  renameSync(taken, `${taken} taken ${stamp}`);
});

test('set one up: parent, name, confirm; the folder is made, seeded, connected and looked at', async ({
  page,
  request
}) => {
  await startSetup(page, request);
  const name = `Spec Brain ${stamp}`;
  await nameField(page).fill(name);
  await create(page).click();
  await expect(wizard(page)).toContainText(`${name} is ready`);
  await expect(wizard(page).getByRole('button', { name: 'Save an idea' })).toBeVisible();
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();

  const brain = join(documents, name);
  const current = await secondBrain(request);
  expect(current.status).toBe('connected');
  expect(current.source).toMatchObject({ name, path: brain, origin: 'created_by_ori' });
  expect(existsSync(join(brain, '.obsidian', 'app.json'))).toBe(true);
  expect(readFileSync(join(brain, 'README.md'), 'utf8')).toMatch(
    /^I'll keep Inbox, Daily, People, a note per project and what I know about you up to date; everything else is yours\./
  );
  for (const folder of ['Inbox', 'Daily', 'Projects', 'Areas', 'Resources', 'Archive', 'People']) {
    expect(existsSync(join(brain, folder, 'README.md')), folder).toBe(true);
  }
  const inbox = readdirSync(join(brain, 'Inbox')).filter(file => file !== 'README.md');
  const peopleNotes = readdirSync(join(brain, 'People')).filter(file => file !== 'README.md');
  expect(inbox).toHaveLength(followUps);
  expect(peopleNotes).toHaveLength(people);
  expect(peopleNotes).toContain('Dana Lee.md');
  const seeded = readFileSync(join(brain, 'Inbox', inbox[0]), 'utf8');
  expect(seeded).toMatch(/^---\nori: seed\nori_hash: [0-9a-f]{16}\n---\n/);
  expect(seeded).toContain('- [ ] ');

  // The look says the same, and marks the items as seeded.
  const look = (await (await request.get(`${ENDPOINT}/look`)).json()).look;
  expect(look.result.items.filter((item: { seeded?: boolean }) => item.seeded)).toHaveLength(
    followUps
  );
  expect(look.result.items.some((item: { suggested?: boolean }) => item.suggested)).toBe(false);
});

test('setup asks no project question first, and the question stays a later choice', async ({
  page,
  request
}) => {
  await disconnect(request);
  await resetGettingStarted(request);
  await customNotebook(page, documents);
  await expect(wizard(page).locator('[data-project-answer]')).toHaveCount(0);
  const name = `No Interview Brain ${stamp}`;
  await nameField(page).fill(name);
  await create(page).click();
  await expect
    .poll(async () => (await secondBrain(request)).status, { timeout: 25_000 })
    .toBe('connected');

  // Not asked is not skipped: the state says so, and nothing opens the
  // question on its own afterwards.
  const current = (await secondBrain(request)) as SecondBrain & {
    fill_in?: { project_ask?: string };
  };
  expect(current.fill_in?.project_ask).toBe('deferred');
  expect(readdirSync(join(documents, name, 'Projects'))).toEqual(['README.md']);
  await page.reload();
  await openDrawer(page);
  await expect(page.locator('[data-project-answer]')).toHaveCount(0);
  // The explicit way in remains (the Give Ori a project mission's own link);
  // the first-week spec drives that question to a written note.
  await page.goto('/?quest=second-brain-project');
  await expect(page.locator('#personalAssistantPanel')).toBeVisible({ timeout: 20_000 });
  await expect(card(page)).toContainText("What's the main thing you're working on right now?");
  await disconnect(request);
});

test('a target that already has content is refused with one sentence and nothing changes', async ({
  page,
  request
}) => {
  await startSetup(page, request);
  const name = `Spec Brain ${stamp}`; // made by the previous case
  const before = readdirSync(join(documents, name)).sort();
  await nameField(page).fill(name);
  await create(page).click();
  await expect(wizard(page)).toContainText(`${name} already has something in it`);
  await expect(nameField(page)).toBeVisible();
  expect((await secondBrain(request)).status).toBe('not_connected');
  expect(readdirSync(join(documents, name)).sort()).toEqual(before);
});

test('a name with a slash is refused before anything is sent', async ({ page, request }) => {
  await startSetup(page, request);
  let created = false;
  page.on('request', sent => {
    if (sent.url().endsWith(`${ENDPOINT}/create`)) created = true;
  });
  await nameField(page).fill('../escape');
  await expect(create(page)).toBeDisabled();
  await expect(wizard(page)).toContainText('Choose a simple folder name, without slashes.');
  expect(created).toBe(false);
});

// setUpViaApi sets a second brain up the way the drawer does (a parent from
// the picker's typed-path answer, then /create) and waits for its first look.
async function setUpViaApi(request: APIRequestContext, name: string) {
  await disconnect(request);
  const picked = await request.post('/api/folder-picker/select-path', {
    data: { path: documents }
  });
  const token = (await picked.json()).selection_token;
  expect(token, await picked.text()).toBeTruthy();
  const created = await request.post(`${ENDPOINT}/create`, {
    data: { selection_token: token, name, request_id: `spec-create-${name.replace(/\W+/g, '-')}` }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  await expect
    .poll(async () => (await (await request.get(`${ENDPOINT}/look`)).json()).look.state, {
      timeout: 75_000
    })
    .toBe('finished');
  return join(documents, name);
}

async function writtenCount(request: APIRequestContext): Promise<number> {
  return (await secondBrain(request)).written_by_ori?.count ?? -1;
}

test('saving a Journal copies it to Daily, refreshes it, and leaves an edited note alone', async ({
  request
}) => {
  const brain = await setUpViaApi(request, `Journal Brain ${stamp}`);
  const day = '2031-02-03';
  const daily = join(brain, 'Daily', `${day}.md`);
  const before = await writtenCount(request);
  const save = async (content: string) => {
    const response = await request.post('/api/personal-hq/journal/save', {
      data: { local_date: day, content }
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };

  expect((await save('# End of day\n\nShipped the mix.')).daily_note).toBe('mirrored');
  const first = readFileSync(daily, 'utf8');
  expect(first).toMatch(/^---\nori: journal\nori_hash: [0-9a-f]{16}\n---\n# End of day/);
  expect(first).toContain('Shipped the mix.');
  expect(await writtenCount(request)).toBe(before + 1);

  // Saved again with the note untouched: refreshed.
  expect((await save('# End of day\n\nShipped the mix and the video.')).daily_note).toBe(
    'mirrored'
  );
  expect(readFileSync(daily, 'utf8')).toContain('and the video.');

  // The user edits it; the next save leaves it alone and says so.
  const edited = `${readFileSync(daily, 'utf8')}\nMy own thought.\n`;
  writeFileSync(daily, edited);
  const third = await save('# End of day\n\nA newer draft.');
  expect(third.daily_note).toBe('user_owned');
  expect(third.note_id).toBeTruthy();
  expect(readFileSync(daily, 'utf8')).toBe(edited);
});

test('the connection card shows what Ori wrote and takes a note into Inbox', async ({
  page,
  request
}) => {
  const brain = await setUpViaApi(request, `Capture Brain ${stamp}`);
  const before = await writtenCount(request);
  await openDrawer(page);
  await page.evaluate(() =>
    (
      window as unknown as { PersonalAssistantSecondBrain: { openManage: () => Promise<void> } }
    ).PersonalAssistantSecondBrain.openManage()
  );
  await expect(card(page)).toContainText(`Connected · Capture Brain ${stamp}`);
  await expect(card(page)).toContainText(`Written by Ori: ${before} notes`);
  await expect(card(page).getByRole('link', { name: 'Open in Obsidian' })).toBeVisible();

  // An empty note is refused in the box, before anything is sent.
  await action(page, 'capture').click();
  await expect(card(page)).toContainText('Write the note first.');
  expect(await writtenCount(request)).toBe(before);

  const box = card(page).locator('[data-second-brain-capture]');
  // The box fills the card rather than shrinking to its label.
  const boxWidth = (await box.boundingBox())?.width ?? 0;
  const areaWidth =
    (await card(page).locator('.pa-second-brain__capture').boundingBox())?.width ?? 1;
  expect(boxWidth).toBeGreaterThan(areaWidth - 4);
  await box.fill('Spec note one');
  await action(page, 'capture').click();
  await expect(card(page)).toContainText('Saved to Inbox as');
  await expect.poll(() => writtenCount(request)).toBe(before + 1);
  await expect(card(page)).toContainText(`Written by Ori: ${before + 1} notes`);
  // The same words again are a second note, never an overwrite.
  await box.fill('Spec note one');
  await action(page, 'capture').click();
  await expect.poll(() => writtenCount(request)).toBe(before + 2);

  const notes = readdirSync(join(brain, 'Inbox')).filter(file => file.includes('spec-note-one'));
  expect(notes).toHaveLength(2);
  const note = readFileSync(join(brain, 'Inbox', notes.sort()[0]), 'utf8');
  expect(note).toMatch(
    /^---\nori: capture\nori_hash: [0-9a-f]{16}\n---\nSpec note one\n\nCaptured by Ori on \d{4}-\d{2}-\d{2}\./
  );
});

test('a project note is offered as a workspace on request and nothing is created until Create', async ({
  page,
  request
}) => {
  const brain = await setUpViaApi(request, `Project Brain ${stamp}`);
  mkdirSync(join(brain, 'Projects', 'Launch'), { recursive: true });
  writeFileSync(
    join(brain, 'Projects', 'Launch', 'Plan.md'),
    '# Launch plan\n\n- [ ] Book the venue\n'
  );
  const before = await (await request.get('/api/workspaces')).json();

  await openDrawer(page);
  await page.evaluate(() =>
    (
      window as unknown as { PersonalAssistantSecondBrain: { openManage: () => Promise<void> } }
    ).PersonalAssistantSecondBrain.openManage()
  );
  const project = card(page).getByRole('button', { name: 'Make Launch a workspace' });
  await expect(project).toBeVisible();
  await project.click();

  // The form opens in anchored mode, on that folder, with the project's name.
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(page.locator('#workspaceFolderModeAnchored')).toBeChecked();
  await expect(page.locator('#workspaceAnchorPath')).toHaveValue(join(brain, 'Projects', 'Launch'));
  await expect(page.locator('#folderNameInput')).toHaveValue('Launch');
  expect(await (await request.get('/api/workspaces')).json()).toEqual(before);
  // Nothing was written into the notes.
  expect(readdirSync(join(brain, 'Projects', 'Launch'))).toEqual(['Plan.md']);
});

test('a capture that looks like a secret is refused and nothing is written', async ({
  request
}) => {
  const brain = await setUpViaApi(request, `Secret Brain ${stamp}`);
  const before = readdirSync(join(brain, 'Inbox')).sort();
  const response = await request.post(`${ENDPOINT}/capture`, {
    data: {
      text: 'my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      request_id: `spec-secret-${stamp}`
    }
  });
  expect(response.status()).toBe(400);
  expect(await response.text()).not.toContain('sk-ant');
  expect(readdirSync(join(brain, 'Inbox')).sort()).toEqual(before);
});

test('disconnecting is reviewed first and leaves the folder and everything in it', async ({
  page,
  request
}) => {
  // Whatever folder the earlier cases left connected, set up by Ori.
  const current = await secondBrain(request);
  expect(current.status).toBe('connected');
  expect(current.source?.origin).toBe('created_by_ori');
  const name = current.source!.name;
  const brain = current.source!.path;
  const before = readdirSync(join(brain, 'Inbox')).sort();
  expect(before.length).toBeGreaterThan(0);
  await openDrawer(page);
  await page.evaluate(() =>
    (
      window as unknown as { PersonalAssistantSecondBrain: { openManage: () => Promise<boolean> } }
    ).PersonalAssistantSecondBrain.openManage()
  );
  await expect(card(page)).toContainText(`Connected · ${name}`);
  await expect(card(page)).toContainText('Ori keeps this folder');
  await expect(card(page)).toContainText('One notes folder can be connected at a time.');

  // Disconnect opens the review; Keep it connected changes nothing.
  await action(page, 'disconnect').click();
  await expect(card(page).getByRole('heading', { name: `Disconnect ${name}?` })).toBeVisible();
  await expect(card(page)).toContainText('The folder and every note in it stay where they are.');
  await expect(card(page)).toContainText(
    'If you connect this folder again later, Ori will only read it.'
  );
  await action(page, 'cancel').click();
  await expect(card(page)).toContainText(`Connected · ${name}`);
  expect((await secondBrain(request)).status).toBe('connected');

  await action(page, 'disconnect').click();
  await action(page, 'confirm-disconnect').click();
  await expect(card(page)).toContainText(`Disconnected ${name}.`);
  await expect(card(page)).toContainText('Notes building in My HQ');
  await expect(card(page).getByRole('button')).toHaveCount(0);
  expect((await secondBrain(request)).status).toBe('not_connected');
  expect(readdirSync(join(brain, 'Inbox')).sort()).toEqual(before);
  expect(existsSync(join(brain, 'README.md'))).toBe(true);
});

import { expect, test, type Locator } from '@playwright/test';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { startWorkspaceBuildModel } from './helpers/workspace-build-model';

// Run through scripts/e2e-documents-collections.sh <port> teach. It owns a
// fresh demo, restarts it between the two phases and answers with this stub.
const sandbox = process.env.ORI_COLLECTION_DEMO;
const phase = process.env.ORI_COLLECTION_PHASE;
const evidence = process.env.ORI_COLLECTION_EVIDENCE || 'tasks/evidence-teach-my-manager';
const files: Record<string, string> = {
  Prints: 'Harbor v6.wav',
  Exports: 'Harbor v7.wav',
  Receipts: 'March.pdf',
  Statements: 'March.pdf',
  Reading: 'Essay.pdf',
  Archive: 'Essay.pdf',
  Travel: 'Itinerary.pdf'
};
let stop: Awaited<ReturnType<typeof startWorkspaceBuildModel>> | undefined;
test.afterEach(async () => {
  await stop?.();
});
test.skip(!sandbox || !phase?.startsWith('teach'), 'requires the isolated teach demo');

const choice = (name: string, use: string) => ({
  label: name,
  guidance: `Use ${name} for ${use}.`
});
const sendWhich = 'Which mix should I send the client?';
// A repeated request comes back with other titles, another order of names and
// choices, and other questions. The matters stay the same.
const wording = (first: boolean) => {
  const about = (...names: string[]) => (first ? names : names.reverse());
  return {
    overview: 'These names suggest mixes, records and reading.',
    questions: [
      {
        section: first ? 'Client mixes' : 'Audio work',
        about: about('Prints', 'Exports'),
        question: first
          ? 'Which folder holds client-ready mixes, Prints or Exports?'
          : 'Where are the finished mixes?',
        context: 'Exports has a newer file, but the names don’t say which one a client gets.',
        choices: about('Prints', 'Exports').map(name => ({
          ...choice(name, 'client-ready mixes'),
          ...(name === 'Prints' && {
            follow_up: {
              question: 'What if Exports has a newer mix?',
              choices: [
                { label: 'Still send Prints', guidance: 'Prints wins over a newer mix.' },
                { label: 'Tell you first', guidance: 'Tell me when Exports is newer.' }
              ]
            }
          })
        })),
        example: sendWhich
      },
      {
        section: first ? 'Records' : 'Paperwork',
        about: about('Receipts', 'Statements'),
        question: first ? 'Which should I use for taxes?' : 'Which record counts?',
        choices: about('Receipts', 'Statements').map(name => choice(name, 'taxes')),
        example: 'Find my tax papers for March.'
      },
      {
        section: first ? 'Reading room' : 'Papers',
        about: about('Reading', 'Archive'),
        question: first ? 'Which holds papers to read next?' : 'Where do unread papers go?',
        choices: about('Reading', 'Archive').map(name => choice(name, 'papers to read'))
      }
    ],
    sections: [
      {
        title: first ? 'Trips' : 'Journeys',
        names: ['Travel'],
        observation: 'Travel holds an itinerary.',
        guidance: 'Look in Travel first for bookings.'
      }
    ]
  };
};

test('Arthur asks in chat, keeps only what is saved and waits when a question was skipped', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(120000);
  page.setDefaultTimeout(10000);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  const home = join(base, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(process.env.LM_STUDIO_BASE_URL).toBe('http://127.0.0.1:8940/v1');
  await installLocalCdn(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = join(home, 'Documents');
  const saved = join(home, 'Ori Workspaces', 'documents', 'BASE.md');
  let turns = 0;
  const systems: string[] = [];
  const asked: string[] = [];
  const suggestions = [
    { section: 'client mixes', guidance: 'Use Exports for client-ready mixes.' },
    {
      section: 'Client mixes',
      guidance: 'Use Prints for client-ready mixes. Tell me if Exports is newer.'
    }
  ];
  let suggesting = false;
  stop = await startWorkspaceBuildModel({
    guideMarker: 'Use Prints for client-ready mixes.',
    documentsReply: (_folders, _inside, guide) => {
      expect(guide).toBe(true);
      return wording(phase === 'teach' && ++turns === 1);
    },
    chatReply: ({ tools, system, last }) => {
      if (last.role === 'user') asked.push(last.content);
      if (!suggesting || !tools.includes('propose_guide_update'))
        return { text: 'Send Harbor v6 from Prints.' };
      expect(system).toContain('never gives permission to open, send, share, move or change');
      if (last.role === 'tool') return { text: 'Understood. You can keep that for next time.' };
      systems.push(system);
      return { call: { name: 'propose_guide_update', arguments: suggestions.shift() } };
    }
  });
  const card = page.locator('#workspaceDocumentsLook');
  const inCard = (name: string | RegExp) =>
    card.getByRole('button', { name, exact: typeof name === 'string' });
  const drawer = page.locator('#personalAssistantPanel');
  const chat = (name: string | RegExp) =>
    drawer.getByRole('button', { name, exact: typeof name === 'string' });
  const keep = (name: string | RegExp) => drawer.getByRole('checkbox', { name });
  const composer = page.locator('#personalAssistantInput');
  const latest = drawer.locator('.documents-talk--wide').last();
  const teach = page.locator('[data-documents-guide]');
  // The drawer lies over the Overview on this width.
  const closeChat = () => page.locator('#personalAssistantClose').click();
  const waiting = teach.locator('.wi-waiting');
  const firstLook = page.locator('[data-documents-first-look]');
  const type = async (text: string) => {
    await composer.fill(text);
    await page.locator('#personalAssistantSend').click();
  };
  const fits = async (target: Locator, scene: string) => {
    expect(
      await target.evaluate(el => {
        const wide = [el, ...el.querySelectorAll('.documents-talk, .documents-talk__noted')];
        return wide
          .filter(row => row.scrollWidth > row.clientWidth + 1)
          .concat(el.getBoundingClientRect().right > innerWidth + 1 ? [el] : [])
          .map(row => row.className);
      }),
      scene
    ).toEqual([]);
  };
  const shots = async (scene: string, target: Locator = drawer) => {
    for (const [width, theme] of [
      [390, 'light'],
      [320, 'dark'],
      [1280, 'dark'],
      [1280, 'light']
    ] as const) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 970 });
      await page.evaluate(
        value => document.documentElement.setAttribute('data-bs-theme', value),
        theme
      );
      await fits(target, `${scene} fits ${width}`);
      await target.screenshot({
        path: `${evidence}/${scene}-${width}-${theme}.png`,
        animations: 'disabled',
        // On phones the launcher floats over whatever is behind it.
        style: '.personal-assistant-launcher { visibility: hidden; }'
      });
    }
  };
  const originals = async () =>
    Promise.all(
      (await readdir(root, { recursive: true })).sort().map(async name => {
        const { ino, mode, mtimeMs } = await stat(join(root, name));
        return { name, ino, mode, mtimeMs };
      })
    );
  const guide = () => readFile(saved, 'utf8');

  if (phase === 'teach-restart') {
    await page.goto('/workspaces/documents?mode=details');
    const before = await originals();
    // Nothing the owner left open was lost, and nothing they settled is asked.
    await expect(waiting).toHaveText('2 questions');
    await teach.click();
    await expect(latest).toContainText('Two questions are still open');
    await shots('revisit');
    await chat('Answer them now').click();
    await expect(latest).toContainText('Question 1 of 2');
    await expect(latest.getByRole('heading')).toHaveText('What if Exports has a newer mix?');
    await chat('Tell you first').click();
    await expect(latest.getByRole('heading')).toHaveText('Where do unread papers go?');
    await chat('Reading').click();
    await expect(latest).toContainText('Here’s what I’d add');
    // What the owner already saved is folded away, and the change shows both.
    await expect(latest.locator('del')).toContainText('Use Prints for client-ready mixes.');
    await chat('Save 2 to my guide').click();
    await expect(latest).toContainText('I’ll use both in every chat here');
    await expect(waiting).toBeHidden();
    expect(await guide()).toContain('Use Reading for papers to read.');
    expect(await guide()).toContain('Tell me when Exports is newer.');

    // Correct an earlier answer. The follow-up only made sense with the old one.
    await chat('See my guide').click();
    await expect(card.getByRole('heading', { name: 'What Arthur knows' })).toBeVisible();
    await card.getByText(/Questions you answered · 3/).click();
    await inCard(/^Answer again: Which folder holds client-ready mixes/).click();
    await expect(card).toBeHidden();
    await expect(latest.getByRole('heading')).toContainText('client-ready mixes');
    await expect(chat('Keep my answer')).toBeVisible();
    await chat('Exports').click();
    await expect(latest.locator('del')).toContainText('Use Prints');
    // A tapped answer never leaves the next card out of sight.
    await expect(chat('Save 1 to my guide')).toBeInViewport({ ratio: 1 });
    await expect(chat('New reply')).toBeHidden();
    await shots('correction');
    await chat('Save 1 to my guide').click();
    await expect(latest).toContainText('Saved.');
    const now = await guide();
    expect(now).toContain('Use Exports for client-ready mixes.');
    expect(now).not.toContain('Use Prints');
    expect(now).not.toContain('Tell me when Exports is newer');
    expect(await originals()).toEqual(before);
    expect(errors).toEqual([]);
    return;
  }

  await freshGuidedHQ(request);
  const model = await request.post('/api/settings/system-model', {
    data: { provider: 'lmstudio', model: 'ori-synthetic-model' }
  });
  expect(model.ok(), await model.text()).toBeTruthy();
  for (const [folder, file] of Object.entries(files)) {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(join(root, folder, file), 'synthetic', { flag: 'wx' });
  }
  const before = await originals();
  const headers = { Origin: baseURL! };
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function quick(action: string, fields = {}) {
    const r = await request.post('/api/personal-assistant/everyday-folders', {
      headers,
      data: { hq, action, ...fields }
    });
    expect(r.status(), await r.text()).toBe(200);
    return (await r.json()).folders.find((f: { key: string }) => f.key === 'documents');
  }
  const review = await quick('review');
  const setup = await quick('setup', { selected: { documents: review.review } });
  const row = await quick('hire', {
    hires: {
      documents: {
        name: 'Arthur',
        character: setup.character,
        workspace_id: setup.workspace_id,
        review: setup.hire_review
      }
    }
  });
  await page.goto('/workspaces/documents?mode=details');

  // Teaching needs neither a first look nor a model.
  await expect(teach).toHaveAccessibleName('Teach Arthur');
  await teach.press('Enter');
  await expect(latest).toContainText('I haven’t looked at the names in Documents yet');
  await expect(latest.locator('.documents-talk__bubble')).toBeFocused();
  await chat('Tell you something').click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveAttribute('placeholder', 'What should I know?');
  await type('Tell me two days before a deadline.');
  await expect(keep('How I work')).toBeChecked();
  await chat('Edit How I work').click();
  await drawer.getByLabel('What is it about?').fill('Deadlines');
  await drawer.getByLabel(/What to remember about/).press('Escape');
  await expect(keep('Deadlines')).toBeChecked();
  await shots('tell-first');

  // A first look that finishes in another tab redraws the Overview behind it.
  const tab = await page.context().newPage();
  await installLocalCdn(tab);
  await tab.goto('/workspaces/documents?mode=details');
  await tab.locator('[data-documents-first-look]').click();
  await Promise.all([
    tab.waitForEvent('load'),
    tab.getByRole('button', { name: 'Start first look' }).click()
  ]);
  await tab.locator('[data-documents-first-look]').click();
  await expect(tab.getByRole('button', { name: 'Talk it through with Arthur' })).toBeVisible();
  await tab.close();
  const refreshed = await page.evaluate(async () => {
    const { showAssignedFolderLook } = await import(
      '/js/modules/workspace-folder-first-look.js' as string
    );
    const { page: detail } = (
      window as unknown as { workspaceCommand: { page: { documentsManager: unknown } } }
    ).workspaceCommand;
    const manager = detail.documentsManager;
    await showAssignedFolderLook(detail);
    return manager !== detail.documentsManager;
  });
  expect(refreshed).toBe(true);
  await expect(keep('Deadlines')).toBeChecked();
  await expect(waiting).toHaveText('Not saved yet');
  await chat('Not now').click();
  await expect(stat(saved)).rejects.toMatchObject({ code: 'ENOENT' });

  // First look leads into the chat. Nothing is sent before the owner agrees.
  await page.reload();
  await firstLook.click();
  await inCard('Talk it through with Arthur').click();
  await expect(card).toBeHidden();
  const askThem = chat(/^Ask me about these \d+ names$/);
  await expect(askThem).toBeEnabled();
  await expect(latest).toContainText(/The names go to lmstudio .*· ori-synthetic-model\./);
  await expect(latest).toContainText('I won’t open any files.');
  await shots('consent');
  await chat('Choose names').click();
  await shots('names');
  await drawer.getByRole('checkbox', { name: 'Travel', exact: true }).uncheck();
  await expect(askThem).toBeEnabled();
  await drawer.getByRole('checkbox', { name: 'Travel', exact: true }).check();
  await expect(askThem).toBeEnabled();
  await chat('Hide names').click();
  expect(turns).toBe(0);
  await askThem.click();
  await expect(latest).toContainText('Question 1 of 3');
  expect(turns).toBe(1);
  const heading = latest.getByRole('heading');
  await expect(heading).toHaveText('Which folder holds client-ready mixes, Prints or Exports?');
  await expect(latest).toContainText('Exports has a newer file');
  await expect(composer).toHaveAttribute('placeholder', 'Or answer in your own words…');
  await shots('question');

  // A held Enter answers one question, never the next.
  await expect(latest.locator('.documents-talk__bubble')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(chat('Prints')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(heading).toHaveText('What if Exports has a newer mix?');
  await expect(latest).toContainText('Question 2 of 3');
  const noted = drawer.locator('.documents-talk__noted');
  await expect(noted.first()).toContainText('Use Prints for client-ready mixes.');

  // The owner’s own words are an answer too, and never leave this Mac.
  await chat(/^Change: Which folder holds client-ready mixes/).click();
  await expect(noted).toHaveCount(0);
  await type('x'.repeat(241));
  await expect(drawer).toContainText('Shorten this by 1.');
  await expect(composer).toHaveValue('x'.repeat(241));
  await type('Is it the newest one?');
  await expect(latest).toContainText('Is that your answer, or a question for me?');
  await expect(composer).toHaveValue('');
  await shots('doubt');
  await chat('Use as my answer').click();
  await expect(noted.first()).toContainText('Is it the newest one?');
  await expect(heading).toHaveText('Which should I use for taxes?');
  await chat(/^Change: Which folder holds client-ready mixes/).click();
  await chat('Prints').click();
  await chat('Skip').click();
  await expect(noted.last()).toContainText('I won’t assume anything');
  await expect(heading).toHaveText('Which should I use for taxes?');

  // A question of the owner’s goes to Arthur as ordinary chat, checked for
  // private records first. The open question comes back under the reply.
  await type('Which folder is the newest?');
  await chat('Ask Arthur').click();
  await expect(drawer).toContainText('Is this about private records? Nothing sent.');
  expect(asked).toEqual([]);
  await chat('Send as ordinary chat').click();
  await expect(drawer).toContainText('Send Harbor v6 from Prints.');
  await expect(drawer.locator('[data-message-role]').last()).toContainText('for taxes?');
  await shots('asked-between');
  await type('Statements, they are complete.');
  await shots('answered');

  // Only what the owner said is chosen. A guess waits to be checked.
  await expect(heading.first()).toHaveText('Here’s what I’d remember');
  await expect(keep('Client mixes')).toBeChecked();
  await expect(keep('Records')).toBeChecked();
  await expect(keep('Trips')).not.toBeChecked();
  await expect(latest).toContainText('I won’t use these unless you check them.');
  await chat('Edit Records').click();
  await drawer
    .getByLabel('What to remember about Records')
    .fill('Use Statements for taxes, they are complete.');
  await chat('Done editing Records').click();
  await expect(chat('Save 2 to my guide')).toBeEnabled();
  await shots('review');
  await keep('Trips').check();
  await expect(stat(saved)).rejects.toMatchObject({ code: 'ENOENT' });
  await chat('Save 3 to my guide').click();
  await expect(latest).toContainText('Saved. I’ll use all three in every chat here');
  const first = await guide();
  expect(first).toContain('Use Prints for client-ready mixes.');
  expect(first).toContain('Use Statements for taxes, they are complete.');
  expect(first).toContain('Look in Travel first for bookings.');
  expect(first).not.toContain('Reading');
  // No answer was ever a chat message.
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('Which folder is the newest?');

  // The question Arthur suggests goes out as it is. It comes back with what
  // the guide says, to compare.
  await chat(sendWhich).click();
  await expect(noted.last()).toContainText('Your guide on Client mixes');
  await expect(chat('Send as ordinary chat')).toHaveCount(0);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain(sendWhich);
  expect(stop.guideTurns()).toBe(1);
  await shots('saved');

  // What is still open waits on the button, also after a reload.
  await expect(waiting).toHaveText('2 questions');
  await page.reload();
  await expect(waiting).toHaveText('2 questions');
  await closeChat();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await teach.evaluate(button => {
        const name = button.querySelector('.wi-teach')!;
        const badge = button.querySelector('.wi-waiting')!.getBoundingClientRect();
        return (
          name.scrollWidth <= name.clientWidth &&
          badge.width > 0 &&
          badge.right <= button.getBoundingClientRect().right
        );
      }),
      `Teach shows its name and what is waiting at ${width}`
    ).toBe(true);
  }
  await shots('waiting', teach.locator('..'));
  await teach.click();
  await expect(latest).toContainText('You’ve taught me three things about Documents.');

  // The same names in other words: only the question nobody reached.
  await chat('Look for new questions').click();
  await askThem.click();
  await expect(drawer).toContainText('I have one question.');
  expect(turns).toBe(2);
  await expect(heading).toHaveText('Where do unread papers go?');
  const skipped = page.waitForResponse(
    r => r.url().endsWith('/base-guide') && r.request().method() === 'POST'
  );
  await chat('Skip').click();
  expect((await skipped).status()).toBe(200);
  await expect(drawer).toContainText('There’s nothing to keep this time.');
  expect(await guide()).toBe(first);

  // An older tab can neither replace nor dismiss what was saved since.
  const replaceElsewhere = async (overview: string) => {
    const url = `/api/workspaces/${row.workspace_id}/base-guide`;
    const state = await (await request.get(url, { headers })).json();
    const other = await request.post(url, {
      headers,
      data: {
        action: 'replace_documents_guide',
        revision: state.revision,
        write_base_md: true,
        project_guide: { ...state.project_guide, overview }
      }
    });
    expect(other.status(), await other.text()).toBe(200);
  };
  await closeChat();
  await teach.click();
  await chat('Tell you something new').click();
  await type('Never open anything in Archive.');
  await expect(keep('Archive')).toBeChecked();
  await replaceElsewhere('Saved in another tab.');
  await chat('Save 1 to my guide').click();
  await expect(latest).toContainText('Your guide changed, so nothing was saved.');
  await expect(latest).toContainText('Never open anything in Archive.');
  await shots('conflict');
  await chat('Save 1 to my guide').click();
  await expect(latest).toContainText('I’ll use it in every chat here');
  expect(await guide()).toContain('Saved in another tab.');
  expect(await guide()).toContain('Never open anything in Archive.');

  // The guide window shows it all, and gives the chat its place back.
  await chat('See my guide').click();
  await expect(card.getByRole('heading', { name: 'What Arthur knows' })).toBeFocused();
  await expect(card.getByText('Questions still open · 2')).toBeVisible();
  await inCard('Edit Archive').click();
  await card.getByLabel('Guidance for Archive').fill('My unsaved edit.');
  await replaceElsewhere('Saved behind the window.');
  await shots('guide', card);
  await inCard('Save BASE.md').click();
  await expect(card.getByText('nothing was saved')).toBeInViewport();
  await expect(inCard('Review the latest version')).toBeFocused();
  await inCard('Review the latest version').click();
  await expect(card).toContainText('My unsaved edit.');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(composer).toBeFocused();
  expect(await guide()).not.toContain('My unsaved edit.');

  // Outside the drawer the guide is followed, and no change is suggested.
  suggesting = true;
  const created = await request.post('/api/sessions', {
    headers,
    data: { title: 'Which mix', agent_name: 'Arthur', folder_id: row.workspace_id }
  });
  const { session } = await created.json();
  const outside = await request.post('/api/chat', {
    headers: { ...headers, 'X-Session-ID': session.id },
    data: {
      agent_name: 'Arthur',
      question: 'Which mix should I send to the client?',
      route_context: {
        surface: 'workspace_detail',
        workspace_id: row.workspace_id,
        page_path: '/workspaces/documents'
      }
    }
  });
  expect(outside.ok(), await outside.text()).toBeTruthy();
  expect((await outside.json()).guide_update).toBeUndefined();
  expect(suggestions).toHaveLength(2);

  // Correct Arthur in ordinary chat. Nothing changes until the owner saves.
  const update = drawer.getByRole('region', { name: 'Update your guide?' });
  const say = async (text: string) => {
    await type(text);
    // The owner's own words are still checked for private records.
    await chat('Send as ordinary chat').click();
  };
  const approved = await guide();
  await say('No, the finished mixes are in Exports.');
  await expect(update).toContainText('Use Prints for client-ready mixes.');
  await expect(update.getByRole('textbox')).toHaveValue('Use Exports for client-ready mixes.');
  await expect(update.getByRole('button', { name: 'Save to BASE.md' })).toBeEnabled();
  await shots('chat');
  await update.getByRole('button', { name: 'Not now' }).click();
  await expect(update).toHaveCount(0);
  await expect(composer).toBeFocused();
  expect(await guide()).toBe(approved);
  await say('Keep Prints, but tell me when Exports is newer.');
  await expect(update.getByRole('textbox')).toHaveValue(/Tell me if Exports is newer/);
  expect(systems[0]).not.toContain('dismissed your last suggestion');
  expect(systems[1]).toContain('dismissed your last suggestion for "Client mixes"');
  // It waits in the open drawer through a reload, and a save elsewhere comes first.
  await page.reload();
  await expect(update.getByRole('button', { name: 'Save to BASE.md' })).toBeEnabled();
  await update
    .getByRole('textbox')
    .fill('Use Prints for client-ready mixes. Say so if Exports is newer.');
  await replaceElsewhere('Saved while the card was open.');
  await update.getByRole('button', { name: 'Save to BASE.md' }).click();
  await expect(update).toContainText('nothing was saved');
  expect(await guide()).not.toContain('Say so if');
  await update.getByRole('button', { name: 'Save to BASE.md' }).click();
  await expect(drawer).toContainText('Saved in BASE.md. Arthur can use it');
  const final = await guide();
  expect(final).toContain('Saved while the card was open.');
  expect(final).toContain('Use Prints for client-ready mixes. Say so if Exports is newer.');
  expect(await originals()).toEqual(before);
  expect(errors).toEqual([]);
});

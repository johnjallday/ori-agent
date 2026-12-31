import { expect, test } from '@playwright/test';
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
  Archive: 'Essay.pdf'
};
let stop: Awaited<ReturnType<typeof startWorkspaceBuildModel>> | undefined;
test.afterEach(async () => {
  await stop?.();
});
test.skip(!sandbox || !phase?.startsWith('teach'), 'requires the isolated teach demo');

const choice = (name: string, use: string, clue = files[name]) => ({
  name,
  clue,
  guidance: `Use ${name} for ${use}.`
});
const section = (title: string, names: string[]) => ({
  title,
  names,
  observation: `${names.join(' and ')} hold files with the same name.`,
  guidance: `Use ${names[0]}.`
});
// A repeated request comes back with other titles, another order of names and
// choices, and other questions. The matters stay the same.
const retitled: Record<string, string> = {
  'Client mixes': 'Audio work',
  Records: 'Paperwork',
  'Reading room': 'Papers'
};
const draft = (turn: number) => {
  const { overview, sections, questions } = wording(turn);
  if (turn === 1) return { overview, sections, questions };
  return {
    overview,
    sections: sections.map(s => ({
      ...s,
      title: retitled[s.title],
      names: [...s.names].reverse()
    })),
    questions: questions.map(q => ({
      ...q,
      section: retitled[q.section],
      choices: [...q.choices].reverse()
    }))
  };
};
const wording = (turn: number) => ({
  overview: 'These names suggest mixes, records and reading.',
  sections: [
    section('Client mixes', ['Prints', 'Exports']),
    section('Records', ['Receipts', 'Statements']),
    section('Reading room', ['Reading', 'Archive'])
  ],
  questions: [
    {
      section: 'Client mixes',
      question:
        turn > 1 ? 'Where are the finished mixes?' : 'Which folder holds client-ready mixes?',
      context: 'Exports has a newer file, but the names don’t say which one a client gets.',
      choices: [
        {
          ...choice('Prints', 'client-ready mixes'),
          follow_up: {
            question: 'What if Exports has a newer mix?',
            choices: [
              {
                name: 'Prints',
                label: 'Still send Prints',
                guidance: 'Prints wins over a newer mix.'
              },
              { name: 'Exports', label: 'Check with me', guidance: 'Ask me when Exports is newer.' }
            ]
          }
        },
        choice('Exports', 'client-ready mixes')
      ]
    },
    {
      section: 'Records',
      question: turn > 1 ? 'Which record counts?' : 'Which should I use for taxes?',
      choices: [choice('Receipts', 'taxes'), choice('Statements', 'taxes')]
    },
    {
      section: 'Reading room',
      question: turn > 1 ? 'Where do unread papers go?' : 'Which holds papers to read next?',
      choices: [choice('Reading', 'papers to read'), choice('Archive', 'papers to read')]
    }
  ]
});

test('Arthur learns, stays quiet about it and waits when a question was skipped', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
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
  const suggestions = [
    { section: 'client mixes', guidance: 'Use Exports for client-ready mixes.' },
    {
      section: 'Client mixes',
      guidance: 'Use Prints for client-ready mixes. Tell me if Exports is newer.'
    }
  ];
  stop = await startWorkspaceBuildModel({
    guideMarker: 'Use Prints for client-ready mixes.',
    documentsReply: (_folders, _inside, guide) => {
      expect(guide).toBe(true);
      return draft(++turns + (phase === 'teach' ? 0 : 5));
    },
    chatReply: ({ tools, system, last }) => {
      if (!tools.includes('propose_guide_update')) return { text: 'Send Harbor v6 from Prints.' };
      expect(system).toContain('never gives permission to open, send, share, move or change');
      if (last.role === 'tool') return { text: 'Understood. You can keep that for next time.' };
      systems.push(system);
      return { call: { name: 'propose_guide_update', arguments: suggestions.shift() } };
    }
  });
  const card = page.locator('#workspaceDocumentsLook');
  const button = (name: string | RegExp) =>
    card.getByRole('button', { name, exact: typeof name === 'string' });
  const radio = (name: string | RegExp) => card.getByRole('radio', { name });
  const check = (name: string | RegExp) => card.getByRole('checkbox', { name });
  const teach = page.locator('[data-documents-guide]');
  const firstLook = page.locator('[data-documents-first-look]');
  const shots = async (scene: string, target = card) => {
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
      expect(
        await target.evaluate(
          el =>
            el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth
        ),
        `${scene} fits ${width}`
      ).toBeTruthy();
      await target.screenshot({
        path: `${evidence}/${scene}-${width}-${theme}.png`,
        animations: 'disabled'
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
  const look = async () => {
    await firstLook.click();
    await button('Choose files and folders').click();
    await expect(button('Ask Arthur')).toBeEnabled();
    await button('Ask Arthur').click();
    await expect(card.locator('[data-screen=guide]')).toBeVisible();
  };

  if (phase === 'teach-restart') {
    await page.goto('/workspaces/documents?mode=details');
    const before = await originals();
    await look();
    await expect(card.locator('.doc-guide summary')).toHaveCount(3);
    await expect(card.getByRole('radio')).toHaveCount(0);
    await button('Review BASE.md').click();
    // The skipped question left nothing behind, and it says so.
    await expect(check('Papers')).not.toBeChecked();
    // What was settled keeps its section. The new titles add nothing to it.
    await expect(card.locator('.doc-guide input[type=checkbox]')).toHaveCount(3);
    await expect(check('Client mixes')).toBeChecked();
    await expect(check('Records')).toBeChecked();
    await expect(card).toContainText('You skipped this before');
    await page.keyboard.press('Escape');
    await teach.click();
    await expect(card.getByRole('heading', { name: 'Teach Arthur' })).toBeVisible();
    await expect(card.getByText('Questions you skipped · 2')).toBeVisible();
    await shots('revisit');
    // It was skipped last in these words.
    await button('Answer: Where do unread papers go?').click();
    await radio('Reading').check();
    await button('Use this answer').click();
    await expect(check(/Papers/)).toBeChecked();
    await expect(card.locator('.doc-guide-changes')).toContainText('Added');
    await button('Save BASE.md').click();
    await expect(card).toBeHidden();
    await expect(teach).toBeFocused();
    expect(await readFile(saved, 'utf8')).toContain('Use Reading for papers to read.');
    await teach.click();
    await expect(card.getByText('Questions you skipped · 1')).toBeVisible();
    await expect(card.getByText('Questions you answered · 3')).toBeVisible();
    // Correct an earlier answer. The follow-up only made sense with the old one.
    await card.getByText('Questions you answered · 3').click();
    await button('Answer again: Which folder holds client-ready mixes?').click();
    await expect(card).toContainText('Your guide says now');
    await radio(/Exports/).check();
    await button('Use this answer').click();
    await expect(card.locator('.doc-guide-changes del')).toContainText('Use Prints');
    await expect(card.locator('.doc-guide-changes ins')).toContainText('Use Exports');
    await shots('correction');
    await button('Save BASE.md').click();
    await expect(card).toBeHidden();
    const guide = await readFile(saved, 'utf8');
    expect(guide).toContain('Use Exports for client-ready mixes.');
    expect(guide).not.toContain('Use Prints');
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
  await expect(card.getByRole('heading', { name: 'Teach Arthur' })).toBeFocused();
  await expect(card).toContainText('Add guidance in your own words');
  await expect(button('Save BASE.md')).toBeDisabled();
  await button('Add guidance').click();
  await card.getByLabel('What is it about?').fill('Deadlines');
  await card.getByLabel('Your guidance').fill('Tell me two days before.');
  await button('Add to draft').click();
  await expect(check('Deadlines')).toBeChecked();
  await expect(check('Deadlines')).toBeFocused();
  await shots('teach-first');
  await page.keyboard.press('Escape');
  await expect(teach).toBeFocused();
  await expect(stat(saved)).rejects.toMatchObject({ code: 'ENOENT' });
  await firstLook.click();
  await expect(button('Start first look')).toBeVisible();
  await expect(card.locator('[data-documents-report]')).toBeHidden();
  await page.keyboard.press('Escape');

  // The first look runs in another tab while guidance is being written here.
  await teach.click();
  await button('Add guidance').click();
  await card.getByLabel('What is it about?').fill('Deadlines');
  await card.getByLabel('Your guidance').fill('Still being written.');
  const tab = await page.context().newPage();
  await installLocalCdn(tab);
  await tab.goto('/workspaces/documents?mode=details');
  await tab.locator('[data-documents-first-look]').click();
  await Promise.all([
    tab.waitForEvent('load'),
    tab.getByRole('button', { name: 'Start first look' }).click()
  ]);
  await tab.locator('[data-documents-first-look]').click();
  await expect(tab.getByRole('button', { name: 'Choose files and folders' })).toBeVisible();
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
  await expect(card.getByLabel('Your guidance')).toBeVisible();
  await expect(card.getByLabel('Your guidance')).toHaveValue('Still being written.');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  await look();
  expect(turns).toBe(1);
  const place = card.locator('.doc-question-bar small');
  await expect(place).toHaveText('Question 1 of 3');
  await expect(card.getByRole('radiogroup')).toHaveAccessibleName(
    'Which folder holds client-ready mixes?'
  );
  await expect(card.getByRole('radiogroup')).toHaveAccessibleDescription(/newer file/);
  await expect(card).toContainText('Harbor v7.wav');
  await expect(card.locator('.doc-guidance')).toContainText(
    'Ask me before choosing between Prints and Exports.'
  );
  await expect(button('Next question')).toBeDisabled();
  await shots('question');
  // The keyboard reaches every choice, and Escape in a field keeps the draft.
  await radio(/Prints/).focus();
  await page.keyboard.press('Space');
  await expect(card.locator('.doc-guidance')).toContainText('Use Prints for client-ready mixes.');
  for (const name of ['Exports', 'Ask me each time', 'Let me explain']) {
    await page.keyboard.press('ArrowDown');
    await expect(radio(new RegExp(name))).toBeChecked();
    if (name === 'Let me explain') break;
  }
  const words = card.getByLabel('Your guidance');
  await expect(words).toBeFocused();
  await expect(button('Next question')).toBeDisabled();
  await words.fill('x'.repeat(241));
  await expect(card).toContainText('Shorten by 1');
  await expect(button('Next question')).toBeDisabled();
  await words.fill('Only names ending in “approved”.');
  await shots('explain');
  await words.press('Escape');
  await expect(card).toBeVisible();
  await radio(/Prints/).check();
  await card.getByText('Preview BASE.md').click();
  await expect(card.locator('.doc-guide-preview pre')).toContainText('Use Prints for client-ready');
  await expect(card.locator('.doc-guide-preview pre')).not.toContainText('approved');
  await shots('answered');
  await button('Edit guidance').click();
  await words.fill('Use Prints for client-ready mixes. Never send stems.');
  await words.press('Escape');
  await expect(button('Edit guidance')).toBeFocused();

  // The follow-up takes the last question's place. It is still three.
  await button('Next question').click();
  await expect(place).toHaveText('Question 2 of 3');
  await expect(card).toContainText('What if Exports has a newer mix?');
  await button('Back').click();
  await expect(card.locator('.doc-guidance')).toContainText('Never send stems.');
  await button('Next question').click();
  await shots('follow-up');
  await button('Skip this question').click();
  await expect(place).toHaveText('Question 3 of 3');
  await expect(card).toContainText('Which should I use for taxes?');
  await radio('Ask me each time').check();
  await button('Review BASE.md').click();

  await expect(card.getByRole('heading', { name: 'What should I remember?' })).toBeVisible();
  await expect(check(/Client mixes/)).toBeChecked();
  await expect(card).toContainText('You skipped: What if Exports has a newer mix?');
  await check(/Reading room/).uncheck();
  await button('Edit Records').click();
  await card.getByLabel('Guidance for Records').fill('Ask me which year, then use Receipts.');
  await card.getByLabel('Guidance for Records').press('Escape');
  await button('Back').click();
  await expect(place).toHaveText('Question 3 of 3');
  await button('Review BASE.md').click();
  await expect(check(/Reading room/)).not.toBeChecked();
  await expect(card).toContainText('Ask me which year, then use Receipts.');
  await shots('review');
  await card.getByText('View BASE.md').click();
  const preview = await card.locator('.doc-guide-preview pre').textContent();
  await button('Save BASE.md').click();
  await expect(card).toBeHidden();
  const first = await readFile(saved, 'utf8');
  expect(first).toBe(preview);
  expect(first).toContain('Never send stems.');
  expect(first).not.toContain('Reading room');

  // The same evidence in other words: only the question nobody reached.
  await look();
  expect(turns).toBe(2);
  await expect(place).toHaveText('Question 1 of 1');
  await expect(card).toContainText('Where do unread papers go?');
  const skipped = page.waitForResponse(
    r => r.url().endsWith('/base-guide') && r.request().method() === 'POST'
  );
  await button('Skip this question').click();
  expect((await skipped).status()).toBe(200);
  await expect(check(/Papers/)).not.toBeChecked();
  await expect(card).toContainText('Nothing is assumed until you answer.');
  await expect(check(/Client mixes/)).toBeChecked();
  await expect(button('Replace BASE.md')).toBeVisible();
  await expect(card.locator('.doc-guide-changes')).toBeHidden();
  await expect(card).not.toContainText('From these names');
  await shots('skipped');
  await page.keyboard.press('Escape');
  expect(await readFile(saved, 'utf8')).toBe(first);

  // An older tab can neither replace nor dismiss what was saved since.
  await teach.click();
  await expect(button('Save BASE.md')).toBeEnabled();
  await button('Edit Client mixes').click();
  await card.getByLabel('Guidance for Client mixes').fill('My unsaved edit.');
  const replaceElsewhere = async (overview: string) => {
    const guide = `/api/workspaces/${row.workspace_id}/base-guide`;
    const state = await (await request.get(guide, { headers })).json();
    const other = await request.post(guide, {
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
  await replaceElsewhere('Saved in another tab.');
  await button('Save BASE.md').click();
  await expect(card).toContainText('nothing was saved');
  // The reason stays in view beside Save, however long the guide is.
  await expect(card.getByText('nothing was saved')).toBeInViewport();
  await expect(button('Review the latest version')).toBeFocused();
  await shots('conflict');
  await button('Review the latest version').click();
  await expect(card).toContainText('My unsaved edit.');
  expect(await readFile(saved, 'utf8')).toContain('Saved in another tab.');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  // A fresh chat with the current manager follows the saved guide.
  const created = await request.post('/api/sessions', {
    headers,
    data: { title: 'Which mix', agent_name: 'Arthur', folder_id: row.workspace_id }
  });
  const { session } = await created.json();
  const chat = await request.post('/api/chat', {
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
  expect(chat.ok(), await chat.text()).toBeTruthy();
  expect(stop.guideTurns()).toBe(1);
  // Only the drawer can show a suggestion, so only the drawer gets one.
  expect((await chat.json()).guide_update).toBeUndefined();
  expect(suggestions).toHaveLength(2);

  // Correct Arthur in the drawer. Nothing changes until the owner saves.
  const drawer = page.locator('#personalAssistantPanel');
  const update = drawer.getByRole('region', { name: 'Update your guide?' });
  const say = async (text: string) => {
    await page.locator('#personalAssistantInput').fill(text);
    await page.locator('#personalAssistantSend').click();
    // A workspace without records set up asks where every message may go.
    await drawer.getByRole('button', { name: 'Send as ordinary chat' }).click();
  };
  const approved = await readFile(saved, 'utf8');
  await page.locator('[data-interior-action="chat"]').click();
  await expect(page.locator('#personalAssistantInput')).toBeEnabled();
  await say('No, the finished mixes are in Exports.');
  await expect(update).toContainText('Never send stems.');
  await expect(update.getByRole('textbox')).toHaveValue('Use Exports for client-ready mixes.');
  await expect(update.getByRole('button', { name: 'Save to BASE.md' })).toBeEnabled();
  await shots('chat', drawer);
  await update.getByRole('button', { name: 'Not now' }).click();
  await expect(update).toHaveCount(0);
  await expect(page.locator('#personalAssistantInput')).toBeFocused();
  expect(await readFile(saved, 'utf8')).toBe(approved);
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
  expect(await readFile(saved, 'utf8')).not.toContain('Say so if');
  await update.getByRole('button', { name: 'Save to BASE.md' }).click();
  await expect(drawer).toContainText('Saved in BASE.md. Arthur can use it');
  const final = await readFile(saved, 'utf8');
  expect(final).toContain('Saved while the card was open.');
  expect(final).toContain('Use Prints for client-ready mixes. Say so if Exports is newer.');
  expect(await originals()).toEqual(before);
  expect(errors).toEqual([]);
});

import { test, expect, type Locator, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  demoHome,
  json,
  localModel,
  requireMailroomDemo,
  textPDF
} from './helpers/downloads-mailroom';
import { gmailStandIn } from './helpers/gmail-standin';
import { installLocalCdn } from './helpers/offline-cdn';

// Remembering a sent email's step for similar downloads, on a fresh isolated
// demo per test, with a model and a Gmail stand-in this test answers for:
//   export LM_STUDIO_BASE_URL=http://127.0.0.1:19871/v1 ORI_GMAIL_ENDPOINT=http://127.0.0.1:19872/
//   ./scripts/e2e-fresh.sh --port 8963 --sandbox-env ORI_MAILROOM_SANDBOX \
//     --env ORI_SUGGESTIONS_MODEL_PORT=19871 --env ORI_SUGGESTIONS_GMAIL_PORT=19872 \
//     tests/downloads-action-suggestions.spec.ts -- -g '<one test>'
// The restart journey is four starts of one sandbox: the same command with
// --env ORI_SUGGESTIONS_PHASE=1, then 2, 3 and 4, each after the first with
// --sandbox <the sandbox the first printed>. Nothing reaches Google.
requireMailroomDemo();
test.describe.configure({ retries: 0, timeout: 420000 });

const modelPort = Number(process.env.ORI_SUGGESTIONS_MODEL_PORT);
const gmailPort = Number(process.env.ORI_SUGGESTIONS_GMAIL_PORT);
const phase = Number(process.env.ORI_SUGGESTIONS_PHASE || 0);
const evidence = 'tasks/evidence-downloads-action-suggestions';
const invoice = 'Northstar-Invoice-1042.pdf';
const next = 'Northstar-Invoice-1043.pdf';
const hotel = 'Hotel-Receipt-May.pdf';
const address = 'test@example.com';
const similar = 'PDF files whose names start with “northstar invoice”';
const gmail = {
  readonly: 'https://www.googleapis.com/auth/gmail.readonly',
  send: 'https://www.googleapis.com/auth/gmail.send'
};

let model: Awaited<ReturnType<typeof localModel>>;
let standIn: Awaited<ReturnType<typeof gmailStandIn>>;
test.beforeEach(async () => {
  test.skip(
    !modelPort || !gmailPort,
    'Needs a demo that uses this test’s model and Gmail stand-in'
  );
  model = await localModel(modelPort);
  model.reply = async () =>
    JSON.stringify({
      subject: 'Approval requested for a Northstar invoice',
      message: 'Hi,\n\nCould you approve this Northstar invoice?\n\nThanks,'
    });
  standIn = await gmailStandIn(gmailPort);
});
test.afterEach(async () => {
  await model?.close();
  await standIn?.close();
});

// A Personal HQ whose synthetic Gmail account may send.
async function hqWithGmail(home: string, post: (url: string, data: unknown) => Promise<any>) {
  const { folder: hq } = await post('/api/workspaces', { name: 'Home base', blank: true });
  await post('/api/personal-hq/designate', { workspace_id: hq.id });
  const { vault } = await post('/api/vault/vaults', {
    name: 'Synthetic',
    vault_password: 'synthetic vault password',
    storage: { mode: 'managed' }
  });
  const { account } = await post('/api/vault/email-accounts', {
    vault_id: vault.id,
    provider: 'gmail',
    auth_type: 'oauth2',
    email_address: 'jamie@example.com',
    display_name: 'Jamie Lee',
    label: 'jamie@example.com',
    credentials: { access_token: 'synthetic-token' }
  });
  mkdirSync(join(home, 'connections'), { recursive: true });
  writeFileSync(
    join(home, 'connections', 'google.json'),
    JSON.stringify({
      id: 'synthetic-connection',
      provider: 'google',
      subject: 'synthetic-subject',
      email: 'jamie@example.com',
      grants: {
        gmail: {
          connection_id: 'synthetic-connection',
          product: 'gmail',
          transport: 'native',
          credential_ref: account.id,
          granted_scopes: [gmail.readonly, gmail.send],
          health: 'healthy'
        }
      }
    })
  );
  await post('/api/personal-hq/email/link', { account_id: account.id });
}

type Journey = { id: string; slug: string; link: string; later?: unknown };

// Downloads linked to a workspace led by Avery, with Casey hired beside her.
// A later start of the same sandbox finds what the first one made.
async function mailroom(page: Page, fresh = phase <= 1) {
  page.setDefaultTimeout(20000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  const saved = join(home, 'suggestions-journey.json');
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  let journey: Journey;
  if (fresh) {
    mkdirSync(src, { recursive: true });
    mkdirSync(evidence, { recursive: true });
    for (const [name, text] of [
      [invoice, 'Northstar Studio\nInvoice 1042\nTotal due: $1,260'],
      [next, 'Northstar Studio\nInvoice 1043\nTotal due: $840'],
      [hotel, 'Harbor Hotel\nReceipt for May']
    ])
      writeFileSync(join(src, name), textPDF([text]), { flag: 'wx' });
    const face = { mode: 'character', character: { catalog_id: 'operations-keeper' } };
    for (const name of ['Avery', 'Casey'])
      await post('/api/agents', {
        name,
        role: 'orchestrator',
        llm_provider: 'lmstudio',
        model: 'fixture-small',
        appearance: face
      });
    const { folder } = await post('/api/workspaces', {
      name: 'Post office',
      entry_agent_name: 'Avery'
    });
    const link = (
      await post(`/api/workspaces/${folder.id}/directories`, { path: src, name: 'Downloads' })
    ).directory.id;
    await hqWithGmail(home, post);
    journey = { id: folder.id, slug: folder.folder_slug, link };
    writeFileSync(saved, JSON.stringify(journey));
  } else journey = JSON.parse(readFileSync(saved, 'utf8'));
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string | RegExp) => room.getByRole('button', { name, exact: true });
  const heading = (name: string) => room.getByRole('heading', { name, exact: true });
  const rows = room.locator('.dm-saved-step');
  const base = `/api/workspaces/${journey.id}/directories/${journey.link}`;
  const visit = async () => {
    await page.goto(`/workspaces/${journey.slug}?mode=map`);
    await page
      .locator(`[data-cmd-hq-station="folder:${journey.link}"]:visible`)
      .first()
      .press('Enter');
    await expect(room).toBeVisible();
  };
  // One file's card, from the Inbox of a freshly opened Mailroom.
  const card = async (name: string) => {
    await visit();
    await room.locator('.dm-item', { hasText: name }).first().click();
    await expect(heading(name)).toBeVisible();
    await expect(button('Draft an email')).toBeVisible();
    // Ori has said which saved steps fit, so no row means none.
    await expect(room.locator('.dm-saved-steps[data-matched]')).toHaveCount(1);
  };
  // Draft an email about one file without reading it, to one address, and
  // send it. The Sent answer is returned as the page received it.
  const send = async (name: string, to: string) => {
    await card(name);
    await button('Draft an email').click();
    await button('Draft without reading').click();
    await expect(heading('Draft email')).toBeVisible();
    await room.getByLabel('To', { exact: true }).fill(to);
    await button('Review email').click();
    await expect(button('Send')).toBeVisible();
    const answer = page.waitForResponse(r => r.url().endsWith('/download-email/send'));
    await button('Send').click();
    await expect(heading('Email receipt')).toBeVisible();
    return (await answer).json();
  };
  // When to help, from the Mailroom's footer.
  const whenToHelp = async () => {
    await visit();
    await room.getByRole('button', { name: 'When to help' }).first().click();
    const kept = room.getByRole('region', { name: 'Suggestions' });
    await expect(kept.getByText('Suggest actions from previous choices')).toBeVisible();
    return kept;
  };
  // Workspace agents change as the Team page changes them.
  const assign = async (to: string, from: string) => {
    await post(`/api/workspaces/${journey.id}/agents`, { agent_name: to });
    const gone = await page.request.delete(`/api/workspaces/${journey.id}/agents/${from}`);
    expect(gone.ok(), await gone.text()).toBe(true);
  };
  // A request as this page's own script makes it: the request guard wants
  // the page's origin, which Playwright's own requests do not carry.
  const fromPage = (from: Page, body: unknown) =>
    from.evaluate(
      async ([url, data]) => {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        return { status: r.status, body: await r.json() };
      },
      [`${base}/download-suggestions`, body] as const
    );
  // `show` is scrolled to the middle first: the room scrolls, and its footer
  // stays over the bottom.
  const shot = async (name: string, show?: Locator) => {
    await show?.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
  };
  return {
    home,
    src,
    journey,
    saved,
    post,
    room,
    button,
    heading,
    rows,
    visit,
    card,
    send,
    whenToHelp,
    assign,
    fromPage,
    shot
  };
}

// Nothing runs outside its screen, in any size or theme.
async function everyScreen(page: Page, name: string, show?: Locator) {
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  for (const [size, width, height] of [
    ['narrow', 390, 844],
    ['wide', 1280, 860]
  ] as const)
    for (const theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await show?.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({
        path: join(evidence, `${name}-${size}-${theme}.png`),
        animations: 'disabled'
      });
    }
  await page.setViewportSize({ width: 1280, height: 860 });
}

test('a sent email offers its step once chosen, and a similar invoice offers it back', async ({
  page
}) => {
  test.skip(phase > 0, 'the restart journey runs alone');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { src, journey, room, button, heading, rows, card, send, shot } = await mailroom(page);
  const offer = room.getByRole('region', { name: 'Suggestion' });
  const later = 'Northstar-Invoice-1044.pdf';

  await test.step('the receipt names the agent, the address and the files', async () => {
    const answer = await send(invoice, address);
    expect(answer.suggestion.offer.to).toBe(address);
    await expect(offer).toContainText('Offer this again?');
    await expect(offer).toContainText(
      `Avery will suggest drafting an email to ${address} for ${similar}.`
    );
    await expect(offer).toContainText('the address, the file type and those words');
    await expect(offer).toContainText('You still decide whether to read, attach and send.');
    await expect(button('Organize file')).toBeVisible();
    await everyScreen(page, '1-offer', offer);
  });

  await test.step('Just this once keeps nothing', async () => {
    await offer.getByRole('button', { name: 'Just this once' }).click();
    await expect(offer).toContainText('Nothing was saved.');
    await card(next);
    await expect(rows).toHaveCount(0);
    await shot('1-once-no-row');
  });

  await test.step('Remember suggestion says it is saved, with Forget beside it', async () => {
    await send(invoice, address);
    // By keyboard alone.
    await offer.getByRole('button', { name: 'Remember suggestion' }).focus();
    await page.keyboard.press('Enter');
    await expect(offer).toContainText('Suggestion saved');
    await expect(offer.getByRole('button', { name: 'Forget suggestion' })).toBeVisible();
    await everyScreen(page, '1-saved', offer);
  });

  await test.step('a similar invoice offers it, an unrelated file does not', async () => {
    await card(next);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Draft an email to ${address}`);
    await expect(rows.first()).toContainText(`Saved for ${similar}`);
    await expect(room).not.toContainText('Sarah');
    await everyScreen(page, '2-row', rows.first());
    await card(hotel);
    await expect(rows).toHaveCount(0);
    await shot('2-unrelated');
  });

  await test.step('from the notice too, for an invoice that arrives now', async () => {
    await page.goto(`/workspaces/${journey.slug}?mode=map`);
    const notice = page.getByRole('complementary', { name: 'New downloads' });
    writeFileSync(join(src, later), textPDF(['Northstar Studio\nInvoice 1044']), { flag: 'wx' });
    await expect(notice).toContainText(later, { timeout: 60000 });
    await notice.getByRole('button', { name: /Help with this file/ }).click();
    await expect(heading(later)).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Draft an email to ${address}`);
    await shot('2-row-from-notice');
  });

  await test.step('using it asks before reading, fills only To, and sends nothing by itself', async () => {
    await card(next);
    const sentBefore = standIn.messages.length;
    const turnsBefore = model.turns.length;
    await rows.first().focus();
    await page.keyboard.press('Enter');
    await expect(heading('Draft an email')).toBeVisible();
    await expect(room).toContainText('Let Avery read this file?');
    expect(model.turns.length).toBe(turnsBefore);
    await shot('2-asks-again');
    await button('Allow once').click();
    await expect(heading('Draft email')).toBeVisible();
    await expect(room.getByLabel('To', { exact: true })).toHaveValue(address);
    await expect(room.getByRole('checkbox', { name: /Attach original/ })).not.toBeChecked();
    await expect(room).toContainText('To comes from your saved suggestion.');
    expect(model.turns.length).toBe(turnsBefore + 1);
    expect(model.turns.at(-1)!.raw).not.toContain(address);
    expect(standIn.messages.length).toBe(sentBefore);
    await everyScreen(page, '2-draft');
    await button('Review email').click();
    await expect(button('Send')).toBeVisible();
    expect(standIn.messages.length).toBe(sentBefore);
    await button('Send').click();
    await expect(heading('Email receipt')).toBeVisible();
    expect(standIn.messages.length).toBe(sentBefore + 1);
    expect(standIn.messages.at(-1)!.to).toBe(address);
    expect(standIn.messages.at(-1)!.attachments).toHaveLength(0);
    await expect(offer).toContainText('Already a saved suggestion');
    await expect(offer.getByRole('button')).toHaveCount(0);
    await shot('2-already-saved');
    await button('Done').click();
    await expect(heading(next)).toBeVisible();
  });
});

test('suggestions stay with their agent, switch off and are forgotten', async ({ page }) => {
  test.skip(phase > 0, 'the restart journey runs alone');
  const { src, room, heading, rows, visit, card, send, whenToHelp, assign, fromPage, shot } =
    await mailroom(page);
  const offer = room.getByRole('region', { name: 'Suggestion' });
  await send(invoice, address);
  await offer.getByRole('button', { name: 'Remember suggestion' }).click();
  await expect(offer).toContainText('Suggestion saved');

  await test.step('another agent sees none of them', async () => {
    await assign('Casey', 'Avery');
    await card(next);
    await expect(rows).toHaveCount(0);
    const kept = await whenToHelp();
    await expect(kept).toContainText('Nothing saved for Casey.');
    // Avery's is counted, never shown.
    await expect(kept).toContainText('1 more suggestion is kept for another agent');
    await expect(kept).not.toContainText(address);
    await shot('3-casey', kept.getByText(/1 more suggestion is kept/));
  });

  await test.step('the first agent again: they are back', async () => {
    await assign('Avery', 'Casey');
    await card(next);
    await expect(rows).toHaveCount(1);
    const kept = await whenToHelp();
    await expect(kept).toContainText(`Draft an email to ${address}`);
    await expect(kept).toContainText(
      'This switch is for this workspace’s Downloads, whichever agent helps here.'
    );
    await everyScreen(page, '3-when-to-help', kept);
  });

  await test.step('off: no row and no offer, and what was saved stays listed', async () => {
    let kept = await whenToHelp();
    await kept.getByRole('checkbox', { name: 'Suggest actions from previous choices' }).uncheck();
    await expect(kept).toContainText(
      'Suggestions are off. Saved ones stay here until you forget them.'
    );
    await expect(kept).toContainText(`Draft an email to ${address}`);
    await everyScreen(page, '3-off', kept);
    await card(next);
    await expect(rows).toHaveCount(0);
    const answer = await send(next, 'ap@example.com');
    expect(answer.suggestion).toBeUndefined();
    await expect(offer).toHaveCount(0);
    kept = await whenToHelp();
    await kept.getByRole('checkbox', { name: 'Suggest actions from previous choices' }).check();
    await expect(kept).toContainText('Suggestions are on.');
    await card(next);
    await expect(rows).toHaveCount(1);
  });

  await test.step('Forget removes it, and changes no file', async () => {
    const kept = await whenToHelp();
    await kept
      .getByRole('button', { name: `Forget suggestion: draft an email to ${address}` })
      .click();
    await expect(kept).toContainText('Forgotten. No file, ticket, draft or sent email changed.');
    await expect(kept).toContainText('Nothing saved for Avery.');
    await shot('3-forgotten');
    for (const name of [invoice, next, hotel]) expect(existsSync(join(src, name))).toBe(true);
    await card(next);
    await expect(rows).toHaveCount(0);
  });

  await test.step('Learned in Downloads stays Suggest folders’ own', async () => {
    await visit();
    await room.getByRole('button', { name: 'Learned in Downloads' }).first().click();
    await expect(heading('Learned in Downloads')).toBeVisible();
    await expect(
      room.getByRole('checkbox', { name: 'Learn from my moves in this folder' })
    ).toBeChecked();
    await expect(room).not.toContainText(address);
    await expect(room).not.toContainText('Suggest actions from previous choices');
    await shot('3-learned-unchanged');
  });

  await test.step('a suggestion forgotten in another tab while its card is open', async () => {
    await send(invoice, address);
    await offer.getByRole('button', { name: 'Remember suggestion' }).click();
    await expect(offer).toContainText('Suggestion saved');
    await card(next);
    await expect(rows).toHaveCount(1);
    const tab = await page.context().newPage();
    await tab.goto(page.url());
    const [kept] = (await fromPage(tab, { action: 'list' })).body.saved;
    expect((await fromPage(tab, { action: 'forget', id: kept.id })).status).toBe(200);
    await tab.close();
    const turns = model.turns.length;
    await rows.first().click();
    await expect(room.getByRole('status').first()).toContainText(
      'This suggestion was forgotten. Nothing was drafted.'
    );
    await expect(rows).toHaveCount(0);
    await expect(heading(next)).toBeVisible();
    expect(model.turns.length).toBe(turns);
    await shot('3-forgotten-elsewhere');
  });
});

test('Remember keeps only what was offered, for whom it was offered', async ({ page }) => {
  test.skip(phase > 0, 'the restart journey runs alone');
  const { home, room, rows, card, send, assign, fromPage } = await mailroom(page);
  const offer = room.getByRole('region', { name: 'Suggestion' });

  await test.step('the page cannot change the address or the words', async () => {
    const { suggestion } = await send(invoice, address);
    for (const changed of [
      { ...suggestion.offer, to: 'everyone@example.com' },
      { ...suggestion.offer, words: ['northstar'] },
      { ...suggestion.offer, type: '.txt' }
    ]) {
      const { status, body } = await fromPage(page, { action: 'remember', offer: changed });
      expect(status).toBe(409);
      expect(body.code).toBe('suggestion_refused');
    }
    expect((await fromPage(page, { action: 'list' })).body.saved).toHaveLength(0);

    // Pressed in two tabs at once: one suggestion.
    const tab = await page.context().newPage();
    await tab.goto(page.url());
    const both = await Promise.all([
      fromPage(page, { action: 'remember', offer: suggestion.offer }),
      fromPage(tab, { action: 'remember', offer: suggestion.offer })
    ]);
    await tab.close();
    expect(both.map(one => one.status)).toEqual([200, 200]);
    expect(both[0].body.saved.id).toBe(both[1].body.saved.id);
    expect((await fromPage(page, { action: 'list' })).body.saved).toHaveLength(1);
  });

  await test.step('the agent reassigned since the send: the receipt says why nothing was saved', async () => {
    await send(next, 'ap@example.com');
    await assign('Casey', 'Avery');
    await offer.getByRole('button', { name: 'Remember suggestion' }).click();
    await expect(offer).toContainText('Not saved');
    await expect(offer).toContainText(
      'Casey helps with Downloads now, not Avery. Nothing was saved.'
    );
    await everyScreen(page, '4-not-saved', offer);
    await assign('Avery', 'Casey');
    await card(next);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(address);
  });

  await test.step('the address is in no log, and in neither the workspace’s nor the agent’s folder', async () => {
    // Every file of this demo's home: its logs, its database, every workspace
    // folder and every agent's own folder. Playwright's log is this test's.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const info = statSync(path);
        if (info.isDirectory()) walk(path);
        else if (name !== 'playwright.log' && info.size < 64 << 20) files.push(path);
      }
    };
    walk(home);
    // The agents' folders are among them.
    expect(files.some(path => /\/Agents\/Avery\/agent_settings\.json$/.test(path))).toBe(true);
    expect(files.some(path => /\.log$/.test(path))).toBe(true);
    // Only Ori's own record, beside the help choice, keeps the address.
    const holding = files.filter(path => readFileSync(path).includes(address));
    expect(holding.map(path => path.slice(home.length + 1))).toEqual(['linked_folder_moves.json']);
  });

  await test.step('the App records reset preview names the suggestions', async () => {
    const preview = await json(
      await page.request.get('/api/reset/preview?intent=selected_data&category=app_records')
    );
    const facts = preview.categories.flatMap(
      (c: { facts: { name: string; count: number }[] }) => c.facts
    );
    expect(facts).toContainEqual(
      expect.objectContaining({ name: 'saved Downloads suggestions', count: 1 })
    );
    expect(JSON.stringify(preview)).toContain(
      'every suggestion you saved for your Downloads agents'
    );
  });
});

// A Downloads the workspace is anchored to, led by its own manager, from the
// notice alone.
test('an anchored Downloads offers a remembered step from the notice', async ({ page }) => {
  test.skip(phase > 0, 'the restart journey runs alone');
  page.setDefaultTimeout(20000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const help = async () => json(await page.request.get('/api/downloads/help'));
  await post('/api/workspaces', { name: 'Post', blank: true, anchor_path: src });
  await expect.poll(async () => (await help()).links?.[0]?.lead?.lead || '').not.toBe('');
  const lead = (await help()).links[0].lead.lead;
  await post('/api/settings/system-model', { provider: 'lmstudio', model: 'fixture-small' });
  await hqWithGmail(home, post);
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const notice = page.getByRole('complementary', { name: 'New downloads' });
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const heading = (name: string) => room.getByRole('heading', { name, exact: true });
  const offer = room.getByRole('region', { name: 'Suggestion' });
  const arrive = async (name: string, text: string) => {
    await page.goto('/agents');
    writeFileSync(join(src, name), textPDF([text]), { flag: 'wx' });
    await expect(notice).toContainText(name, { timeout: 60000 });
    await notice.getByRole('button', { name: /Help with this file/ }).click();
    await expect(heading(name)).toBeVisible();
  };

  await arrive(invoice, 'Northstar Studio\nInvoice 1042');
  await button('Draft an email').click();
  await button('Draft without reading').click();
  await room.getByLabel('To', { exact: true }).fill(address);
  await button('Review email').click();
  await button('Send').click();
  await expect(heading('Email receipt')).toBeVisible();
  await expect(offer).toContainText(`${lead} will suggest drafting an email to ${address}`);
  await offer.getByRole('button', { name: 'Remember suggestion' }).click();
  await expect(offer).toContainText('Suggestion saved');
  await page.screenshot({ path: join(evidence, '6-anchored-saved.png'), animations: 'disabled' });
  // Back on the card, the first arrival is answered, so the next has its own.
  await button('Done').click();
  await expect(heading(invoice)).toBeVisible();
  await button('Leave in Downloads').click();
  await expect(notice).toBeHidden();

  await arrive(next, 'Northstar Studio\nInvoice 1043');
  const rows = room.locator('.dm-saved-step');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`Draft an email to ${address}`);
  await page.screenshot({ path: join(evidence, '6-anchored-row.png'), animations: 'disabled' });
});

test('the restart journey', async ({ page }) => {
  test.skip(phase === 0, 'set ORI_SUGGESTIONS_PHASE to run one start of it');
  const { saved, journey, room, rows, card, send, whenToHelp, fromPage, shot } =
    await mailroom(page);
  const offer = room.getByRole('region', { name: 'Suggestion' });
  const switched = (kept: Locator) =>
    kept.getByRole('checkbox', { name: 'Suggest actions from previous choices' });

  if (phase === 1) {
    await send(invoice, address);
    await offer.getByRole('button', { name: 'Remember suggestion' }).click();
    await expect(offer).toContainText('Suggestion saved');
    // An offer left on a receipt, to press after the restart.
    const { suggestion } = await send(invoice, 'later@example.com');
    writeFileSync(saved, JSON.stringify({ ...journey, later: suggestion.offer }));
  }
  if (phase === 2) {
    await card(next);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Draft an email to ${address}`);
    await shot('5-after-restart', rows.first());
    await card(hotel);
    await expect(rows).toHaveCount(0);
    const late = await fromPage(page, { action: 'remember', offer: journey.later });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe(
      'Ori started again since this email was sent. Nothing was saved.'
    );
    const kept = await whenToHelp();
    await switched(kept).uncheck();
    await expect(kept).toContainText('Suggestions are off.');
  }
  if (phase === 3) {
    const kept = await whenToHelp();
    await expect(switched(kept)).not.toBeChecked();
    await expect(kept).toContainText(`Draft an email to ${address}`);
    await shot('5-still-off', kept.locator('li').first());
    await card(next);
    await expect(rows).toHaveCount(0);
    const again = await whenToHelp();
    await switched(again).check();
    await expect(again).toContainText('Suggestions are on.');
    await again
      .getByRole('button', { name: `Forget suggestion: draft an email to ${address}` })
      .click();
    await expect(again).toContainText('Nothing saved for Avery.');
  }
  if (phase === 4) {
    const kept = await whenToHelp();
    await expect(switched(kept)).toBeChecked();
    await expect(kept).toContainText('Nothing saved for Avery.');
    await card(next);
    await expect(rows).toHaveCount(0);
    await shot('5-stays-forgotten');
  }
});

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
  realpathSync
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { confirmCreatorFinalAction } from './helpers/confirm-reviewed-creation';
import { goToFiles } from './helpers/home-destination';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  hasSongsPage,
  showSongsPage,
  songsButton,
  songsPage,
  songsTab
} from './helpers/music-home-songs';

// Reviewed Home package upgrade (docs/architecture/independent-program-homes.md
// §6.1) between two exact Music candidates. Run only through
//   scripts/music-home-demo.sh test --suite package-upgrade --source OLD --upgrade-source NEW
// so HOME, ORI_DATA_DIR, both package exports and screenshots stay in its sandbox.
const ENABLED =
  process.env.ORI_MUSIC_HOME_ACCEPTANCE === '1' && Boolean(process.env.ORI_MUSIC_UPGRADE_PATH);
const SHOTS = process.env.ORI_MUSIC_HOME_EVIDENCE_DIR || 'test-results/music-home-package-upgrade';
const PLUGIN_PATH = process.env.ORI_MUSIC_PLUGIN_PATH || '';
const VERSION = process.env.ORI_MUSIC_PLUGIN_VERSION || '';
const UPGRADE_PATH = process.env.ORI_MUSIC_UPGRADE_PATH || '';
const UPGRADE_VERSION = process.env.ORI_MUSIC_UPGRADE_VERSION || '';
const PLUGIN = 'music-project-management';
const RUN = Date.now().toString(36);
const HOME_NAME = `Upgrade Studio ${RUN}`;
const MANAGER_NAME = 'Portfolio Manager';

test.describe.configure({ mode: 'serial' });
test.skip(!ENABLED, 'requires scripts/music-home-demo.sh --suite package-upgrade');

async function json(response: Awaited<ReturnType<APIRequestContext['get']>>) {
  const text = await response.text();
  expect(response.ok(), text).toBeTruthy();
  return JSON.parse(text);
}

async function evidence(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

function packageManifest(root: string) {
  return JSON.parse(readFileSync(join(root, '.ori-plugin', 'plugin.json'), 'utf8'));
}

function homeDeclaration(root: string) {
  return packageManifest(root).assistant_program_homes[0];
}

function managerPrompt(root: string): string {
  return homeDeclaration(root).roles[0].system_prompt;
}

function checkedSandbox() {
  const root = realpathSync(process.env.ORI_MUSIC_HOME_SANDBOX!);
  expect(dirname(root)).toBe(realpathSync(tmpdir()));
  expect(realpathSync(PLUGIN_PATH)).toBe(join(root, 'plugin-source', PLUGIN));
  expect(realpathSync(UPGRADE_PATH)).toBe(join(root, 'evidence', 'upgrade-candidate'));
  expect(existsSync(join(PLUGIN_PATH, '.git'))).toBe(false);
  return root;
}

// Replace only the disposable export, retaining its original contents for inspection.
function swapInstalledExport() {
  const root = checkedSandbox();
  const installed = join(root, 'plugin-source', PLUGIN);
  const backup = mkdtempSync(join(root, 'before-upgrade-'));
  renameSync(installed, join(backup, PLUGIN));
  cpSync(UPGRADE_PATH, installed, { recursive: true, force: false, errorOnExist: true });
}

async function installedVersion(request: APIRequestContext): Promise<string> {
  const body = await json(await request.get('/api/plugins'));
  const plugins = Array.isArray(body) ? body : body.plugins || [];
  return plugins.find((plugin: { name: string }) => plugin.name === PLUGIN)?.version || '';
}

test('a Home-pinned package is reviewed in place on Plugins and upgraded from its Home link', async ({
  page,
  request
}) => {
  checkedSandbox();
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(UPGRADE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(UPGRADE_VERSION).not.toBe(VERSION);
  const oldPrompt = managerPrompt(PLUGIN_PATH);
  const newPrompt = managerPrompt(UPGRADE_PATH);
  // The two accepted kinds of change: new guidance, and a release that adds
  // the Home's profile card. A pair of candidates may carry either or both.
  const promptChanged = newPrompt !== oldPrompt;
  const profileTitle: string = homeDeclaration(PLUGIN_PATH).home_profile
    ? ''
    : homeDeclaration(UPGRADE_PATH).home_profile?.title || '';
  const addsProfile = profileTitle !== '';
  // A release may also add the package's words for the project card and
  // roster (PRD #792 FR10).
  const projectCard = homeDeclaration(PLUGIN_PATH).project_card
    ? null
    : homeDeclaration(UPGRADE_PATH).project_card || null;
  const addsWords = projectCard !== null;
  const newHomeName = homeDeclaration(PLUGIN_PATH).default_home_name
    ? ''
    : homeDeclaration(UPGRADE_PATH).default_home_name || '';
  // A release may also add the Home's sheet (home-sheet R9): the columns its
  // manager can ask an app's plugin to fill.
  const sheetNoun = homeDeclaration(PLUGIN_PATH).project_sheet
    ? ''
    : homeDeclaration(UPGRADE_PATH).project_sheet
      ? String(homeDeclaration(UPGRADE_PATH).project_card?.noun_plural || 'projects').toLowerCase()
      : '';
  // A release may also declare its dashboard as a file tree (home-song-tree
  // R6, R7): columns on the Home's Files tab, which the Home opens on.
  const treeColumns: string[] = packageManifest(PLUGIN_PATH).dashboard?.file_tree
    ? []
    : (packageManifest(UPGRADE_PATH).dashboard?.file_tree?.columns || []).map(
        (column: { label: string }) => column.label
      );
  const addsTree = treeColumns.length > 0;
  // A release may also append fields to a card the installed release already
  // has (home-songs-style): the review names each one in the package's words.
  const installedCard = homeDeclaration(PLUGIN_PATH).project_card;
  const upgradeCard = homeDeclaration(UPGRADE_PATH).project_card;
  const addedFields: { label: string; kind: string }[] =
    installedCard && upgradeCard
      ? (upgradeCard.fields || []).slice((installedCard.fields || []).length)
      : [];
  const fieldNoun = String(upgradeCard?.noun || 'project').toLowerCase();
  // A release may also add a page of its own (plugin dashboards): a tab on the
  // Home, drawn by the package in Ori's frame. A page that may ask for Ori's
  // project list takes the place of Ori's own button for that list.
  const upgradeDashboard = packageManifest(UPGRADE_PATH).dashboard || {};
  const pageLabel: string =
    !packageManifest(PLUGIN_PATH).dashboard?.entry_asset && upgradeDashboard.entry_asset
      ? String(upgradeDashboard.label || '')
      : '';
  const addsPage = pageLabel !== '';
  const pageOffersList = addsPage && (upgradeDashboard.screens || []).includes('home.project_list');
  // A release may also change the page it already had (page-asks-to-learn: it
  // starts reading how the filling stands and may ask for Ori's question). The
  // review then names the changed tab and lists everything it reads and asks
  // for, the new ones in their own words.
  const installedDashboard = packageManifest(PLUGIN_PATH).dashboard || {};
  const pageOf = (dashboard: Record<string, unknown>) =>
    JSON.stringify({ ...dashboard, file_tree: undefined });
  const changedPageLabel: string =
    installedDashboard.entry_asset &&
    upgradeDashboard.entry_asset &&
    pageOf(installedDashboard) !== pageOf(upgradeDashboard)
      ? String(upgradeDashboard.label || '')
      : '';
  const newlyRead = (upgradeDashboard.reads || []).filter(
    (group: string) => !(installedDashboard.reads || []).includes(group)
  );
  const newlyAsked = (upgradeDashboard.screens || []).filter(
    (screen: string) => !(installedDashboard.screens || []).includes(screen)
  );
  // A release may also change the columns of a tree it already had
  // (tags-by-kind: Files keeps Last saved only).
  const installedTree = installedDashboard.file_tree;
  const upgradeTree = upgradeDashboard.file_tree;
  const changedTreeColumns: string[] =
    installedTree &&
    upgradeTree &&
    JSON.stringify(installedTree.columns) !== JSON.stringify(upgradeTree.columns)
      ? (upgradeTree.columns || []).map((column: { label: string }) => column.label)
      : [];
  // A release may also give the card's tags field kinds (tags-by-kind R31):
  // the review names the kinds and the number of starter words.
  const tagsFieldOf = (card: { fields?: { kind: string }[] } | undefined) =>
    (card?.fields || []).find(field => field.kind === 'tags') as
      | { label: string; tag_kinds?: { label: string; words: string[] }[] }
      | undefined;
  const installedTags = tagsFieldOf(installedCard);
  const upgradeTags = tagsFieldOf(upgradeCard);
  const kindsLine =
    !installedTags?.tag_kinds && upgradeTags?.tag_kinds?.length
      ? `${upgradeTags.label} get kinds: ${upgradeTags.tag_kinds
          .map(kind => kind.label)
          .join(', ')}, with ${upgradeTags.tag_kinds.reduce(
          (sum, kind) => sum + kind.words.length,
          0
        )} starter words. Every ${fieldNoun} keeps its ${upgradeTags.label.toLowerCase()}.`
      : '';
  // A release may also add the Base's own song team (plain-song-team R31,
  // R32): one appended attachment naming a team of this package. The review
  // names the team's apps and assistant; nothing is put on the map or hired.
  type Attachment = { provider_plugin_id: string; blueprint_id: string; role?: string };
  const ownTeams = (root: string): Attachment[] =>
    (homeDeclaration(root).allowed_project_attachments || []).filter(
      (attachment: Attachment) =>
        attachment.provider_plugin_id === PLUGIN && attachment.role !== 'resource'
    );
  const addedTeam: Attachment | undefined = ownTeams(UPGRADE_PATH).find(
    attachment => !ownTeams(PLUGIN_PATH).some(old => old.blueprint_id === attachment.blueprint_id)
  );
  const teamTemplate = addedTeam
    ? JSON.parse(
        readFileSync(
          join(
            UPGRADE_PATH,
            (packageManifest(UPGRADE_PATH).blueprints || []).find(
              (blueprint: { id: string }) => blueprint.id === addedTeam.blueprint_id
            ).manifest
          ),
          'utf8'
        )
      )
    : null;
  const teamRole: string = teamTemplate?.assistant_project?.roles?.[0]?.label || '';
  const teamNoun = String(upgradeCard?.noun_plural || 'projects').toLowerCase();
  const addsTeam = addedTeam !== undefined;
  const addsExperience = Boolean(
    !homeDeclaration(PLUGIN_PATH).experience && homeDeclaration(UPGRADE_PATH).experience
  );
  const studioQuestions = homeDeclaration(UPGRADE_PATH).home_profile?.studio_questions;
  const addsQuestions = Boolean(
    !homeDeclaration(PLUGIN_PATH).home_profile?.studio_questions && studioQuestions
  );
  const addsIcon =
    !existsSync(join(PLUGIN_PATH, 'icon.png')) && existsSync(join(UPGRADE_PATH, 'icon.png'));
  const adds =
    addsIcon ||
    addsQuestions ||
    addsExperience ||
    addsTeam ||
    addsProfile ||
    addsWords ||
    Boolean(newHomeName) ||
    sheetNoun !== '' ||
    addsTree ||
    addedFields.length > 0 ||
    addsPage ||
    changedPageLabel !== '' ||
    changedTreeColumns.length > 0 ||
    kindsLine !== '';
  const oldType = homeDeclaration(PLUGIN_PATH).station_name;
  const newType = homeDeclaration(UPGRADE_PATH).station_name;
  const typeChanged = oldType !== newType;
  expect(promptChanged || adds || typeChanged).toBeTruthy();
  await json(await request.post('/api/onboarding/skip'));

  // An ordinary staffed Music Home on the installed release.
  await installLocalCdn(page);
  await page.goto('/');
  await goToFiles(page);
  await page.locator('[data-tree-new-group]').click();
  const creator = page.locator('#addFolderModal');
  const catalog = await json(await request.get('/api/workspaces/group-templates'));
  const templates = catalog.group_templates.filter(
    (row: { provider?: { plugin_id: string } }) => row.provider?.plugin_id === PLUGIN
  );
  expect(templates).toHaveLength(1);
  const music = creator.locator(`[data-group-template-id="${templates[0].id}"]`);
  await expect(music).toContainText(`Plugin: ${PLUGIN} ${VERSION}`);
  await music.locator('input').check();
  await creator.getByRole('button', { name: 'Continue →' }).click();
  await creator.locator('#folderNameInput').fill(HOME_NAME);
  await creator.getByRole('button', { name: 'Continue →' }).click();
  // Roles start undecided, so the manager is created by an explicit choice,
  // with the harness's scripted model: the upgrade then has a staffed agent
  // whose guidance it carries.
  const manager = creator.locator('.ws-role-row[data-role-id="portfolio_manager"]');
  await expect(manager).toHaveAttribute('data-state', 'empty');
  await manager
    .getByRole('button', { name: 'Create an agent for Music Portfolio Manager', exact: true })
    .click();
  await expect(page.locator('[data-agent-create-field="name"]')).toHaveValue(MANAGER_NAME);
  await page.locator('[data-agent-create-field="model"]').selectOption('ori-synthetic-model');
  await page.locator('#createAgentBtn').click();
  await expect(manager).toHaveAttribute('data-state', 'filled');
  await expect(manager).toContainText(MANAGER_NAME);
  await creator.getByRole('button', { name: 'Review →' }).click();
  await confirmCreatorFinalAction(page, { open: true });
  await page.waitForURL(url => /^\/workspaces\/[^/]+$/.test(url.pathname));
  await expect(creator).toBeHidden();
  const homes = (await json(await request.get('/api/workspaces'))).folders.filter(
    (row: { kind: string }) => row.kind === 'group'
  );
  expect(homes).toHaveLength(1);
  const home = homes[0];
  // Creation copies the type description into the Base's own description.
  const oldTypeDescription = homeDeclaration(PLUGIN_PATH).station_description;
  const newTypeDescription = homeDeclaration(UPGRADE_PATH).station_description;
  expect(home.description).toBe(oldTypeDescription);
  const programURL = `/api/workspaces/${home.id}/assistant-program`;
  expect((await json(await request.get(programURL))).provider_upgrade).toMatchObject({
    plugin_id: PLUGIN,
    installed_version: VERSION,
    available: false
  });
  const summaryURL = `${programURL}/library/summary`;
  if (addsWords) {
    // The installed release declares no words: the Home reads the neutral ones.
    expect((await json(await request.get(summaryURL))).words).toMatchObject({
      source: 'neutral',
      noun: 'Project',
      roster_title: 'Projects and assistants'
    });
  }
  const profileURL = `${programURL}/profile`;
  if (addsProfile) {
    // The installed release declares no card, so this Home has none.
    expect(await json(await request.get(profileURL))).toMatchObject({ available: false });
    // The page asks for the card and, told there is none, leaves it hidden.
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === profileURL),
      page.goto(`/workspaces/${home.folder_slug}/assistant`)
    ]);
    await expect(page.locator('#assistantProgramSuggestionsPanel')).toBeVisible();
    await expect(page.locator('#homeProfilePanel')).toBeHidden();
  }

  const verifyOriginal =
    addsExperience && VERSION === '0.14.0' ? await populateForExperience(request, home.id) : null;
  if (verifyOriginal) await verifyOriginal(false);
  const verifyStudio =
    addsQuestions && !addsProfile ? await populateStudio(request, profileURL) : null;
  swapInstalledExport();

  // On the Plugins page, Update reviews the Home upgrade in place: no
  // ordinary trust modal, no hand-off toast, no navigation.
  await page.goto('/plugins');
  const update = page.locator(`[data-plugin-action="update"][data-plugin-name="${PLUGIN}"]`);
  await expect(update).toBeVisible({ timeout: 30_000 });
  await update.click();
  const dialog = page.locator('dialog.home-package-upgrade');
  const heading = dialog.getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(`Update ${PLUGIN} to ${UPGRADE_VERSION}?`, {
    timeout: 30_000
  });
  const installedIcon = page.locator('#pluginList .plugin-identity-icon');
  const candidateIcon = heading.locator('.plugin-identity-icon img');
  if (addsIcon) {
    await expect(installedIcon.locator('svg')).toBeVisible();
    await expect(candidateIcon).toHaveJSProperty('naturalWidth', 64);
  }
  await expect(page.locator('#pluginUpdateModal')).toBeHidden();
  await expect(page.locator('.toast', { hasText: 'Open Home' })).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/plugins');
  if (typeChanged) {
    await expect(dialog).toContainText(`Workspace type: ${oldType} → ${newType}`);
    await expect(dialog).toContainText('Workspace names and folders stay the same.');
  }
  await evidence(page, '01-plugins-page-review');
  if (oldTypeDescription !== newTypeDescription) {
    // The Base's description is still the copy, so it changes with the type.
    const descriptionLine = dialog.getByText(
      `${HOME_NAME}: its description still matches the old type description, so it changes to the new one.`
    );
    await expect(descriptionLine).toBeVisible();
    await descriptionLine.scrollIntoViewIfNeeded();
    await evidence(page, '01b-review-base-description');
  }
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  if (addsIcon) await expect(installedIcon.locator('svg')).toBeVisible();
  expect(await installedVersion(request)).toBe(VERSION);
  expect((await json(await request.get(programURL))).declaration.station_name).toBe(oldType);
  if (verifyOriginal) await verifyOriginal(false);
  if (verifyStudio) await verifyStudio(undefined);

  // The Home's own link (older refusals and other surfaces still use it)
  // opens the same review of exactly the new release, and commits nothing.
  await page.goto(`/workspaces/${home.folder_slug}/assistant?upgrade=review`);
  await expect(heading).toHaveText(`Update ${PLUGIN} to ${UPGRADE_VERSION}?`, {
    timeout: 30_000
  });
  await expect(dialog).toContainText(`move from ${VERSION} to ${UPGRADE_VERSION}`);
  if (promptChanged) {
    await expect(dialog).toContainText('Music Portfolio Manager');
    await expect(dialog.locator('pre').first()).toHaveText(oldPrompt);
    await expect(dialog.locator('pre').nth(1)).toHaveText(newPrompt);
    await expect(dialog).toContainText(
      `${MANAGER_NAME} (Music Portfolio Manager): gets the new guidance`
    );
  } else {
    await expect(dialog).toContainText('Role prompts are unchanged.');
    await expect(dialog.locator('pre')).toHaveCount(0);
    await expect(dialog).not.toContainText('gets the new guidance');
  }
  if (adds) {
    // The review names what the release adds, and does not call the upgrade
    // guidance-only.
    await expect(dialog).toContainText('What this release adds');
    if (addsIcon) {
      await expect(candidateIcon).toHaveJSProperty('naturalWidth', 64);
      await expect(dialog).toContainText('Updates the plugin icon.');
    }
    if (addsQuestions) {
      await expect(dialog).toContainText(
        'Adds Music Manager’s studio setup questions. Saved answers and permissions stay the same.'
      );
    }
    if (addsExperience) {
      await expect(dialog).toContainText('Adds guided setup and a new Overview');
      await expect(dialog).toContainText('saved priorities and session notes');
    }
    if (newHomeName) {
      await expect(dialog).toContainText(
        `Suggests “${newHomeName}” for new Bases. Existing names stay the same.`
      );
    }
    if (addsProfile) {
      await expect(dialog).toContainText(
        `Adds a ${profileTitle} card to this Base. Nothing is detected or read until you open it.`
      );
    }
    if (addsWords) {
      await expect(dialog).toContainText(
        `Adds the package's words for the ${String(projectCard.noun_plural).toLowerCase()} card and roster. Nothing else changes.`
      );
    }
    if (sheetNoun) {
      await expect(dialog).toContainText(
        `Adds the details of your ${sheetNoun} that this Base's manager can ask an app's plugin to fill in. This update reads nothing.`
      );
    }
    if (addsTree) {
      await expect(dialog).toContainText(
        `Adds columns to the Files tab on this Base: ${treeColumns.join(', ')}. The Base opens on that tab. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin.`
      );
      if (!addsPage) await expect(dialog).not.toContainText('full-page tab');
    }
    if (addsPage) {
      await expect(dialog).toContainText(
        `Adds a full-page tab, “${pageLabel}”, to this Base. Everything it reads and every screen of Ori's it may ask for is listed below.`
      );
      await expect(dialog).toContainText(
        'Ori draws that screen. The page changes nothing through it.'
      );
      if (pageOffersList) {
        await expect(dialog).toContainText(
          "On this plugin's own Base, the page's tab takes the place of Ori's own button for that list"
        );
      }
    }
    if (changedPageLabel) {
      await expect(dialog).toContainText(`Changes its full-page tab, “${changedPageLabel}”.`);
      if (newlyRead.includes('home.fill')) {
        await expect(dialog).toContainText(
          'Filling in — on a Base: how many projects are not filled in yet, whether they are being filled in now, and whether filling them in needs you first'
        );
      }
      if (newlyAsked.includes('home.fill')) {
        await expect(dialog).toContainText(
          "Filling in — on a Base: Ori's own question about filling in its projects, or what filling them in needs, when you ask for it on the page"
        );
        await expect(dialog).toContainText(
          'Ori draws that screen. The page changes nothing through it.'
        );
      }
    }
    for (const field of addedFields) {
      await expect(dialog).toContainText(
        `Adds the field “${field.label}” to each ${fieldNoun}. ${
          field.kind === 'tags'
            ? 'Nothing is set until you add some.'
            : 'It stays empty until you fill it in.'
        }`
      );
    }
    if (changedTreeColumns.length) {
      await expect(dialog).toContainText(
        `Changes the columns it adds to the Files tab on this Base: ${changedTreeColumns.join(', ')}.`
      );
    }
    if (kindsLine) await expect(dialog).toContainText(kindsLine);
    if (addsTeam) {
      const noun = teamNoun.charAt(0).toUpperCase() + teamNoun.slice(1);
      await expect(dialog).toContainText(
        new RegExp(
          `Adds a team for ${teamNoun} made in [^.]+, with a ${teamRole} you can add later\\. ${noun} keep the team they have, and nothing is put on the map until you press it\\.`
        )
      );
    }
    if (!typeChanged) await expect(dialog).toContainText('adds what is listed below');
    await expect(dialog).not.toContainText('Only Base guidance changes');
  } else if (typeChanged) {
    await expect(dialog).toContainText(`Workspace type: ${oldType} → ${newType}`);
    await expect(dialog).not.toContainText('Only Base guidance changes');
  } else {
    await expect(dialog).toContainText('Only Base guidance changes');
    await expect(dialog).not.toContainText('What this release adds');
  }
  await expect(dialog).toContainText(`${HOME_NAME}: no linked projects`);
  await expect(dialog).toContainText('Approved project library folders stay approved.');
  await evidence(page, '02-home-upgrade-review');
  expect(new URL(page.url()).search).toBe('');
  expect(await installedVersion(request)).toBe(VERSION);

  const reviewedIcon = addsIcon ? await candidateIcon.getAttribute('src') : null;
  await dialog.getByRole('button', { name: 'Confirm update' }).click();
  await expect(heading).toHaveText(`${PLUGIN} is updated to ${UPGRADE_VERSION}`, {
    timeout: 60_000
  });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  const card = page.locator('#assistantProgramUpgrade');
  await expect(card).toHaveAttribute('data-state', 'succeeded');
  await expect(card).toContainText(`Upgraded to ${UPGRADE_VERSION}`);
  if (promptChanged) await expect(card).toContainText('1 staffed agent got the new guidance');
  await expect(page.locator('#assistantProgramDisabled')).toBeHidden();
  await evidence(page, '03-home-upgraded');
  if (verifyStudio) await verifyStudio(studioQuestions);

  if (addsProfile) {
    // The upgraded Home has the card, empty: nothing was looked for or read,
    // and nothing is until the owner presses Detect.
    const profilePanel = page.locator('#homeProfilePanel');
    await expect(profilePanel).toBeVisible();
    await expect(page.locator('#homeProfileTitle')).toHaveText(profileTitle);
    await expect(page.locator('#homeProfileDetect')).toHaveText('Detect');
    await expect(profilePanel.locator('li[data-app-id]')).toHaveCount(0);
    const profile = await json(await request.get(profileURL));
    expect(profile).toMatchObject({
      available: true,
      read_only: false,
      title: profileTitle,
      revision: 0
    });
    expect(profile.profile ?? null).toBeNull();
    expect(profile.templates.consented ?? false).toBe(false);
    await profilePanel.scrollIntoViewIfNeeded();
    await evidence(page, '04-profile-card-after-upgrade');
  }

  if (addsWords) {
    // After the commit the Home reads the package's words on its next load.
    expect((await json(await request.get(summaryURL))).words).toMatchObject({
      source: 'package',
      noun: projectCard.noun,
      noun_plural: projectCard.noun_plural,
      roster_title: projectCard.roster_title
    });
  }

  if (addedFields.length) {
    // The Home reads the newer card, with its appended fields, on its next load.
    const fields = (await json(await request.get(summaryURL))).words.fields;
    for (const field of addedFields) {
      expect(fields).toContainEqual(
        expect.objectContaining({ label: field.label, kind: field.kind })
      );
    }
  }

  if (sheetNoun) {
    // The update starts no fill: nothing was asked for, so nothing is recorded.
    expect((await json(await request.get(summaryURL))).fill?.request ?? null).toBeNull();
  }

  if (addsTree) {
    // The upgraded Home opens on its Files tab, with Ori's own tab names and
    // its page of sections behind "Team and settings" (home-song-tree R32–R36).
    await page.goto(`/workspaces/${home.folder_slug}`);
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('button', { name: 'Overview', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /team and settings$/ })).toHaveText(
      'Team and settings'
    );
    await evidence(page, '05-home-opens-on-files');
  }

  if (addsPage) {
    // The upgraded Home has the package's tab on its bar. Where the page may
    // ask for the project list, Ori marks the Home and draws no button of its
    // own for that list: the tab is the Home's one entry.
    await page.goto(`/workspaces/${home.folder_slug}`);
    await expect(songsTab(page)).toHaveText(pageLabel);
    expect(await hasSongsPage(page)).toBe(pageOffersList);
    if (pageOffersList) await expect(songsButton(page)).toHaveCount(0);
    await evidence(page, '06-home-has-the-page-tab');
  }

  expect(await installedVersion(request)).toBe(UPGRADE_VERSION);
  if (addsIcon) {
    const { plugins } = await json(await request.get('/api/plugins'));
    const installed = plugins.find((p: { name: string }) => p.name === PLUGIN);
    expect(`data:image/png;base64,${installed.icon_png}`).toBe(reviewedIcon);
  }
  const foldersAfter = (await json(await request.get('/api/workspaces'))).folders;
  expect(foldersAfter.find((row: { id: string }) => row.id === home.id)).toMatchObject({
    name: HOME_NAME,
    folder_slug: home.folder_slug,
    description: newTypeDescription
  });
  if (oldTypeDescription !== newTypeDescription) {
    // The Base's page shows the new description under its unchanged name.
    await page.goto(`/workspaces/${home.folder_slug}`);
    const description = page.locator('.ws-cmd-description').first();
    await expect(description).toHaveText(newTypeDescription);
    await expect(description).toBeVisible();
    // Let the page's opening fade finish before the picture.
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
          .map(animation => animation.finished.catch(() => undefined))
      )
    );
    await evidence(page, '08-base-description-after-upgrade');
  }
  const program = await json(await request.get(programURL));
  expect(program).toMatchObject({
    home_provider_available: true,
    plugin_available: true,
    provider_upgrade: { installed_version: UPGRADE_VERSION, available: false }
  });
  expect(program.declaration.station_name).toBe(newType);
  expect(program.declaration.roles[0].system_prompt).toBe(newPrompt);
  if (typeChanged) {
    // Every reviewed wording reached the Base; its own name did not move.
    const next = homeDeclaration(UPGRADE_PATH);
    expect(program.declaration).toMatchObject({
      station_description: next.station_description,
      hire_title: next.hire_title,
      hire_description: next.hire_description,
      disabled_message: next.disabled_message
    });
    const describe = (roles: { id: string; label: string; description: string }[]) =>
      roles.map(role => [role.id, role.label, role.description]);
    expect(describe(program.declaration.roles)).toEqual(describe(next.roles));
    // The page Ori serves is the new release's, in its words.
    if (packageManifest(UPGRADE_PATH).dashboard?.entry_asset) {
      await page.goto(`/workspaces/${home.folder_slug}`);
      await showSongsPage(page);
      await expect(songsPage(page).locator('[data-status]')).toHaveText(
        'This Base has no song list yet.'
      );
      await evidence(page, '07-songs-page-after-upgrade');
    }
  }
  if (verifyOriginal) {
    await verifyOriginal(true);
    await page.goto('/workspaces/' + home.folder_slug + '?mode=details');
    await expect(page.locator('.home-experience')).toContainText('Keep the rough mix');
    await expect(songsTab(page)).toHaveCount(1);
    await evidence(page, '09-reviewed-overview');
    await page.setViewportSize({ width: 390, height: 844 });
    const launcher = page.locator('#personalAssistantLauncher:visible');
    const hero = page.locator('.home-experience-hero');
    await hero.scrollIntoViewIfNeeded();
    await expect.poll(() => hero.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (await launcher.count()) expect((await launcher.boundingBox())!.width).toBeLessThan(100);
    await evidence(page, '10-phone-overview');
    await page.setViewportSize({ width: 1440, height: 950 });
    // Cover interrupted recovery without stopping a live server mid-write.
    // The Go stage tests separately exercise restart, timeouts and partial scans.
    const route = programURL + '/experience';
    await page.route(route, async intercepted => {
      const server = await intercepted.fetch();
      const body = await server.json();
      body.experience.setup = 'interrupted';
      await intercepted.fulfill({ response: server, json: body });
    });
    await page.reload();
    const resume = hero.getByRole('button', { name: 'Continue setup on the Map' });
    await expect(resume).toBeVisible();
    await expect(hero.getByRole('button')).toHaveCount(1);
    await resume.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.home-experience')).toHaveCount(0);
    await page.unroute(route);
    await page.goto('/workspaces/' + home.folder_slug + '?mode=map');
    await expect(page.locator('[data-cmd-view-mode="map"]').first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await showSongsPage(page);
    await expect(songsPage(page).getByRole('button', { name: 'Manage songs' })).toBeVisible();
  }
  const again = await request.post(`${programURL}/provider-upgrade/review`, { data: {} });
  expect(again.status()).toBe(409);
  expect((await again.json()).code).toBe('home_upgrade_current');
  if (verifyOriginal) {
    await json(await request.post('/api/plugins/' + PLUGIN + '/disable', { data: {} }));
    await page.goto('/workspaces/' + home.folder_slug + '?mode=details');
    await expect(page.locator('.ws-cmd-overview')).toBeVisible();
    await expect(page.locator('.home-experience')).toHaveCount(0);
    const fallback = await json(await request.get(programURL + '/library/projects?page_size=5'));
    expect(fallback).toMatchObject({ provider_read_only: true, total: 5 });
    expect((await json(await request.get(programURL + '/experience'))).experience).toBeNull();
    await evidence(page, '11-disabled-music');
  }
});

// Keep a confirmed setup and a different, unfinished edit behind the old pin.
// Only the question text may change when the owner accepts the update.
async function populateStudio(request: APIRequestContext, url: string) {
  let view = await json(await request.get(url));
  expect(view.studio_questions).toBeUndefined();
  for (const answer of [
    { daws: { primary: 'reaper', apps: ['reaper'] } },
    { templates: { mode: 'wants_to_try_templates' } },
    { resources: { items: ['loops'] } },
    { workflow: { tempo_bpm: 92 } },
    { goal: { text: 'Finish the chorus' } },
    { confirm: true },
    { daws: { primary: 'logic-pro', apps: ['logic-pro'], pending_others: true } }
  ]) {
    view = await json(
      await request.post(`${url}/studio`, {
        data: { request_id: crypto.randomUUID(), if_revision: view.revision, ...answer }
      })
    );
  }
  expect(view.studio_answers.daws.primary).toBe('reaper');
  expect(view.profile.studio_draft.daws.primary).toBe('logic-pro');
  expect(view.profile.templates).toBeUndefined();
  return async (questions: unknown) => {
    const current = await json(await request.get(url));
    expect(current.studio_questions).toEqual(questions);
    expect(current.revision).toBe(view.revision);
    expect(current.profile).toEqual(view.profile);
    expect(current.studio_answers).toEqual(view.studio_answers);
    expect(current.templates.consented ?? false).toBe(false);
  };
}

// Put real saved records behind the old pin through the same owner, folder,
// library and field reviews as a person adding a folder to an existing Base.
async function populateForExperience(request: APIRequestContext, id: string) {
  const root = checkedSandbox();
  for (let i = 1; i <= 5; i++) {
    const dir = join(root, 'Documents', 'Mix-' + i);
    mkdirSync(dir, { recursive: true, mode: 0o750 });
    writeFileSync(join(dir, 'Song.rpp'), '<REAPER_PROJECT\n>\n', { mode: 0o600, flag: 'wx' });
  }
  const pa = '/api/personal-assistant';
  const get = async (url: string) => json(await request.get(url));
  const post = async (url: string, data: object = {}) => json(await request.post(url, { data }));
  const rel = (await get(pa)).personal_assistant;
  await post(pa + '/hire', {
    request_id: 'upgrade-hire',
    if_version: rel.state_version ?? 0,
    display_name: 'Atlas',
    mandate: 'Keep my projects moving.',
    focus_areas: ['plan_my_day']
  });
  await post(pa + '/hq', {
    request_id: 'upgrade-hq',
    if_version: (await get(pa)).personal_assistant.state_version,
    name: 'My HQ'
  });
  const digest = pa + '/folder-digest';
  const { offer } = await post(digest + '/scan', { chip: 'documents' });
  expect(offer.portfolio).toMatchObject({ projects: 5, existing_home: true });
  const url = digest + '/offers/' + offer.id;
  await post(url + '/decide', { request_id: 'upgrade-decide', decision: 'yes', choice: 'project' });
  await post(url + '/existing-home', { request_id: 'upgrade-existing' });
  const ws = '/api/workspaces/' + id;
  const library = ws + '/assistant-program/library';
  const apply = async (path: string, body: object = {}, repeat = false) => {
    const { token } = await post(library + path + '/review', body);
    expect(token).toBeTruthy();
    return post(library + path + '/commit', {
      ...(repeat ? body : {}),
      confirm: true,
      review_token: token,
      idempotency_key: crypto.randomUUID()
    });
  };
  const init = await apply('/initialize');
  const picked = await post(library + '/roots/pick-offer', { offer_id: offer.id });
  const grant = await apply('/roots', {
    if_revision: init.revision,
    selection_token: picked.selection_token
  });
  const roots = async () => get(library + '/roots');
  await apply('/roots/' + grant.root_id + '/scans', { if_revision: (await roots()).revision });
  const list = async () => (await get(library + '/projects?page_size=25')).rows;
  const songs = await list();
  expect(songs).toHaveLength(5);
  const entry = songs[0];
  const track = '/projects/' + entry.id;
  await apply(
    track + '/fields',
    {
      if_fields_revision: entry.fields_revision,
      patch: {
        status: 'active',
        next_action: 'Keep the rough mix',
        extra: { mix_notes: ['Leave the intro dry'] }
      }
    },
    true
  );
  const savedEntry = (await get(library + track)).row;
  const tagResult = await post(library + '/projects/fields/bulk', {
    entries: [{ entry_id: savedEntry.id, if_fields_revision: savedEntry.fields_revision }],
    patch: { tags: { id: 'tags', add: ['Acoustic'] } },
    idempotency_key: crypto.randomUUID()
  });
  expect(tagResult.updated).toHaveLength(1);
  const { note } = await post(ws + '/notes', {
    name: 'Studio note',
    content: 'Save the guide vocal.'
  });
  const snapshot = async () => {
    const roles = (await get(ws + '/roles')).roles.roles;
    const detail = await get(library + track);
    const saved = await get(ws + '/notes/' + note.id);
    return {
      songs: (await list()).map((r: any) => [r.id, r.name, r.status, r.next_action]),
      tags: detail.fields.extra.tags,
      mix: detail.fields.extra.mix_notes,
      notes: saved.content ?? saved.note?.content,
      team: roles.map((r: any) => [r.role_id, r.agent?.name, r.state]),
      roots: (await roots()).roots.map((r: any) => [r.id, r.path]),
      slug: (await get(ws)).folder_slug
    };
  };
  const before = await snapshot();
  expect(before.tags).toEqual(['Acoustic']);
  expect(before.mix).toEqual(['Leave the intro dry']);
  expect(before.notes).toContain('guide vocal');
  expect(before.team.some((r: string[]) => r[1] === MANAGER_NAME)).toBe(true);
  return async (adopted: boolean) => {
    expect(await snapshot()).toEqual(before);
    const { experience } = await get(ws + '/assistant-program/experience');
    if (adopted) expect(experience?.library).toMatchObject({ total: 5, active: 1 });
    else expect(experience).toBeNull();
  };
}

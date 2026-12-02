/*
 * Screenshots a plugin dashboard tab on a running ISOLATED demo server, wide
 * and narrow, in the light and dark colour schemes, for the plugin dashboards
 * delivery check (tasks/tasks-plugin-dashboards.md, group 4).
 *
 *   node scripts/plugin-dashboard-shots.mjs <baseUrl> <outDir> <workspaceSlug> [pluginId]
 *
 * For each scheme and width it opens /workspaces/<slug>?mode=plugin:<pluginId>
 * and saves <outDir>/g4-<scheme>-<width>-tab.png. When the plugin tab has moved
 * into the "More" menu it also opens the menu and saves ...-more-open.png. It
 * prints, per shot, the view switcher's visible tabs, whether More is shown,
 * and any console errors or failed requests, so a page that renders but is
 * quietly broken does not pass.
 *
 * Seed the server first with scripts/plugin-dashboard-demo-seed.sh.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [baseUrl, outDir, slug, pluginId = 'dashboard-demo'] = process.argv.slice(2);
if (!baseUrl || !outDir || !slug) {
  console.error(
    'usage: node scripts/plugin-dashboard-shots.mjs <baseUrl> <outDir> <workspaceSlug> [pluginId]'
  );
  process.exit(1);
}
mkdirSync(resolve(outDir), { recursive: true });

const sizes = [
  { name: 'wide', width: 1440, height: 900 },
  { name: 'narrow', width: 390, height: 844 }
];
const browser = await chromium.launch();
let failures = 0;

try {
  for (const scheme of ['light', 'dark']) {
    for (const size of sizes) {
      const page = await browser.newPage({
        viewport: { width: size.width, height: size.height },
        colorScheme: scheme
      });
      const problems = [];
      page.on('console', message => {
        if (message.type() === 'error') problems.push(`console: ${message.text()}`);
      });
      page.on('requestfailed', request => problems.push(`request failed: ${request.url()}`));
      page.on('response', response => {
        if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
      });

      const mode = encodeURIComponent(`plugin:${pluginId}`);
      await page.goto(`${baseUrl}/workspaces/${slug}?mode=${mode}`, {
        waitUntil: 'domcontentloaded'
      });
      // A first-visit setup prompt can cover a fresh Home; it is not part of
      // this check.
      const later = page.getByText('Set Up Later', { exact: true });
      if (await later.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
        await later.click();
      }
      await page
        .locator('[data-cmd-plugin-dashboard-host] iframe')
        .first()
        .waitFor({ timeout: 8000 })
        .catch(() => problems.push('no plugin dashboard frame appeared'));
      await page.waitForTimeout(1500);

      const state = await page.evaluate(() => {
        const nav = document.querySelector('#workspaceCommandView .ws-cmd-view-switch');
        const visible = node => node && !node.hidden && node.offsetParent !== null;
        return {
          tabs: Array.from(nav?.querySelectorAll('[data-cmd-view-mode]') || [])
            .filter(visible)
            .map(node => node.textContent.trim().replace(/\s+/g, ' ')),
          more: visible(nav?.querySelector('[data-cmd-plugin-more-wrap]')),
          moreActive: Boolean(
            nav?.querySelector('[data-cmd-plugin-more]')?.classList.contains('is-active')
          ),
          theme: document.documentElement.getAttribute('data-bs-theme')
        };
      });
      const base = `g4-${scheme}-${size.name}`;
      // At phone width the page itself is below the switcher, so take the
      // whole page.
      await page.screenshot({
        path: join(resolve(outDir), `${base}-tab.png`),
        fullPage: size.name === 'narrow'
      });
      let menu = null;
      if (state.more) {
        await page.locator('[data-cmd-plugin-more]').click();
        await page.waitForTimeout(300);
        menu = await page
          .locator('[data-cmd-plugin-more-item]:not([hidden])')
          .allTextContents();
        await page.screenshot({ path: join(resolve(outDir), `${base}-more-open.png`) });
      }
      console.log(JSON.stringify({ shot: base, ...state, menu, problems }));

      // A crowded switcher: with one plugin tab there is usually room, so the
      // switcher is narrowed to show what happens when a tab does not fit.
      if (size.name === 'wide') {
        await page.evaluate(() => {
          const nav = document.querySelector('#workspaceCommandView .ws-cmd-view-switch');
          if (nav) nav.style.maxWidth = '470px';
          window.dispatchEvent(new Event('resize'));
        });
        await page.waitForTimeout(400);
        const crowded = await page.evaluate(() => {
          const nav = document.querySelector('#workspaceCommandView .ws-cmd-view-switch');
          const visible = node => node && !node.hidden && node.offsetParent !== null;
          return {
            tabs: Array.from(nav?.querySelectorAll('[data-cmd-view-mode]') || [])
              .filter(visible)
              .map(node => node.textContent.trim().replace(/\s+/g, ' ')),
            more: visible(nav?.querySelector('[data-cmd-plugin-more-wrap]'))
          };
        });
        await page.screenshot({ path: join(resolve(outDir), `${base}-crowded.png`) });
        let crowdedMenu = null;
        if (crowded.more) {
          await page.locator('[data-cmd-plugin-more]').click();
          await page.waitForTimeout(300);
          crowdedMenu = await page
            .locator('[data-cmd-plugin-more-item]:not([hidden])')
            .allTextContents();
          await page.screenshot({ path: join(resolve(outDir), `${base}-crowded-more-open.png`) });
        }
        console.log(JSON.stringify({ shot: `${base}-crowded`, ...crowded, menu: crowdedMenu }));
      }

      if (problems.length) failures += 1;
      await page.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(failures ? 1 : 0);

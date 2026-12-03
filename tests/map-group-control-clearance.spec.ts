import { expect, test } from '@playwright/test';

// Exercise the real renderer, styles, camera and hit testing. No live server,
// provider or user's saved layout is needed for this particular arrangement.
for (const saved of [false, true]) {
  test(`group actions and adjacent workspaces have separate hit targets (${saved ? 'saved' : 'automatic'} layout)`, async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    const positions = saved
      ? {
          docs: { x: 100, y: 100 },
          downloads: { x: 276, y: 100 },
          hq: { x: 452, y: 100 },
          a: { x: 100, y: 335 },
          b: { x: 276, y: 335 },
          c: { x: 452, y: 335 }
        }
      : {};
    await page.route('http://map.test/**', route =>
      route.request().resourceType() === 'document'
        ? route.fulfill({
            contentType: 'text/html',
            body: '<main class="home-cockpit"><div id="map" class="ws-map cockpit-map"></div></main>'
          })
        : new URL(route.request().url()).pathname === '/api/workspace-map/layout'
          ? route.fulfill({ json: { layout: { schema_version: 1, revision: 1, positions } } })
          : route.abort()
    );
    await page.goto('http://map.test/');
    for (const css of ['workspace-map', 'home-workspace-cockpit']) {
      await page.addStyleTag({ path: `internal/web/static/css/${css}.css` });
    }
    await page.addStyleTag({ content: '#map { width: 1160px; height: 800px; }' });
    for (const script of ['workspace-building-art', 'workspace-map']) {
      await page.addScriptTag({ path: `internal/web/static/js/modules/${script}.js` });
    }
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('#map')!;
      (window as any).OriWorkspaceMap.mount(host, {
        hideChrome: true,
        selectOnly: true,
        noAutoSelect: true,
        workspaces: [
          { id: 'docs', name: 'Documents' },
          { id: 'downloads', name: 'Downloads' },
          { id: 'hq', name: 'My HQ' },
          {
            id: 'music',
            kind: 'group',
            name: 'Music Production Home',
            group_template: { kind: 'managed_home', name: 'Music Production Home' }
          },
          { id: 'folder', kind: 'group', name: 'Ori Music Demo', parent_id: 'music' },
          ...['a', 'b', 'c'].map(id => ({ id, name: `Album ${id}`, parent_id: 'folder' }))
        ],
        libraryBadges: {
          music: {
            text: '5 to set up',
            label: 'Review library',
            route: '/workspaces/music/assistant#projectLibraryProposals'
          }
        },
        folderAgentWaits: {
          music: { status: 'Has a question for you', action: 'Answer', phase: 'songs' }
        },
        onOpen: (id: string) => {
          host.dataset.opened = id;
        }
      });
    });
    await page.waitForFunction(
      () => (window as any).OriWorkspaceMap.getLayoutState().status === 'ready'
    );
    const sign = page.locator('[data-group-id="music"] .ws-map-district-header');
    const tiles = page.locator('.ws-map-tile[data-ws-id]');
    const rect = (await sign.boundingBox())!;
    for (const tile of await tiles.all()) {
      const other = (await tile.boundingBox())!;
      expect(
        rect.x >= other.x + other.width ||
          rect.x + rect.width <= other.x ||
          rect.y >= other.y + other.height ||
          rect.y + rect.height <= other.y,
        `group controls clear ${await tile.getAttribute('data-ws-id')}`
      ).toBe(true);
    }
    await expect(sign.locator('[data-wait-mark]')).toBeVisible();
    for (const button of await sign.getByRole('button', { disabled: false }).all())
      await button.click({ trial: true });
    await sign.getByRole('button', { name: 'Open Music Production Home group' }).click();
    await expect(page.locator('#map')).toHaveAttribute('data-opened', 'music');
    const docs = tiles.filter({ hasText: 'Documents' });
    await docs.click();
    await expect(docs).toHaveAttribute('aria-pressed', 'true');
  });
}

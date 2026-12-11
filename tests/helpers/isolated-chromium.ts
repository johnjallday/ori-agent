import { test } from '@playwright/test';

// Some macOS automation sessions have no Mach rendezvous service. Chromium
// can run in one process there, but cannot open a second private context.
// Keep Playwright's project and context defaults and isolate every test in
// a fresh instance of the pinned browser. Ordinary runs use the stock fixture.
export function configureIsolatedChromium() {
  if (process.platform !== 'darwin' || process.env.ORI_TEST_SINGLE_PROCESS !== '1') return;
  test.use({
    context: async ({ playwright, launchOptions }, use) => {
      const browser = await playwright.chromium.launch({
        ...launchOptions,
        args: [...(launchOptions.args || []), '--single-process', '--disable-gpu']
      });
      try {
        const context = await browser.newContext();
        await use(context);
      } finally {
        await browser.close();
      }
    }
  });
}

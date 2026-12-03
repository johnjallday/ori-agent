import { type Page } from '@playwright/test';

// These feature specs exercise the specialized creator after handoff. Home no
// longer has a generic shortcut to it. Real entry points have their own tests.
export async function openWorkspaceAction(
  page: Page,
  name: 'Use a blueprint' | 'Build with assistant' | 'Create Group' = 'Use a blueprint'
) {
  await page.waitForFunction(() => Boolean((window as any).sessionManager?.showAddWorkspaceModal));
  await page.evaluate(action => {
    (window as any).sessionManager.showAddWorkspaceModal({
      entryPoint:
        action === 'Build with assistant'
          ? 'home_cockpit_create'
          : action === 'Create Group'
            ? 'home_group'
            : 'home_blueprint',
      kind: action === 'Create Group' ? 'group' : 'workspace',
      mapOrigin: document.getElementById('homeCockpit')?.dataset.view === 'map'
    });
  }, name);
}

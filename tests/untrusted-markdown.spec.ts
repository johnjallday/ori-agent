import { test, expect } from '@playwright/test';

/**
 * Issue #948: Markdown that can come from a model, a plugin or an MCP server
 * is rendered with the drawer's reply rules, not DOMPurify's default.
 *
 * A reply is model output, and a model can be steered by what it reads; a
 * README comes from whoever published the server. This renders a hostile
 * reply through the real renderers, with the page's real marked and
 * DOMPurify, and checks that nothing in it survives, fires or runs, while an
 * ordinary Markdown reply still looks like Markdown:
 *
 *  - the older chat thread (#chatArea, appendMessageToUI in app.js),
 *  - a ticket's result (WorkspaceTaskPage.renderMarkdownOrPre),
 *  - a capability's README and instructions (renderCapabilityMarkdown),
 *  - the MCP page's README and instructions (renderMcpMarkdown in mcp.js).
 *
 *   ./scripts/e2e-fresh.sh tests/untrusted-markdown.spec.ts
 */

const PROBE = '/api/legacy-thread-probe';

const HOSTILE_REPLY = [
  'Here is the summary you asked for.',
  '',
  '<style>body { display: none !important; }</style>',
  `<img src="${PROBE}/same-origin.png">`,
  '<img src="https://example.com/remote.png">',
  '<form action="/api/settings" method="post"><input name="key" value="x"><button>Save</button></form>',
  '<script>window.__legacyThreadRan = "script";</script>',
  '<img src="x" onerror="window.__legacyThreadRan = \'onerror\'">',
  '<a href="javascript:window.__legacyThreadRan = \'link\'">Open the report</a>',
  // Raw HTML lines run on as one HTML block until a blank line.
  '',
  `![chart](${PROBE}/markdown-image.png)`
].join('\n');

const ORDINARY_REPLY = [
  'The **duck** course, in order:',
  '',
  '1. Rillettes',
  '2. Breast with cherries',
  '',
  '| Course | Wine |',
  '|---|---|',
  '| Main | Pinot noir |',
  '',
  'Use `200°C` and see [the recipe](https://example.com/duck).'
].join('\n');

const MARKDOWN_IMAGE_LINK = {
  href: `${PROBE}/markdown-image.png`,
  target: '_blank',
  rel: 'noopener noreferrer',
  text: 'chart'
};

test.describe('the older chat thread', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(
      () =>
        typeof (window as any).appendMessageToUI === 'function' &&
        !!(window as any).OriReplyMarkdown &&
        !!document.getElementById('chatArea')
    );
  });

  test('a hostile reply draws with none of its elements, fires nothing and runs nothing', async ({
    page
  }) => {
    const probes: string[] = [];
    page.on('request', request => {
      if (request.url().includes(PROBE) || request.url().includes('example.com/remote')) {
        probes.push(request.url());
      }
    });

    const drawn = await page.evaluate(reply => {
      (window as any).appendMessageToUI(reply, false);
      const rows = document.querySelectorAll('#chatArea .assistant-message');
      const row = rows[rows.length - 1];
      return {
        text: row?.textContent ?? '',
        forbidden: Array.from(
          row?.querySelectorAll('style, img, form, input, button, script, iframe') ?? []
        ).map(element => element.tagName.toLowerCase()),
        handlers: row?.querySelectorAll('[onerror], [onclick], [onload]').length ?? -1,
        links: Array.from(row?.querySelectorAll('a') ?? []).map(a => ({
          href: a.getAttribute('href'),
          target: a.getAttribute('target'),
          rel: a.getAttribute('rel'),
          text: a.textContent
        }))
      };
    }, HOSTILE_REPLY);

    expect(drawn.text).toContain('Here is the summary you asked for.');
    expect(drawn.forbidden).toEqual([]);
    expect(drawn.handlers).toBe(0);
    // The javascript: link is its words; the Markdown image is a link to it.
    expect(drawn.text).toContain('Open the report');
    expect(drawn.links).toEqual([MARKDOWN_IMAGE_LINK]);

    // Give any image the browser had started a moment to send its request.
    await page.waitForTimeout(500);
    expect(probes).toEqual([]);
    expect(await page.evaluate(() => (window as any).__legacyThreadRan)).toBeUndefined();
    expect(await page.evaluate(() => getComputedStyle(document.body).display)).not.toBe('none');
    expect(await page.locator('#chatArea style').count()).toBe(0);
  });

  test('an ordinary Markdown reply still draws as Markdown', async ({ page }) => {
    const drawn = await page.evaluate(reply => {
      (window as any).appendMessageToUI(reply, false);
      const rows = document.querySelectorAll('#chatArea .assistant-message');
      const row = rows[rows.length - 1];
      const link = row?.querySelector('a');
      return {
        strong: row?.querySelector('strong')?.textContent,
        items: Array.from(row?.querySelectorAll('ol li') ?? []).map(li => li.textContent),
        cells: Array.from(row?.querySelectorAll('table th, table td') ?? []).map(
          cell => cell.textContent
        ),
        code: row?.querySelector('code')?.textContent,
        link: link && {
          href: link.getAttribute('href'),
          target: link.getAttribute('target'),
          rel: link.getAttribute('rel')
        }
      };
    }, ORDINARY_REPLY);

    expect(drawn.strong).toBe('duck');
    expect(drawn.items).toEqual(['Rillettes', 'Breast with cherries']);
    expect(drawn.cells).toEqual(['Course', 'Wine', 'Main', 'Pinot noir']);
    expect(drawn.code).toBe('200°C');
    expect(drawn.link).toEqual({
      href: 'https://example.com/duck',
      target: '_blank',
      rel: 'noopener noreferrer'
    });
  });

  test('the owner’s own message stays plain text', async ({ page }) => {
    const drawn = await page.evaluate(() => {
      (window as any).appendMessageToUI('**not bold** <b>nor this</b>', true);
      const rows = document.querySelectorAll('#chatArea .user-message');
      const row = rows[rows.length - 1];
      return { text: row?.textContent ?? '', elements: row?.querySelectorAll('strong, b').length };
    });
    expect(drawn.text).toContain('**not bold** <b>nor this</b>');
    expect(drawn.elements).toBe(0);
  });
});

test('ticket results and capability and MCP docs render with the reply rules', async ({ page }) => {
  await page.goto('/mcp');
  await page.waitForFunction(
    () =>
      typeof (window as any).renderMcpMarkdown === 'function' && !!(window as any).OriReplyMarkdown
  );

  const report = await page.evaluate(
    async ({ hostile, ordinary }) => {
      const task = await import('/js/modules/workspace-task.js');
      const command = await import('/js/modules/workspace-command.js');
      const taskPage = task.WorkspaceTaskPage.prototype;
      const renderers: Record<string, (text: string) => string> = {
        'ticket result': text => taskPage.renderMarkdownOrPre.call(taskPage, text),
        'capability docs': text => command.renderCapabilityMarkdown(text),
        'MCP docs': text => (window as any).renderMcpMarkdown(text)
      };
      // A <template> parses the markup as the callers' innerHTML does, without
      // loading or running anything, so what it holds is what they would draw.
      const parse = (html: string) => {
        const template = document.createElement('template');
        template.innerHTML = html;
        return template.content;
      };
      const out: Record<string, unknown> = {};
      for (const [name, render] of Object.entries(renderers)) {
        const bad = parse(render(hostile));
        const good = parse(render(ordinary));
        out[name] = {
          forbidden: Array.from(
            bad.querySelectorAll('style, img, form, input, button, script, iframe')
          ).map(element => element.tagName.toLowerCase()),
          handlers: bad.querySelectorAll('[onerror], [onclick], [onload]').length,
          links: Array.from(bad.querySelectorAll('a')).map(a => ({
            href: a.getAttribute('href'),
            target: a.getAttribute('target'),
            rel: a.getAttribute('rel'),
            text: a.textContent
          })),
          text: bad.textContent,
          ordinary: {
            strong: good.querySelector('strong')?.textContent,
            items: Array.from(good.querySelectorAll('ol li')).map(li => li.textContent),
            cells: Array.from(good.querySelectorAll('table th, table td')).map(
              cell => cell.textContent
            ),
            code: good.querySelector('code')?.textContent
          }
        };
      }
      return out;
    },
    { hostile: HOSTILE_REPLY, ordinary: ORDINARY_REPLY }
  );

  for (const name of ['ticket result', 'capability docs', 'MCP docs']) {
    const result = report[name] as any;
    expect(result, name).toBeTruthy();
    expect(result.text, name).toContain('Here is the summary you asked for.');
    expect(result.forbidden, name).toEqual([]);
    expect(result.handlers, name).toBe(0);
    expect(result.links, name).toEqual([MARKDOWN_IMAGE_LINK]);
    expect(result.ordinary, name).toEqual({
      strong: 'duck',
      items: ['Rillettes', 'Breast with cherries'],
      cells: ['Course', 'Wine', 'Main', 'Pinot noir'],
      code: '200°C'
    });
  }
});

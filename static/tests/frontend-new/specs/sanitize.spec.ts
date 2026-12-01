import {expect, test} from '@playwright/test';
import {goToNewPad} from 'ep_etherpad-lite/tests/frontend-new/helper/padHelper';

// Regression: the referenced pad's /export/html was inserted with .html(),
// so markup that plugins put into export HTML ran as script.
const EVIL_EXPORT = `<!DOCTYPE HTML><html><head><title>t</title>
<style>h1{font-size:2.5em;}</style>
<script>window.__refFlag = 'script';</script></head><body>
<h1 style='text-align:center'>Safe heading</h1>
<p><b>bold</b> <a href="https://example.com/">link</a></p>
<img src=x onerror="window.__refFlag = 'onerror'">
<a id="js" href="javascript:window.__refFlag='href'">js link</a>
<svg onload="window.__refFlag = 'svg'"></svg>
<iframe srcdoc="<script>parent.__refFlag='iframe'</script>"></iframe>
<p style="background:url(x)" onclick="window.__refFlag='click'">styled</p>
</body></html>`;

test.describe('ep_reference export sanitizing', () => {
  test('referenced pad HTML is rendered without running script', async ({page}) => {
    const dialogs: string[] = [];
    page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
    await goToNewPad(page);
    await page.route('**/export/html', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: EVIL_EXPORT,
    }));

    const respPromise = page.waitForResponse((r) => r.url().includes('/export/html'));
    await page.evaluate(() => {
      const $ = (window as any).$;
      $('#referenceInput').val('evil/../pad?x');
      $('#referenceForm').trigger('submit');
    });
    const resp = await respPromise;
    // The pad id is URL-encoded into a single path segment.
    expect(resp.url()).toContain('/evil%2F..%2Fpad%3Fx/export/html');

    const ref = page.locator('#reference');
    await expect(ref.locator('h1')).toHaveText('Safe heading');
    await expect(ref.locator('h1')).toHaveAttribute('style', 'text-align:center');
    await expect(ref.locator('b')).toHaveText('bold');
    await expect(ref.locator('a[href="https://example.com/"]')).toHaveText('link');
    await page.locator('#reference p', {hasText: 'styled'}).click({force: true}).catch(() => {});
    await page.waitForTimeout(500);

    expect(await page.evaluate(() => (window as any).__refFlag)).toBeUndefined();
    expect(dialogs).toEqual([]);
    expect(await ref.locator('script, iframe, svg, [onerror], [onclick], [onload]').count())
        .toBe(0);
    expect(await ref.locator('a[href^="javascript"]').count()).toBe(0);
  });
});

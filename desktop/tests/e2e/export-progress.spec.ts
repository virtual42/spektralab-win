// The export page against the in-page mock host: the host's progress events
// drive a bar, and the finished batch is announced once the page is free.

import { expect, test } from '@playwright/test';

test('export shows the host’s progress and announces the finished batch', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  await page.goto('/?open=&renderDelay=300');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await page.getByTestId('export-button').click();
  const summary = page.locator('.export-summary-dock');
  await summary.evaluate(el => {
    for (const type of ['animationiteration', 'animationend']) {
      el.addEventListener(type, e => {
        if (e.target === el) el.setAttribute(type, String(1 + Number(el.getAttribute(type))));
      });
    }
  });
  await page.getByTestId('export-run').click();
  const bar = page.getByTestId('export-progress');
  await expect(bar).toBeVisible();
  await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
  await expect(bar).toHaveCount(0, { timeout:20_000 });
  await expect(page.getByTestId('export-result')).toContainText('1 written, 0 skipped, 0 failed');
  await expect(summary).toHaveClass(/pulse/);
  const timing = await summary.evaluate(el => {
    const style = getComputedStyle(el);
    return [parseFloat(style.animationDuration), Number(style.animationIterationCount)];
  });
  expect(timing).toEqual([1.5, 3]);
  await expect(summary).toHaveAttribute('animationend', '1', { timeout: 6500 });
  await expect(summary).toHaveAttribute('animationiteration', '2');
  await expect(summary).not.toHaveClass(/pulse/);
  expect(dialogs).toEqual([]);
  // The page is usable again: the Export button is back.
  await expect(page.getByTestId('export-run')).toBeVisible();
});

test('reduced motion holds a steady summary highlight through successive exports', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await page.getByTestId('export-button').click();
  const summary = page.locator('.export-summary-dock');
  for (let i = 0; i < 2; i++) {
    await page.getByTestId('export-run').click();
    await expect(summary).toHaveClass(/pulse/);
    await expect(summary).toHaveCSS('animation-name', 'export-result-still');
    await expect(summary).not.toHaveClass(/pulse/, { timeout: 6500 });
  }
});

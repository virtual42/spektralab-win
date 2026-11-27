import { expect, test, type Page } from '@playwright/test';
const state = (page: Page, expression: string) => page.evaluate(e => {
  const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
  return new Function('s', `return ${e}`)(s);
}, expression);
async function open(page: Page) { await page.goto('/?open='); await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 }); }

test('diffusion and leak edits can undo and survive switching photos', async ({ page }) => {
  await open(page);
  const diffusion = page.locator('[data-section="diffusion"]');
  await diffusion.getByRole('switch', { name: 'Enable diffusion', exact: true }).click();
  expect(await state(page, 's.sidecar.params.diffusionFilter.active')).toBe(true);
  await diffusion.getByRole('button', { name: 'Black mist', exact: true }).click();
  await page.getByRole('menuitem', { name: 'White mist', exact: true }).click();
  await page.locator('#rail-tab-process').click();
  const leaks = page.locator('[data-section="lightLeaks"]');
  await leaks.getByRole('button', { name: 'Off', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Band', exact: true }).click();
  await leaks.getByRole('button', { name: 'New leak pattern', exact: true }).click();
  const seed = await state(page, 's.sidecar.params.leak.seed'); expect(seed).toBeGreaterThan(0);
  await page.keyboard.press('Control+z'); expect(await state(page, 's.sidecar.params.leak.seed')).toBe(0);
  await page.keyboard.press('Control+Shift+z'); expect(await state(page, 's.sidecar.params.leak.seed')).toBe(seed);
  const saved = await state(page, 's.sidecar.params');
  await page.locator('.thumb').nth(1).click(); await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').nth(0).click(); await expect.poll(() => state(page, 's.sidecar.params')).toEqual(saved);
});

test('watermark library imports PNG and keeps the photo layer after removing the library entry', async ({ page }) => {
  await open(page); await page.getByRole('tab', { name: 'Post-Dev', exact: true }).click();
  const section = page.locator('[data-section="watermarks"]');
  await section.locator('input[type="file"]').setInputFiles({ name: 'Synthetic logo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') });
  await section.getByRole('button', { name: 'Add to photo', exact: true }).click();
  expect(await state(page, 's.sidecar.adjustments.watermarks.length')).toBe(1);
  await section.getByRole('button', { name: 'After grading', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Before grading', exact: true }).click();
  expect(await state(page, 's.sidecar.adjustments.watermarks[0].stage')).toBe('base');
  await section.getByRole('button', { name: 'Remove from library', exact: true }).click();
  expect(await state(page, 's.sidecar.adjustments.watermarks.length')).toBe(1);
  await section.getByRole('button', { name: 'Remove layer', exact: true }).click();
  expect(await state(page, 's.sidecar.adjustments.watermarks')).toEqual([]);
  await page.keyboard.press('Control+z'); expect(await state(page, 's.sidecar.adjustments.watermarks.length')).toBe(1);
});

test('film browser filters new stocks and persists favourites and grid selection', async ({ page }) => {
  await open(page); const section = page.locator('[data-section="film"]');
  await section.getByRole('textbox', { name: 'Search films', exact: true }).fill('160NC');
  await section.locator('[data-stock="kodak_portra_160nc"]').click();
  await section.getByRole('button', { name: '☆ Favourite selected', exact: true }).click();
  await section.getByRole('button', { name: 'Grid', exact: true }).click();
  await expect(section.locator('.film-grid')).toBeVisible();
  const thumbnail=section.locator('[data-stock="kodak_portra_160nc"] img.film-comparison');
  await thumbnail.scrollIntoViewIfNeeded();
  await expect.poll(()=>thumbnail.evaluate(el=>Math.max((el as HTMLImageElement).naturalWidth,(el as HTMLImageElement).naturalHeight))).toBeLessThanOrEqual(192);
  await expect(thumbnail).toBeVisible();
  await page.reload(); await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await section.getByRole('button', { name: 'Favourites', exact: true }).click();
  await expect(section.locator('[data-stock="kodak_portra_160nc"]')).toBeVisible();
  await expect(section.locator('.film-grid').getByRole('option')).toHaveCount(1);
});

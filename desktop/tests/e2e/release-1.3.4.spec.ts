// 1.3.4's user-visible changes against the in-page mock host: CineStill 800T's
// Film Format rows, "Don't Apply Film Simulation", and the export page in Chinese.

import { expect, test, type Page } from '@playwright/test';

async function openRoll(page: Page) {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
}
const state = (page: Page, expr: string) =>
  page.evaluate((e) => {
    const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
    return new Function('s', `return ${e}`)(s);
  }, expr);
const language = (page: Page, value: string) => page.evaluate((v) => (window as unknown as { __spk: { settingsStore: {
  getState(): { set(k: string, v: string): void } } } }).__spk.settingsStore.getState().set('language', v), value);

test('film selection retains the manual paper until the recommended pairing is chosen', async ({ page }) => {
  await openRoll(page);
  await language(page, 'en');
  const film = page.getByTestId('film-list');
  const paper = page.getByTestId('paper-list');
  const vision = paper.locator('[data-stock="kodak_2383"]');
  const endura = paper.locator('[data-stock="kodak_portra_endura"]');

  await vision.click();
  await film.locator('[data-stock="kodak_ektar_100"]').click();
  await expect(endura).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+,');
  await page.getByTestId('film-paper-rule').click();
  await page.getByRole('menuitem', { name: /Keep compatible manual choice/ }).click();
  await page.keyboard.press('Escape');
  await film.locator('[data-stock="kodak_portra_400"]').click();
  await vision.click();
  await film.locator('[data-stock="kodak_ektar_100"]').click();
  await expect(vision).toHaveAttribute('aria-selected', 'true');

  await page.locator('[data-section="film"] button[aria-label="More"]').click();
  await page.getByTestId('use-recommended-paper').click();
  await expect(endura).toHaveAttribute('aria-selected', 'true');
  await film.locator('[data-stock="cinestill_800t"]').click();
  await expect(vision).toHaveAttribute('aria-selected', 'true');
});

test('the connected canvas modes select one view and auto balance lives in the first process panel', async ({ page }) => {
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('ui2.settings') ?? '{}');
    saved.panelOrder = { 'process/dateBack': 0, 'process/filmEdge': 1, 'process/lightLeaks': 2, enlarger: 3 };
    localStorage.setItem('ui2.settings', JSON.stringify(saved));
  });
  await openRoll(page);
  await language(page, 'en');
  const modes = page.getByTestId('view-modes');
  for (const label of ['Split', 'Original', 'Print']) {
    await modes.getByRole('button', { name: label, exact: true }).click();
    await expect(modes.locator('[aria-pressed="true"]')).toHaveText(label);
    await expect(page.locator('.compare-line')).toHaveCount(label === 'Split' ? 1 : 0);
  }
  await page.getByRole('tab', { name: 'Process', exact: true }).click();
  const process = page.locator('#rail-panel-process');
  const first = process.locator('[data-section="enlarger"]');
  await expect(first).toBeVisible();
  await expect(page.getByTestId('process')).toHaveText('Auto balance');
  expect(await first.evaluate(el => el.previousElementSibling === null)).toBe(true);
  await expect(first.getByRole('button', { name: /Move down/ })).toHaveCount(0);
  expect(await process.locator('[data-section]').evaluateAll(nodes =>
    nodes.map(n => (n as HTMLElement).dataset.section))).toEqual(['enlarger','dateBack','filmEdge','lightLeaks']);
  for (const channel of ['Yellow', 'Magenta']) {
    const slider = first.getByRole('slider', { name: channel, exact: true });
    const value = first.locator('.parameter-row').filter({ has: page.getByRole('slider', { name: channel, exact: true }) }).getByRole('textbox');
    await value.fill('0.35');
    await value.press('Enter');
    await expect(slider).toHaveAttribute('aria-valuenow', '0.35');
  }
  await page.getByTestId('process').click();
  for (const channel of ['Yellow', 'Magenta'])
    await expect(first.getByRole('slider', { name: channel, exact: true })).toHaveAttribute('aria-valuenow', '0');
  await expect(modes.locator('[aria-pressed="true"]')).toHaveText('Print');
});

test('CineStill 800T: the layer switch reads off and fixed, and the headroom sits under it', async ({ page }) => {
  await openRoll(page);
  await page.locator('[data-stock="cinestill_800t"]').click();
  expect(await state(page, 's.sidecar.params.filmStock')).toBe('cinestill_800t');
  const layer = page.getByTestId('antihalation-toggle');
  await expect(layer).toHaveAttribute('aria-checked', 'false');
  await expect(layer).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('headroom-slider')).toContainText('Highlight Headroom');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await page.locator('[data-stock="kodak_vision3_500t"]').click();
  await expect(page.getByTestId('headroom-slider')).toHaveCount(0);
  await expect(page.getByTestId('antihalation-toggle')).toHaveAttribute('aria-checked', 'true');
});

test("Don't Apply Film Simulation: one undo step, the film comes back when a film is chosen, and it exports", async ({ page }) => {
  await openRoll(page);
  await page.locator('[data-section="film"] button[aria-label="More"]').click();
  await page.getByTestId('no-film-toggle').click();
  await expect.poll(() => state(page, 's.sidecar.noFilm')).toBe(true);
  await expect(page.getByTestId('histogram-toggle')).toHaveAttribute('aria-expanded','false');
  await page.getByTestId('histogram-toggle').click();
  await expect(page.getByTestId('histogram')).toBeVisible();
  // The decoded source is on the canvas (render_source); the film settings are untouched.
  await expect.poll(() => state(page, 's.hello.methods.includes("render_source")')).toBe(true);
  expect(await state(page, 's.sidecar.params.filmStock')).toBe('kodak_portra_400');
  await page.getByTestId('export-button').click();
  await page.getByTestId('export-run').click();
  await expect.poll(() => state(page, 's.batchExporting')).toBe(false);
  await expect(page.getByTestId('export-page')).toContainText('DSC_0001');
  await expect(page.getByTestId('export-page')).not.toContainText('Film Simulation');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(() => state(page, 's.sidecar.noFilm')).toBe(false);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => state(page, 's.sidecar.noFilm')).toBe(true);
  await page.locator('[data-stock="kodak_gold_200"]').click();
  await expect.poll(() => state(page, 's.sidecar.noFilm')).toBe(false);
});

test('the export page in Simplified Chinese', async ({ page }) => {
  await openRoll(page);
  await language(page, 'simplifiedChinese');
  await page.getByTestId('export-button').click();
  const exportPage = page.getByTestId('export-page');
  await expect(exportPage).toContainText('导出配方');
  await expect(exportPage).toContainText('格式与尺寸');
  await expect(exportPage).toContainText('已有文件');
  await language(page, 'english');
});

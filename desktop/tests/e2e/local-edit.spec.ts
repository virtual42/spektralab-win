import { expect, test, type Page } from '@playwright/test';
const state = (page: Page, expression: string) => page.evaluate(e => {
  const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
  return new Function('s', `return ${e}`)(s);
}, expression);
async function open(page: Page) { await page.goto('/?open=');await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 }); }

test('mask strokes are real edits, undo independently and survive switching photographs', async ({ page }) => {
  await open(page);await page.getByRole('tab', { name:'Masks', exact:true }).click();
  await page.getByRole('tab', { name: 'Post-Dev', exact: true }).click();
  const masks = page.locator('[data-section="masks-finished"]');
  await masks.getByRole('button',{name:'+ New mask',exact:true}).click();await masks.getByRole('button',{name:'Linear gradient',exact:true}).click();
  await expect(masks.getByRole('button', { name: 'Finish mask editing', exact: true })).toBeVisible();
  await expect(page.getByTestId('mask-overlay')).toBeVisible();
  const r = (await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(r.x + r.width * .35, r.y + r.height * .4);await page.mouse.down();
  await page.mouse.move(r.x + r.width * .65, r.y + r.height * .6, { steps: 8 });await page.mouse.up();
  await masks.getByRole('button', { name: 'Finish mask editing', exact: true }).click();
  expect(await state(page, 's.sidecar.adjustments.masks[0].parts.length')).toBe(1);
  await page.keyboard.press('Control+z');expect(await state(page, 's.sidecar.adjustments.masks.length')).toBe(0);
  await page.keyboard.press('Control+Shift+z');expect(await state(page, 's.sidecar.adjustments.masks[0].parts.length')).toBe(1);
  const saved = await state(page, 's.sidecar.adjustments.masks');
  await page.locator('.thumb').nth(1).click();await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').nth(0).click();await expect.poll(() => state(page, 's.sidecar.adjustments.masks')).toEqual(saved);
});

test('perspective and final crop preserve the original framing and reload', async ({ page }) => {
  await open(page);
  await page.getByRole('tab',{name:'Crop',exact:true}).click();
  const perspective = page.getByTestId('perspective-vertical').locator('input');await perspective.fill('12');await perspective.press('Enter');
  const framing = await state(page, 's.sidecar.geometry.crop');
  await page.getByRole('tab',{name:'Print crop',exact:true}).click();
  const final = page.locator('[data-section="finalCrop"]');
  const fields = final.locator('input');await fields.nth(2).fill('75');await fields.nth(2).press('Enter');
  expect(await state(page, 's.sidecar.geometry.crop')).toEqual(framing);
  expect(await state(page, 's.sidecar.geometry.printCrop.crop.width')).toBe(.75);
  await expect.poll(() => state(page, 's.lastError')).toBeNull();
  const saved = await state(page, 's.sidecar.geometry');
  await page.locator('.thumb').nth(1).click();await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').nth(0).click();await expect.poll(() => state(page, 's.sidecar.geometry')).toEqual(saved);
});

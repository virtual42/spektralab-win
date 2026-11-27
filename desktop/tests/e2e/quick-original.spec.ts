import { expect, test } from '@playwright/test';

test('the hand beside Print pans a fitted photo and a zoomed photo without editing them', async ({page}) => {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  const hand = page.getByTestId('hand-tool'), canvas=page.getByTestId('canvas');
  const state=()=>page.evaluate(()=>{
    const s=(window as unknown as {__spk:{sessionStore:{getState():{view:{fit:boolean;zoom:number;cx:number;cy:number};sidecar:unknown;undo:unknown[]}}}}).__spk.sessionStore.getState();
    return {view:s.view,recipe:JSON.stringify(s.sidecar),undo:s.undo.length};
  });
  await expect(hand).toBeVisible({timeout:2000});
  await hand.click();await expect(hand).toHaveAttribute('aria-pressed','true');
  const before=await state(), image=page.locator('.canvas-gl'), start=await image.screenshot();
  const box=(await canvas.boundingBox())!, x=box.x+box.width*.5,y=box.y+box.height*.5;
  await page.mouse.move(x,y);await page.mouse.down();
  await expect(canvas).toHaveCSS('cursor','grabbing');
  await page.mouse.move(x+65,y+30,{steps:4});await page.mouse.up();
  await expect(canvas).toHaveCSS('cursor','grab');
  expect(await image.screenshot()).not.toEqual(start);
  const after=await state();
  expect(after.view.fit).toBe(false);expect(after.view.cx).toBeLessThan(.5);expect(after.view.cy).toBeLessThan(.5);
  expect(after.recipe).toBe(before.recipe);expect(after.undo).toBe(before.undo);
  await page.keyboard.press('v');await expect(hand).toHaveAttribute('aria-pressed','false');
  await page.keyboard.press('h');await expect(hand).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('.');const zoomed=await state();
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-40,y+15);await page.mouse.up();
  expect((await state()).view.cx).toBeGreaterThan(zoomed.view.cx);
  expect((await state()).view.zoom).toBe(zoomed.view.zoom);
  await page.keyboard.press(',');expect((await state()).view.fit).toBe(true);
  await page.keyboard.press('c');await expect(page.locator('svg.crop-overlay').first()).toBeVisible();
});

test('the eye compares while held, keeps the selected mode and releases outside or on focus loss', async ({ page }) => {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  const eye = page.getByTestId('peek-original');
  const modes = page.getByTestId('view-modes').getByRole('button');
  const canvas = page.locator('canvas.canvas-gl');
  await expect(eye).toBeEnabled({ timeout: 2500 });
  await expect(eye).toHaveText('');
  const before = await canvas.screenshot();
  await eye.hover(); await page.mouse.down();
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await expect(modes.first()).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await page.mouse.move(5, 5); await page.mouse.up();
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(true);
  await eye.focus(); await page.keyboard.down('Space');
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.keyboard.up('Space');
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  for (const index of [1, 2]) { await modes.nth(index).click(); await expect(eye).toBeDisabled(); }
});

test('switching photos releases the eye without changing the permanent view', async ({page}) => {
  await page.goto('/?open=');
  const eye = page.getByTestId('peek-original');
  await expect(eye).toBeEnabled();
  await eye.hover(); await page.mouse.down();
  await expect(eye).toHaveAttribute('aria-pressed','true');
  // A keyboard selection can change while the pointer remains captured.
  await page.locator('.thumb').nth(1).evaluate(cell => (cell as HTMLElement).click());
  await expect(eye).toHaveAttribute('aria-pressed','false');
  await page.mouse.up();
  await expect(page.getByTestId('status')).toContainText('DSC_0002');
  await expect(page.getByTestId('view-modes').getByRole('button').first()).toHaveAttribute('aria-pressed','true');
});

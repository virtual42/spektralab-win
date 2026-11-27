import { expect, test, type Page } from '@playwright/test';
const state = (page: Page, expression: string) => page.evaluate(e => {
  const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
  return new Function('s', `return ${e}`)(s);
}, expression);
async function open(page: Page) { await page.goto('/?open='); await page.evaluate(()=>{(window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:string):void}}}}).__spk.settingsStore.getState().set('language','simplifiedChinese');}); await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 }); }

test('saved edit history survives switching and restarting, and can jump back', async ({ page }) => {
  await open(page);
  await page.getByRole('tab',{name:'裁剪',exact:true}).click();
  const input = page.getByTestId('perspective-vertical').locator('input');
  await input.fill('9'); await input.press('Enter');
  await page.locator('.thumb').nth(1).click(); await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').nth(0).click();
  await expect.poll(() => state(page, 's.sidecar.geometry.vertical')).toBe(9);
  await expect.poll(() => state(page, 's.undo.length')).toBeGreaterThan(0);
  await page.reload(); await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await expect.poll(() => state(page, 's.undo.length')).toBeGreaterThan(0);
  await page.getByRole('tab',{name:'历史',exact:true}).click();
  await page.locator('[data-section="edit-history"]').getByRole('button', { name: '本段起点', exact: true }).click();
  await expect.poll(() => state(page, 's.sidecar.geometry.vertical ?? 0')).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => state(page, 's.sidecar.geometry.vertical')).toBe(9);
});

test('catalogue imports, metadata filters, albums and variants survive reopening', async ({ page }) => {
  await open(page); await page.getByRole('button', { name: '图库', exact: true }).click();
  await page.getByRole('button', { name: '新建目录', exact: true }).click();
  await page.getByLabel('图库名称').fill('Synthetic catalogue'); await page.getByRole('button', { name: '创建', exact: true }).click();
  await page.getByRole('button', { name: '导入当前列表', exact: true }).click();
  await page.getByRole('button', { name: '开始导入', exact: true }).click();
  await expect(page.locator('.library-card')).toHaveCount(8);
  await page.locator('.library-card').first().click();
  await page.getByLabel('评级', { exact: true }).selectOption('4');
  await expect(page.getByLabel('评级', { exact: true })).toHaveValue('4');
  await page.getByLabel('最低评级', { exact: true }).selectOption('4'); await expect(page.locator('.library-card')).toHaveCount(1);
  await page.getByRole('button', { name: '创建独立变体', exact: true }).click(); await expect(page.locator('.library-card')).toHaveCount(2);
  await page.getByLabel('评级', { exact: true }).selectOption('2'); await expect(page.locator('.library-card')).toHaveCount(1);
  await page.getByLabel('最低评级', { exact: true }).selectOption('0'); await expect(page.locator('.library-card')).toHaveCount(9);
  await page.getByRole('button', { name: '+相册', exact: true }).click(); await page.getByLabel('集合名称').fill('Synthetic selects');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await page.getByRole('button', { name: '▣ Synthetic selects', exact: true }).click();
  await page.getByRole('button', { name: '将所选加入此相册', exact: true }).click(); await expect(page.locator('.library-card')).toHaveCount(1);
  await page.reload(); await page.getByRole('button', { name: '图库', exact: true }).click();
  await page.getByLabel('最近图库', { exact: true }).selectOption({ label: 'Synthetic catalogue.spkcatalog' });
  await expect(page.locator('.library-card')).toHaveCount(9);
  await page.getByRole('button', { name: '▣ Synthetic selects', exact: true }).click();
  await expect(page.locator('.library-card')).toHaveCount(1);
  await page.locator('.library-card').first().click();
  await page.getByRole('button', { name: '观片台', exact: true }).click();
  await page.getByRole('button', { name: '新建版式', exact: true }).click();
  await page.getByRole('button', { name: '加入图库所选', exact: true }).click();
  await expect(page.locator('.light-table-stage > svg:first-child > g')).toHaveCount(1);
  await page.getByRole('button', { name: '整理为接触印样', exact: true }).click();
  await page.getByRole('button', { name: '图库', exact: true }).click();
  await page.getByRole('button', { name: '观片台', exact: true }).click();
  await expect(page.locator('.light-table-stage > svg:first-child > g')).toHaveCount(1);
});

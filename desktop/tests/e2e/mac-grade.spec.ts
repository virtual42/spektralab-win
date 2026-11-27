import { expect, test, type Page } from '@playwright/test';

const state = (page: Page, expression: string) => page.evaluate(e => {
  const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
  return new Function('s', `return ${e}`)(s);
}, expression);
async function open(page: Page) {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Post-Dev', exact: true }).click();
}
async function value(page: Page, id: string, text: string) {
  const field = page.getByTestId(id).locator('input');
  await field.fill(text); await field.press('Enter');
}

test('new grade controls render, undo, and survive a photo reload', async ({ page }) => {
  await open(page);
  const before = await state(page, 's.imageVersion');
  await value(page, 'adj-vibrance', '45');
  await expect.poll(() => state(page, 's.imageVersion')).toBeGreaterThan(before as number);
  await page.keyboard.press('Control+z');
  expect(await state(page, 's.sidecar.adjustments.vibrance')).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  expect(await state(page, 's.sidecar.adjustments.vibrance')).toBe(45);
  await page.getByTestId('hsl-band-orange').click();
  await value(page, 'hsl-saturation', '-35');
  await page.getByTestId('mixer-output-blue').click();
  await value(page, 'mixer-input-red', '25');
  await page.getByRole('tab', { name: 'Parametric', exact: true }).click();
  await value(page, 'parametric-shadows', '40');
  await value(page, 'parametric-shadowSplit', '95');
  expect(await state(page, 's.sidecar.adjustments.curves.parametric.rgb.shadowSplit')).toBe(.45);
  const expected = await state(page, 's.sidecar.adjustments');
  await page.locator('.thumb').nth(1).click();
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').nth(0).click();
  await expect.poll(() => state(page, 's.sidecar.adjustments')).toEqual(expected);
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
  await page.evaluate(() => (window as unknown as { __spk: { settingsStore: { getState(): { set(k: string, v: string): void } } } }).__spk.settingsStore.getState().set('language', 'simplifiedChinese'));
  await expect(page.getByTestId('right-rail')).toContainText('通道混合器');
  await page.locator('[data-section="hsl"] .section-header').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('new-grade-chinese.png') });
});

test('presets save selected colour, apply to another photo, rename, restore and persist', async ({ page }) => {
  await open(page); await value(page, 'adj-vibrance', '38');
  await page.getByRole('tab',{name:'Presets',exact:true}).click();
  const clipboard = page.locator('[data-section="clipboard"]');
  const checks = clipboard.getByRole('checkbox');
  for (const check of await checks.all()) {
    if (await check.getAttribute('aria-label') !== 'Post-Dev Colour' && await check.getAttribute('aria-checked')==='true') await check.click();
  }
  expect(await state(page, 's.clipboardGroups')).toEqual(['colour']);
  await page.getByTestId('look-preset-name').fill('Warm test');
  await page.getByTestId('look-preset-save').click();
  await expect(page.getByTestId('look-preset-select')).not.toHaveValue('');
  await page.locator('.thumb').nth(1).click();
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await value(page, 'adj-exposure', '1.25');
  await page.getByTestId('look-preset-apply').click();
  await expect.poll(() => state(page, 's.sidecar.adjustments.vibrance')).toBe(38);
  expect(await state(page, 's.sidecar.adjustments.exposure')).toBe(1.25);
  await page.getByTestId('look-preset-name').fill('Renamed test');
  await page.locator('[data-section="lookPresets"]').getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.getByTestId('look-preset-select').locator('option:checked')).toHaveText('Renamed test');
  await page.getByTestId('look-preset-delete').click();
  await page.getByRole('button', { name: 'Restore Deleted', exact: true }).click();
  await page.reload();
  await page.getByTestId('look-preset-select').selectOption({ label: 'Renamed test' });
  await expect(page.getByTestId('look-preset-name')).toHaveValue('Renamed test');
});

test('the real WebGL compatibility shader agrees with the CPU grade for all new controls', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const rendererPath = '/src/canvas/glRenderer.ts', geometryPath = '/src/shared/geometry.ts', adjustmentsPath = '/src/shared/adjustments.ts';
    const { GLRenderer } = await import(rendererPath);
    const { GEOMETRY_DEFAULT } = await import(geometryPath);
    const { ADJUSTMENTS_DEFAULT, applyLayer2, SRGB_MID_GREY } = await import(adjustmentsPath);
    const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 1;
    const renderer = new GLRenderer(canvas);
    const pixels = new Uint8Array(32 * 4);
    for (let i = 0; i < 32; i++) pixels.set([20 + i * 7, 220 - i * 5, 50 + i * 4, 255], i * 4);
    renderer.setImage({ width: 32, height: 1, format: 'rgba8', colorSpace: 'sRGB', data: pixels });
    const a = structuredClone(ADJUSTMENTS_DEFAULT);
    a.vibrance = 48; a.hsl.red.hue = 35; a.hsl.blue.saturation = -28; a.hsl.yellow.luminance = 17;
    a.channelMixer.red.blue = 14; a.channelMixer.green.red = -11;
    a.curves.parametric.rgb.shadows = 35; a.curves.parametric.luma.highlights = -25;
    const s = { viewport: { width: 32, height: 1 }, offset: { x: 0, y: 0 }, outSize: { width: 32, height: 1 },
      sourceSize: { width: 32, height: 1 }, display: GEOMETRY_DEFAULT, editingCrop: null, adjustments: a,
      compare: 0, split: .5, surround: .18 };
    const out = renderer.renderOutput(s, 32, 1)!;
    let worst = 0;
    for (let i = 0; i < 32; i++) {
      const expected = new Float32Array([pixels[i * 4]! / 255, pixels[i * 4 + 1]! / 255, pixels[i * 4 + 2]! / 255, 1]);
      applyLayer2(expected, 1, 1, a, SRGB_MID_GREY);
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(out[i * 4 + c] - Math.round(Math.min(1, Math.max(0, expected[c]!)) * 255)));
    }
    const error = renderer.gl.getError(); renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { worst, error };
  });
  expect(result.error).toBe(0); expect(result.worst).toBeLessThanOrEqual(2);
});

test('fixed and adaptive masks are opt-in when copying settings', async ({page}) => {
  await open(page);
  await page.getByRole('tab', {name:'Presets', exact:true}).click();
  const clipboard = page.locator('[data-section="clipboard"]');
  for (const name of ['Scene masks', 'Print masks', 'Re-detect masks on each photo']) {
    await expect(clipboard.getByRole('checkbox', {name, exact:true})).not.toBeChecked();
  }
  await clipboard.getByRole('checkbox', {name:'Scene masks', exact:true}).click();
  await clipboard.locator('.clipboard-actions button').first().click();
  expect(await state(page, 's.clipboard.groups')).toContain('sceneMasks');
  expect(await state(page, 's.clipboard.groups')).not.toContain('printMasks');
});

test('all adjustment tracks share one thickness and keep their colour at each UI scale', async ({page}) => {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', {timeout:20000});
  for (const scale of [100, 115, 130]) {
    await page.evaluate(scale => {
      const store = (window as unknown as {__spk:{settingsStore:{getState():{set:(key:string,value:number)=>void}}}}).__spk.settingsStore;
      store.getState().set('interfaceScale', scale);
    }, scale);
    const tracks=page.locator('.scrub .track, .scrub .usable, .scrub .blocked');
    const styles=await tracks.evaluateAll(els=>els.map(el=>{
      const s=getComputedStyle(el);
      return {height:el.getBoundingClientRect().height, gradient:s.backgroundImage, color:s.backgroundColor};
    }));
    expect(styles.some(s=>s.gradient.startsWith('linear-gradient'))).toBe(true);
    expect(styles.some(s=>s.gradient==='none' && s.color!=='rgba(0, 0, 0, 0)')).toBe(true);
    expect(new Set(styles.filter(s=>s.height>0).map(s=>s.height)).size).toBe(1);
  }
});

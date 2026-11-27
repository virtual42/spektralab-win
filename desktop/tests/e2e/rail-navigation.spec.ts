import { expect, test, type Page } from '@playwright/test';

const tab = (page: Page, name: string) => page.getByRole('tab', {name, exact:true});
const activeScroll = (page: Page, rail: 'left' | 'right') => page.getByTestId(rail+'-rail').locator('.rail-scroll:visible');
const edits = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as {__spk:{sessionStore:{getState():{sidecar:unknown;undo:unknown[];redo:unknown[]}}}}).__spk.sessionStore.getState();
  return JSON.stringify([s.sidecar,s.undo,s.redo]);
});
async function open(page: Page) {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', {timeout:20000});
}

test('fixed rail tabs return to the same curve, stage and material scroll without editing', async ({page}) => {
  await open(page);
  await expect(tab(page,'Materials')).toHaveAttribute('aria-selected','true');
  await tab(page,'Post-Dev').click();
  const curve = page.locator('[data-section="curve"] .section-header').first();
  const channel = page.locator('[data-section="curve"]').getByRole('button',{name:'Red',exact:true});
  await channel.click();
  await curve.scrollIntoViewIfNeeded();
  const right = activeScroll(page,'right'), left = activeScroll(page,'left');
  const y = await right.evaluate(el => el.scrollTop);
  expect(y).toBeGreaterThan(30);
  const x = await left.evaluate(el => {el.scrollTop = 310; return el.scrollTop;});
  expect(x).toBeGreaterThan(30);
  const before = await edits(page);
  await tab(page,'Masks').click();
  await expect(page.locator('[data-section="masks-finished"]')).toBeVisible();
  await expect(curve).toBeHidden();
  await tab(page,'Pre-Dev').click();
  await expect(page.locator('[data-section="masks-scene"]')).toBeVisible();
  await tab(page,'History').click();
  await expect(page.locator('[data-section="edit-history"]')).toBeVisible();
  await tab(page,'Adjust').click();
  await expect(tab(page,'Post-Dev')).toHaveAttribute('aria-selected','true');
  await expect(channel).toHaveClass(/primary/);
  expect(await right.evaluate(el => el.scrollTop)).toBe(y);
  await tab(page,'Materials').click();
  expect(await left.evaluate(el => el.scrollTop)).toBe(x);
  await tab(page,'Masks').click();
  await expect(tab(page,'Pre-Dev')).toHaveAttribute('aria-selected','true');
  expect(await edits(page)).toBe(before);

  await page.locator('[data-section="masks-scene"]').getByRole('button',{name:'+ New mask',exact:true}).click();await page.locator('[data-section="masks-scene"]').getByRole('button',{name:'Brush',exact:true}).click();
  const box=(await page.getByTestId('canvas').boundingBox())!;
  await page.mouse.move(box.x+box.width*.45,box.y+box.height*.5);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.55,box.y+box.height*.5,{steps:4});
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => {
    const s=(window as unknown as {__spk:{sessionStore:{getState():{sidecar:{params:{sceneMasks:{parts:unknown[]}[]}}}}}}).__spk.sessionStore.getState();
    return s.sidecar.params.sceneMasks[0]?.parts.length;
  })).toBe(1);
  const painted=await edits(page);
  await tab(page,'Adjust').click();
  await expect(channel).toHaveClass(/primary/);
  expect(await right.evaluate(el=>el.scrollTop)).toBe(y);
  expect(await edits(page)).toBe(painted);
});

test('crop shortcut, print crop and keyboard rail navigation work at narrow width', async ({page}) => {
  await page.setViewportSize({width:1100,height:720});
  await open(page);
  const before = await edits(page);
  await page.keyboard.press('c');
  await expect(tab(page,'Crop')).toHaveAttribute('aria-selected','true');
  await expect(page.getByTestId('right-rail').getByTestId('crop-aspect')).toBeVisible();
  await tab(page,'Print crop').click();
  await expect(page.getByTestId('right-rail').getByTestId('final-crop-aspect')).toBeVisible();
  await expect(page.getByTestId('hand-tool')).toHaveAttribute('aria-pressed','false');
  await expect(page.locator('svg.crop-overlay')).toBeVisible();
  await tab(page,'Crop').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page,'Masks')).toBeFocused();
  await expect(tab(page,'Masks')).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Home');
  await expect(tab(page,'Adjust')).toBeFocused();
  await tab(page,'Presets').click();
  await expect(page.getByTestId('look-preset-name')).toBeVisible();
  for (const rail of ['left-rail','right-rail']) {
    const bar=page.getByTestId(rail).getByRole('tablist').first();
    expect(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  expect(await edits(page)).toBe(before);
});

test('advanced panels reorder one sibling at a time and keep their parent after reopening', async ({page}) => {
  await open(page);
  const scroll = activeScroll(page,'right');
  const advanced = scroll.locator('[data-section="sceneAdvanced"]');
  await expect(advanced).toHaveCount(1,{timeout:1200});
  const keys = () => scroll.locator(':scope > section').evaluateAll(els=>els.map(e=>(e as HTMLElement).dataset.section));
  const start = await keys();
  const header = advanced.locator(':scope > .section-header');
  await header.hover();
  await expect(header.getByRole('button',{name:/Move down/})).toBeDisabled();
  await header.getByRole('button',{name:/Move up/}).click();
  expect(await keys()).toEqual([...start.slice(0,-2), start.at(-1), start.at(-2)]);
  await header.locator('.disclosure').click();
  const curve = advanced.locator('[data-section="sceneCurve"] .section-header');
  await curve.hover();
  await curve.getByRole('button',{name:/Move up/}).click();
  await expect(curve.getByRole('button',{name:/Move up/})).toBeDisabled();
  expect(await advanced.locator(':scope > .section-body > section').evaluateAll(es=>es.map(e=>(e as HTMLElement).dataset.section))).toEqual(['sceneCurve','scenePlacement']);
  const moved = await keys();
  await page.reload();
  await expect(advanced.locator('[data-section="sceneCurve"]')).toBeVisible();
  expect(await keys()).toEqual(moved);
});

test('grading shows one mode and reset restores only the selected parameter', async ({page}) => {
  await open(page);
  await tab(page,'Post-Dev').click();
  const grading=page.locator('[data-adjustment-group="grading"]:visible');
  await grading.getByRole('button',{name:'Color Grading',exact:true}).click();
  const mode=grading.getByRole('combobox',{name:'Grading view'});
  await expect(mode).toBeVisible({timeout:1200});
  await expect(grading.locator('svg[data-wheel]')).toHaveCount(3);
  await expect(grading.getByRole('slider',{name:'Hue',exact:true})).toHaveCount(0);
  await mode.selectOption('shadows');
  await expect(grading.locator('svg[data-wheel]')).toHaveCount(1);
  await grading.getByRole('textbox',{name:'Hue value'}).fill('125');
  await grading.getByRole('textbox',{name:'Hue value'}).press('Enter');
  const blend=grading.getByRole('textbox',{name:'Blending value'});
  await blend.fill('88'); await blend.press('Enter');
  await grading.getByRole('button',{name:'Reset Blending',exact:true}).click();
  await expect(blend).toHaveValue(/50/);
  await expect(grading.getByRole('textbox',{name:'Hue value'})).toHaveValue('125°');
  await expect(page.locator('[data-adjustment-group="curve"]:visible').getByRole('button',{name:'Curve',exact:true})).toHaveCount(1);
});

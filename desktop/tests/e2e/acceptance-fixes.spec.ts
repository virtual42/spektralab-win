import { expect, test, type Page } from '@playwright/test';

const state = (page: Page, expression: string) => page.evaluate(e => {
  const s = (window as unknown as { __spk: { sessionStore: { getState(): unknown } } }).__spk.sessionStore.getState();
  return new Function('s', `return ${e}`)(s);
}, expression);
async function open(page: Page) {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 20_000 });
}

test('final crop trims left and top from a full picture using displayed percentages', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name:'Crop', exact:true }).click();
  await page.getByRole('tab', { name:'Print crop', exact:true }).click();
  const final = page.locator('[data-section="finalCrop"]'), fields = final.locator('input');
  await page.getByTestId('final-crop-aspect').click();
  await page.getByRole('menuitem', {name:'Free',exact:true}).click();
  const framing = await state(page, 's.sidecar.geometry.crop');
  await fields.nth(0).fill('10'); await fields.nth(0).press('Enter');
  await expect.poll(() => state(page, 's.sidecar.geometry.printCrop?.crop.x')).toBeCloseTo(.1);
  await fields.nth(1).fill('20%'); await fields.nth(1).press('Enter');
  await expect.poll(() => state(page, 's.sidecar.geometry.printCrop?.crop.y')).toBeCloseTo(.2);
  expect(await state(page, 's.sidecar.geometry.printCrop.crop.width')).toBeCloseTo(.9);
  expect(await state(page, 's.sidecar.geometry.printCrop.crop.height')).toBeCloseTo(.8);
  expect(await state(page, 's.sidecar.geometry.crop')).toEqual(framing);
  await page.keyboard.press('Control+z');
  await expect.poll(() => state(page, 's.sidecar.geometry.printCrop?.crop.y')).toBeCloseTo(0);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => state(page, 's.sidecar.geometry.printCrop?.crop.y')).toBeCloseTo(.2);
  const saved = await state(page, 's.sidecar.geometry');
  await page.locator('.thumb').nth(1).click(); await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.locator('.thumb').first().click();
  await expect.poll(() => state(page, 's.sidecar.geometry')).toEqual(saved);
  await final.getByRole('slider', { name: 'Left', exact: true }).click({ position: { x: 15, y: 3 } });
  expect(await state(page, 's.sidecar.geometry.printCrop.crop.x')).not.toBeCloseTo(.1);
});

test('both crop stages rotate the photo behind level guides and target shortcuts at the visible stage', async ({page}) => {
  await open(page);
  await page.getByRole('tab', {name:'Crop',exact:true}).click();
  for (const stage of ['negative','print']) {
    const neg = stage === 'negative';
    if (!neg) await page.getByRole('tab', {name:'Print crop',exact:true}).click();
    const field = page.getByTestId(neg ? 'straighten' : 'print-rotation').locator('input');
    for (const angle of [13, -8, 21]) {
      await field.fill(String(angle));
      await field.press('Enter');
      await expect.poll(() => state(page, neg ? 's.sidecar.geometry.angle' : 's.sidecar.geometry.printCrop?.angle')).toBe(-angle);
      const points = await page.locator('svg.crop-overlay polygon').evaluate(el =>
        Array.from((el as SVGPolygonElement).points, p => ({x:p.x,y:p.y})));
      expect(points[0]!.y).toBeCloseTo(points[1]!.y, 2);
      expect(points[1]!.x).toBeCloseTo(points[2]!.x, 2);
      expect(points[2]!.y).toBeCloseTo(points[3]!.y, 2);
      expect(points[3]!.x).toBeCloseTo(points[0]!.x, 2);
      expect(points[0]!.x).toBeLessThan(points[1]!.x);
      expect(points[0]!.y).toBeLessThan(points[3]!.y);
    }
    const aspect = page.getByTestId(neg ? 'crop-aspect' : 'final-crop-aspect');
    await expect(aspect).toHaveText('Original');
    // The negative was turned through 90° before entering the print stage.
    const portrait = aspect.locator('..').getByRole('checkbox');
    await expect(portrait).toHaveAttribute('aria-checked', String(!neg));
    const overlay = page.locator('svg.crop-overlay');
    const bounds = () => overlay.evaluate(el => {
      const p = el.querySelector('polygon')!.points, r = el.getBoundingClientRect();
      return {left:r.left+p[0]!.x, right:r.left+p[2]!.x, y:r.top+(p[0]!.y+p[2]!.y)/2};
    });
    const before = await bounds();
    await page.mouse.move(before.left, before.y); await page.mouse.down();
    await page.mouse.move(before.left+28, before.y, {steps:6}); await page.mouse.up();
    const after = await bounds();
    expect(Math.abs(after.left-before.left-28)).toBeLessThan(1.5);
    expect(Math.abs(after.right-before.right)).toBeLessThan(1.5);
    await page.getByRole('button',{name:'Finish framing',exact:true}).click();
    await page.keyboard.press('Control+Alt+]');
    await expect.poll(() => state(page, neg ? 's.sidecar.geometry.quarterTurns' : 's.sidecar.geometry.printCrop.quarterTurns')).toBe(1);
    expect(await state(page,'s.sidecar.geometry.quarterTurns')).toBe(1);
  }
  const edited = await state(page, 's.sidecar.geometry');
  await page.getByRole('button', {name:'Reset print crop',exact:true}).click();
  expect(await state(page, 's.sidecar.geometry.printCrop ?? null')).toBeNull();
  expect(await state(page, 's.sidecar.geometry.crop')).toEqual(edited.crop);
  await page.keyboard.press('Control+z');
  await page.getByRole('tab', {name:'Negative framing',exact:true}).click();
  await page.getByRole('button', {name:'Reset crop',exact:true}).click();
  expect(await state(page, 's.sidecar.geometry.aspect')).toBe('original');
  expect(await state(page, 's.sidecar.geometry.quarterTurns')).toBe(0);
  expect(await state(page, 's.sidecar.geometry.printCrop')).toEqual(edited.printCrop);
});

test('print crop samples the same source pixels when comparing the original or displaying an uncropped host frame', async ({page}) => {
  await page.goto('/');
  const differences = await page.evaluate(async () => {
    const rendererPath='/src/canvas/glRenderer.ts', geometryPath='/src/shared/geometry.ts', adjustmentsPath='/src/shared/adjustments.ts';
    const {GLRenderer}=await import(rendererPath), {GEOMETRY_DEFAULT,outputSize}=await import(geometryPath);
    const {ADJUSTMENTS_DEFAULT}=await import(adjustmentsPath);
    const raw={width:80,height:60}, canvas=document.createElement('canvas');
    const renderer=new GLRenderer(canvas);
    const data=new Uint8Array(raw.width*raw.height*4);
    for (let y=0;y<raw.height;y++) for (let x=0;x<raw.width;x++)
      data.set([x*3,y*4,(x+y)%200,255], 4*(y*raw.width+x));
    const image={...raw,data,format:'rgba8',colorSpace:'sRGB',processedGeometry:GEOMETRY_DEFAULT};
    renderer.setImage(image); renderer.setOriginal(image);
    const negative={...GEOMETRY_DEFAULT, crop:{x:.25,y:.1,width:.55,height:.7}, angle:-9, quarterTurns:1, flipV:true};
    const print={...GEOMETRY_DEFAULT,crop:{x:.08,y:.1,width:.8,height:.7},angle:6};
    const viewport={width:24,height:32};
    const state={viewport,offset:{x:0,y:0},outSize:viewport,editingCrop:null,adjustments:ADJUSTMENTS_DEFAULT,split:.5,surround:.18};
    const result=[];
    for(const compare of [0,2]){
      const reference=renderer.renderOutput({...state,compare,sourceSize:raw,display:{...negative,printCrop:print}},24,32);
      const editing=renderer.renderOutput({...state,compare,sourceSize:outputSize(negative,raw),display:print,
        printSource:{geometry:negative,size:raw}},24,32);
      result.push(Math.max(...editing.map((v:number,i:number)=>Math.abs(v-reference[i]))));
    }
    return result;
  });
  for(const delta of differences) expect(delta).toBeLessThanOrEqual(1);
});

test('Shift selects a contiguous range; Ctrl+Shift adds another range for export', async ({ page }) => {
  await open(page);
  const thumbs = page.locator('.thumb');
  await thumbs.nth(1).click();
  await thumbs.nth(3).click({ modifiers: ['Shift'] });
  await expect.poll(() => state(page, 's.picked')).toEqual(await state(page, 's.frames.slice(1,4).map(f=>f.path)'));
  await thumbs.nth(5).click({ modifiers: ['Control'] });
  await thumbs.nth(7).click({ modifiers: ['Control', 'Shift'] });
  await expect.poll(() => state(page, 's.picked.length')).toBe(6);
  await thumbs.nth(6).click({ modifiers: ['Shift'] });
  await expect.poll(() => state(page, 's.picked')).toEqual(await state(page, 's.frames.slice(5,7).map(f=>f.path)'));
  await page.keyboard.press('Control+e');
  await expect.poll(() => state(page, 's.exportOpen')).toBe(true);
  expect(await state(page, 's.picked.length')).toBe(2);
});

test('filmstrip context export snapshots only the addressed items',async({page})=>{
  await open(page);
  const thumbs=page.locator('.thumb');
  await thumbs.nth(0).click();await thumbs.nth(1).click({modifiers:['Control']});
  const original=await state(page,'s.selection');
  await thumbs.nth(1).click({button:'right'});
  await page.getByRole('menuitem',{name:'Export 2 selected photos…'}).click();
  await expect.poll(()=>state(page,'s.exportTargets.length')).toBe(2);
  await page.keyboard.press('Escape');
  await thumbs.nth(3).click({button:'right'});expect(await state(page,'s.selection')).toBe(original);
  await page.getByRole('menuitem',{name:'Export this photo…'}).click();
  await expect.poll(()=>state(page,'s.exportTargets')).toEqual(await state(page,'[s.frames[3].path]'));
});
test('library Shift range exports only its selected visible photographs', async ({ page }) => {
  await open(page);
  await page.evaluate(()=> (window as unknown as {__spk:{settingsStore:{getState():{set(k:string,v:string):void}}}}).__spk.settingsStore.getState().set('language','simplifiedChinese'));
  await page.getByRole('button',{name:'图库',exact:true}).click();
  await page.getByRole('button',{name:'新建目录',exact:true}).click();
  await page.getByLabel('图库名称').fill('Range selection'); await page.getByRole('button',{name:'创建',exact:true}).click();
  await page.getByRole('button',{name:'导入当前列表',exact:true}).click();
  await page.getByRole('button',{name:'开始导入',exact:true}).click();
  const cards=page.locator('.library-card'); await expect(cards).toHaveCount(8);
  await cards.nth(1).click(); await cards.nth(3).click({modifiers:['Shift']});
  await expect(page.locator('.library-card.selected')).toHaveCount(3);
  // Selected files remain selected when a filter hides them; export must
  // not silently drop them from the batch.
  await page.getByLabel('最低评级',{exact:true}).selectOption('5');
  await expect(cards).toHaveCount(0);
  await page.getByRole('button',{name:'导出所选',exact:true}).click();
  await expect.poll(()=>state(page,'s.exportOpen')).toBe(true);
  expect(await state(page,'s.picked.length')).toBe(3);
});

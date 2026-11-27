import { expect, test, type Page } from '@playwright/test';

interface Editor {
  frames: {path:string}[];
  selection: string | null;
  sidecar: {params:{ printCurves:{active:boolean}; spectralMethod:string }};
}
function editor(page: Page) {
  return page.evaluate(() => {
    const {frames,selection,sidecar} = (window as unknown as {__spk:{sessionStore:{getState():Editor}}}).__spk.sessionStore.getState();
    return {paths:frames.map(f => f.path), selection, params:sidecar.params};
  });
}

test('toolbar import appends unique files and preserves the photo and its edits', async ({page}) => {
  await page.goto('/');
  await page.getByTestId('import-button').waitFor();
  const root='/mock/Roll 01/';
  const paths=['DSC_0002.NEF','DSC_0004.ARW'].map(x=>root+x);
  await page.evaluate(paths => (window as unknown as {__spkOpenPaths:(p:string[])=>void}).__spkOpenPaths(paths), paths);
  await expect(page.locator('.thumb')).toHaveCount(2);
  await page.locator('.thumb').nth(1).click();
  await expect.poll(async ()=>(await editor(page)).selection).toBe(paths[1]);
  await page.locator('#rail-tab-process').click();
  const chemistry=page.locator('[data-section="print-chemistry"]');
  await chemistry.getByRole('button',{name:'Paper development curves'}).click();
  await chemistry.getByRole('switch',{name:'Adjust paper development'}).click();
  const before=await editor(page);
  expect(before.params.printCurves.active).toBe(true);
  await page.getByTestId('import-button').click();
  const after=[...paths,root+'DSC_0001.NEF',root+'DSC_0003.NEF'];
  await expect.poll(async ()=>(await editor(page)).paths).toEqual(after);
  await page.getByTestId('import-button').click();
  await expect.poll(()=>editor(page)).toEqual({...before,paths:after});
});

test('import into an empty queue selects its first photo',async({page})=>{
  await page.goto('/');
  await page.getByTestId('import-button').click();
  await expect(page.locator('.thumb')).toHaveCount(3);
  await expect.poll(async ()=>(await editor(page)).selection).toBe('/mock/Roll 01/DSC_0001.NEF');
});

test('floating histogram keeps canvas size, graph opacity and the saved background setting',async({page})=>{
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full',{timeout:20000});
  const canvas=page.locator('.canvas-wrap');
  const before=await canvas.boundingBox();
  const toggle=page.getByTestId('histogram-toggle');
  await toggle.click();
  const panel=page.locator('.histogram-drawer'), slider=panel.getByRole('slider');
  await expect(slider).toHaveValue('60');
  await expect(panel).toHaveCSS('background-color','rgba(24, 25, 26, 0.4)');
  await expect(page.getByTestId('histogram')).toBeVisible();
  expect(await canvas.boundingBox()).toEqual(before);
  for (const bg of ['black','white']) {
    await canvas.evaluate((el,bg)=>{el.style.backgroundColor=bg;},bg);
    await slider.focus();
    await slider.press('End');
    await expect(slider).toHaveValue('100');
    await expect(panel).toHaveCSS('background-color','rgba(24, 25, 26, 0)');
    await expect(page.getByTestId('histogram')).toHaveCSS('opacity','1');
    await slider.press('Home');
    await expect(panel).toHaveCSS('background-color','rgb(24, 25, 26)');
    expect(await canvas.boundingBox()).toEqual(before);
  }
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('1');
  await page.reload();
  await page.getByTestId('histogram-toggle').click();
  await expect(page.locator('.histogram-drawer').getByRole('slider')).toHaveValue('1');
});

test('optical settings are available in the process rail and survive switching photos',async({page})=>{
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full',{timeout:20000});
  await page.locator('#rail-tab-process').click();
  const methods=page.locator('[data-section="simulation-methods"]');
  await methods.getByRole('button',{name:'Film and scan algorithms',exact:true}).click();
  await methods.getByRole('button',{name:'Hanatos 2025'}).click();
  await page.getByRole('menuitem',{name:'Mallett 2019'}).click();
  await expect(methods.getByRole('button',{name:'CIE xy'})).toBeDisabled();
  await methods.getByRole('switch',{name:'Scanner black point'}).click();
  const diff=page.locator('[data-section="enlarger-diffusion"]');
  await diff.getByRole('button',{name:'Enlarger diffusion',exact:true}).click();
  await diff.getByRole('switch',{name:'Enable diffusion'}).click();
  const original=await editor(page);
  expect(original.params.spectralMethod).toBe('mallett2019');
  await page.locator('.thumb').nth(1).click();
  await expect.poll(async ()=>(await editor(page)).selection).not.toBe(original.selection);
  await page.locator('.thumb').first().click();
  await expect.poll(async ()=>(await editor(page)).params).toEqual(original.params);
});

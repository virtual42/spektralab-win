import {expect,test} from '@playwright/test';

test('one cross-folder open restores the exact group and its active photo after restart',async({page})=>{
  await page.goto('/'); await page.getByTestId('recent-button').waitFor();
  await page.evaluate(()=>{(window as unknown as {__spkOpenPaths:(paths:string[])=>void}).__spkOpenPaths(['/one/b.NEF','/two/a.ARW','/three/c.NEF']);});
  await expect(page.locator('.thumb')).toHaveCount(3);
  await page.locator('.thumb').nth(1).click();
  await expect(page.getByTestId('status')).toContainText('a.ARW');
  await page.reload();await expect(page.locator('.thumb')).toHaveCount(0);
  await page.getByTestId('recent-button').click();
  await page.getByTestId('recent-menu').getByRole('menuitem',{name:/b.NEF.*3/}).click();
  await expect(page.locator('.thumb .thumb-name')).toHaveText(['b.NEF','a.ARW','c.NEF']);
  await expect(page.locator('.thumb.open')).toHaveAttribute('title','a.ARW');
});

test('editor selection creates actual light table prints and a portable saved layout',async({page})=>{
  await page.goto('/?open=');await expect(page.getByTestId('tier-badge')).toHaveText('full',{timeout:20000});
  await page.locator('.thumb').nth(1).click({modifiers:['Control']});
  await page.getByRole('button',{name:/^(Light Table|观片台)$/i}).click();
  await expect(page.getByTestId('table-from-selection')).toContainText('2');
  await page.getByTestId('table-from-selection').click();
  const stage=page.locator('.light-table-stage > svg:first-child');
  await expect(stage.locator('image')).toHaveCount(2,{timeout:20000});
  expect(await stage.locator('image').first().evaluate(e=>e.getAttribute('href'))).toMatch(/^blob:/);
  await page.getByRole('button',{name:/^(Save layout|保存版式)$/i}).click();
  await page.reload(); await page.getByRole('button',{name:/^(Light Table|观片台)$/i}).click();
  const select=page.locator('.light-table-page .library-toolbar select').first();
  await expect(select.locator('option')).toHaveCount(2);
  await select.selectOption({index:1});await expect(stage.locator('image')).toHaveCount(2,{timeout:20000});
});

test('crop guide shortcuts are display preferences and the fine angle step is one tenth',async({page})=>{
  await page.goto('/?open=');await expect(page.getByTestId('tier-badge')).toHaveText('full',{timeout:20000});
  await page.locator('#rail-tab-crop').click();
  await page.getByTestId('crop-aspect').click();await page.getByRole('menuitem',{name:'18:9'}).click();
  await page.getByTestId('crop-aspect-guide').click();await page.getByRole('menuitem',{name:/Golden spiral/i}).click();
  const guides=page.getByTestId('crop-guides');await expect(guides).toHaveAttribute('data-guide','spiral');
  await page.keyboard.press('Shift+o');await expect(guides).toHaveAttribute('data-corner','1');
  await page.keyboard.press('o');await expect(guides).toHaveAttribute('data-guide','none');
  const straighten=page.getByTestId('straighten');
  await straighten.locator('input').fill('3.1');await straighten.locator('input').press('Enter');
  await straighten.getByRole('button',{name:/\+0\.1/}).click();await expect(straighten.locator('input')).toHaveValue('+3.2°');
  await page.keyboard.press('Control+z');await expect(straighten.locator('input')).toHaveValue('+3.1°');
});

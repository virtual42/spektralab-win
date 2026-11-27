import { expect, test } from '@playwright/test';

test('batch loading defaults to balanced, persists, and only low usage pauses background refinement', async ({page}) => {
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.keyboard.press('Control+,');
  const dialog = page.getByTestId('settings');
  await dialog.getByRole('button', {name:'Performance', exact:true}).click();
  const choice = dialog.getByTestId('batch-loading').getByRole('button');
  await expect(choice).toHaveText('Balanced');
  await choice.click(); await page.getByRole('menuitem', {name:/Low usage/}).click();
  await page.reload();
  await expect(page.getByTestId('tier-badge')).toHaveText('full');
  await page.keyboard.press('Control+,');
  await expect(choice).toHaveText('Low usage');
  const paused = () => page.evaluate(() =>
    (window as unknown as {__spk:{sessionStore:{getState():{backgroundRefinementPaused:boolean}}}}).__spk.sessionStore.getState().backgroundRefinementPaused);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(paused).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(paused).toBe(false);
  await choice.click(); await page.getByRole('menuitem', {name:/Full speed/}).click();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(paused).toBe(false);
});

test('settings distinguish browser-only capability gaps and never check updates on opening', async ({ page }) => {
  let updateRequests = 0;
  await page.route('https://api.github.com/**', async (route) => { updateRequests++; await route.abort(); });
  await page.goto('/?open=');
  await expect(page.getByTestId('tier-badge')).toHaveText('full', { timeout: 25_000 });
  await page.keyboard.press('Control+,');
  const dialog = page.getByTestId('settings');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Check for Windows updates' })).toBeDisabled();
  expect(updateRequests).toBe(0);
  await dialog.getByRole('button', { name: 'Performance', exact: true }).click();
  await expect(dialog.getByTestId('memory-ledger')).toBeVisible();
  await expect(dialog.getByText('Available in the desktop application.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(dialog.getByText('Available in the desktop application.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Diagnostics', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Copy diagnostics' })).toBeVisible();
  await expect(dialog.getByText('Off by default.', { exact: false })).toBeVisible();
  expect(updateRequests).toBe(0);
});

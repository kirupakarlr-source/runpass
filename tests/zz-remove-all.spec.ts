import { test, expect } from '@playwright/test';

// Runs last: removes EVERY participant of the test data, at once.
test('remove all participants at once (type REMOVE to confirm)', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('Marina-Run-2026'); // changed by z-share-link.spec.ts
  await page.getByRole('button', { name: 'Sign in' }).click();
  const rows = page.getByTestId('participant-row');
  await expect(rows.first()).toBeVisible();
  const total = (await (await page.request.get('/api/admin/participants')).json()).length;
  expect(total).toBeGreaterThan(5);

  await page.getByTestId('select-all').click();
  await expect(page.getByTestId('selection-count')).toHaveText(`${total} selected`);
  page.once('dialog', (d) => { expect(d.message()).toContain(`Remove ALL ${total}`); d.accept('nope'); });
  await page.getByTestId('bulk-remove').click();
  await expect(rows).toHaveCount(total); // wrong word → nothing removed

  page.once('dialog', (d) => d.accept('REMOVE'));
  await page.getByTestId('bulk-remove').click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByText('No registrations yet')).toBeVisible();
  expect(await (await page.request.get('/api/admin/participants')).json()).toEqual([]);
});

test('remove all duplicate entries at once (type REMOVE)', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('Marina-Run-2026');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /^Duplicates/ }).click();
  const total = (await (await page.request.get('/api/admin/duplicates')).json()).length;
  expect(total).toBeGreaterThan(1);
  await page.getByTestId('dup-select-all').click();
  page.once('dialog', (d) => { expect(d.message()).toContain(`Remove ALL ${total} duplicate entries`); d.accept('REMOVE'); });
  await page.getByTestId('bulk-remove').click();
  await expect(page.getByText('No duplicate attempts')).toBeVisible();
  expect(await (await page.request.get('/api/admin/duplicates')).json()).toEqual([]);
});

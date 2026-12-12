import { test, expect } from '@playwright/test';

const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

test.skip(!email || !password, 'Set E2E_EMAIL and E2E_PASSWORD to run the authenticated journey (credentials are never stored in the repo).');

test('FR-02 / FR-03 / ISO 6.1 functional suitability: login, create a task, see it on the board, delete it', async ({ page }) => {
  const title = `E2E task ${Date.now()}`;
  await page.goto('/login');
  await page.locator('#email').fill(email!);
  await page.locator('#password').fill(password!);
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/\/(dashboard|onboarding|[^/]+\/dashboard)/, { timeout: 30_000 });
  await expect(page).toHaveURL(/\/[^/]+\/dashboard/);
  const slug = new URL(page.url()).pathname.split('/')[1];

  await page.goto(`/${slug}/tasks?view=board`);
  await page.getByRole('button', { name: /new task|add task|create task|\+/i }).first().click();
  await page.getByRole('dialog').getByRole('textbox').first().fill(title);
  await page.getByRole('dialog').getByRole('button', { name: /create|save|add/i }).last().click();
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 });

  await page.getByText(title).first().click();
  await page.getByRole('button', { name: /delete/i }).first().click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: /delete|confirm/i });
  if (await confirm.count()) await confirm.last().click();
  await expect(page.getByText(title)).toHaveCount(0, { timeout: 15_000 });
});

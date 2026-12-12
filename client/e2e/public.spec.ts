import { test, expect } from '@playwright/test';

test.describe('public surface', () => {
  test('FR-01 / ISO 6.4 usability: landing page loads', async ({ page }) => {
    const res = await page.goto('/');
    expect(res?.status()).toBe(200);
    await expect(page.locator('h1').first()).toBeVisible();
  });

  test('FR-01 / ISO 6.4 usability: login form renders', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.locator('button[type=submit]')).toBeVisible();
  });

  test('FR-01 / ISO 6.6 security: wrong password shows an error and stays on /login', async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill(`nobody-${Date.now()}@example.com`);
    await page.locator('#password').fill('Wrong-Password-123!');
    await page.locator('button[type=submit]').click();
    await expect(page.getByRole('alert').or(page.locator('[class*=red]').first())).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('FR-01 / ISO 6.4 usability: /quality renders and live status is OK within 15 s', async ({ page }) => {
    await page.goto('/quality');
    await expect(page.getByRole('heading', { name: /Quality/ }).first()).toBeVisible();
    const live = page.locator('#live');
    await expect(live).toContainText('API status', { timeout: 15_000 });
    await expect(live.getByText('OK', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });

  test('FR-01 / ISO 6.6 security: /.env is not served (404)', async ({ request }) => {
    const res = await request.get('/.env', { maxRedirects: 0 });
    expect(res.status()).toBe(404);
  });

  test('FR-01 / ISO 6.6 security headers are present', async ({ request }) => {
    const res = await request.get('/');
    const h = res.headers();
    expect(h['content-security-policy'], 'Content-Security-Policy').toBeTruthy();
    expect(h['strict-transport-security'], 'Strict-Transport-Security').toBeTruthy();
    expect(h['x-frame-options'], 'X-Frame-Options').toBeTruthy();
    expect(h['x-content-type-options'], 'X-Content-Type-Options').toBe('nosniff');
    expect(h['referrer-policy'], 'Referrer-Policy').toBeTruthy();
  });
});

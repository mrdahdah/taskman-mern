import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PAGES = ['/', '/login', '/signup', '/quality'];
const repoRoot = path.resolve(process.cwd(), '..');
const summary: Record<string, { violations: number; serious: number; critical: number; rules: string[] }> = {};

// Merge into any previous run so a partial re-run does not drop other pages.
const readJson = (f: string) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

test.describe('accessibility (axe wcag2a, wcag2aa, wcag21aa)', () => {
  for (const url of PAGES) {
    test(`ISO 6.4 usability / interaction capability: no serious or critical axe violations on ${url}`, async ({ page }) => {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      const serious = results.violations.filter(v => v.impact === 'serious');
      const critical = results.violations.filter(v => v.impact === 'critical');
      summary[url] = {
        violations: results.violations.length,
        serious: serious.length,
        critical: critical.length,
        rules: results.violations.map(v => `${v.id} (${v.impact}, ${v.nodes.length} nodes)`),
      };
      const reports = path.join(repoRoot, 'tests/reports');
      fs.mkdirSync(reports, { recursive: true });
      const a11y = { ...readJson(path.join(reports, 'a11y.json')), [url]: summary[url] };
      fs.writeFileSync(path.join(reports, 'a11y.json'), JSON.stringify(a11y, null, 2));
      const q = path.join(repoRoot, 'scripts/quality/a11y.json');
      fs.mkdirSync(path.dirname(q), { recursive: true });
      fs.writeFileSync(q, JSON.stringify({ ...readJson(q), [url]: { score: null, violations: results.violations.length } }, null, 2));
      expect(serious.length + critical.length, summary[url].rules.join('; ')).toBe(0);
    });
  }
});

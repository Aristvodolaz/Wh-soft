// Captures the main screens at three sizes and two themes, and records errors.
// Requires playwright-core in <repo>/.tools/playwright (see docs/development/STARTUP_COMMANDS.md).
// Demo credentials are the synthetic ones from backend seed.ts; override with DEMO_EMAIL / DEMO_PASSWORD.
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.resolve(__dirname, '..', '..', '..', '.tools', 'playwright', 'node_modules', 'playwright-core'));

const root = path.resolve(__dirname, '..', '..', '..');
const out = path.join(root, 'artifacts', 'local-verification');
const chromeExe = process.env.CHROME_PATH || 'C:/Users/G15/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';
const WEB = 'http://localhost:3000';
const LANDING = 'http://localhost:3001';
const API = 'http://localhost:3030';
const creds = { slug: 'blueprint-log', email: process.env.DEMO_EMAIL || 'dmytro.admin@blueprint.com', password: process.env.DEMO_PASSWORD || 'Password123!' };
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, tablet: { width: 768, height: 1024 }, smartphone: { width: 375, height: 812 } };
const THEMES = ['light', 'dark'];
const ROUTES = ['dashboard', 'inventory/products', 'inventory', 'receiving', 'orders', 'tasks', 'settings'];

const slug = (s) => s.replace(/\//g, '_');

(async () => {
  const browser = await chromium.launch({ executablePath: chromeExe, headless: true });
  const report = { generatedAt: new Date().toISOString(), screens: [], login: [], landing: [] };

  for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
    for (const theme of THEMES) {
      const dir = path.join(out, `${vpName}-${theme}`);
      fs.mkdirSync(dir, { recursive: true });
      const ctx = await browser.newContext({ viewport: vp, colorScheme: theme });
      await ctx.addInitScript((t) => localStorage.setItem('wms-theme', JSON.stringify({ state: { theme: t }, version: 0 })), theme);
      const page = await ctx.newPage();
      const errors = [];
      const failed = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
      page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
      page.on('response', (r) => { if (r.url().startsWith(API) && r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });

      // Login screen (public)
      await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
      await page.screenshot({ path: path.join(dir, 'login.png'), fullPage: true });
      report.login.push({ viewport: vpName, theme, errors: [...errors] });
      errors.length = 0;

      // Sign in once per context
      await page.getByPlaceholder('company-slug').fill(creds.slug);
      await page.getByPlaceholder('user@company.com').fill(creds.email);
      await page.getByPlaceholder('••••••••').fill(creds.password);
      await page.getByRole('button', { name: 'Войти' }).click();
      await page.waitForURL('**/dashboard', { timeout: 20000 });

      for (const route of ROUTES) {
        errors.length = 0; failed.length = 0;
        await page.goto(`${WEB}/${route}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(800);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        await page.screenshot({ path: path.join(dir, `${slug(route)}.png`), fullPage: true });
        report.screens.push({ viewport: vpName, theme, route, horizontalOverflowPx: overflow, consoleErrors: [...errors], failedApi: [...failed] });
      }
      await ctx.close();
    }
  }

  // Landing page (public), both themes at the three sizes
  for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
    for (const theme of THEMES) {
      const dir = path.join(out, `${vpName}-${theme}`);
      fs.mkdirSync(dir, { recursive: true });
      const ctx = await browser.newContext({ viewport: vp, colorScheme: theme });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
      await page.goto(LANDING, { waitUntil: 'networkidle' });
      await page.screenshot({ path: path.join(dir, 'landing.png'), fullPage: true });
      report.landing.push({ viewport: vpName, theme, errors });
      await ctx.close();
    }
  }

  await browser.close();
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2));
  const bad = report.screens.filter((s) => s.consoleErrors.length || s.failedApi.length || s.horizontalOverflowPx > 0);
  console.log(`screens=${report.screens.length} withIssues=${bad.length} login=${report.login.length} landing=${report.landing.length}`);
  for (const s of bad) console.log(`${s.viewport}/${s.theme}/${s.route}: overflow=${s.horizontalOverflowPx} errors=${s.consoleErrors.length} api=${s.failedApi.join(' | ')}`);
})().catch((e) => { console.error('VERIFY_FAILED', e.message); process.exit(1); });

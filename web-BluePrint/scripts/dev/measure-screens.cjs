// Times the main screens of a running PRODUCTION build in a real browser. Target: 1.5 s per screen.
//   PLAYWRIGHT=<path to playwright-core> WEB_URL=http://127.0.0.1:3140 MEASURE_TENANT=<slug> MEASURE_EMAIL=… MEASURE_PASSWORD=… MEASURE_WAREHOUSE=… node scripts/dev/measure-screens.cjs
// "Ready" = from the start of a full page load until a heading is shown and no skeleton, spinner or API request
// is left for 300 ms (the wait itself is not counted). "cold" = empty browser cache, "warm" = files cached.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core')

const { WEB_URL, MEASURE_TENANT, MEASURE_EMAIL, MEASURE_PASSWORD, MEASURE_WAREHOUSE, REPEATS = '5' } = process.env
const SCREENS = ['/dashboard', '/orders', '/tasks', '/inventory', '/inventory/products', '/inventory/movements',
  `/warehouses/${MEASURE_WAREHOUSE}`, '/employees', '/employees/workload', '/analytics', '/analytics/reports', '/receiving']
const TARGET = 1500

/** Runs in the page before its own scripts. */
function watch() {
  let open = 0
  const send = window.fetch
  window.fetch = (...a) => { open++; return send(...a).finally(() => { open-- }) }
  const xhr = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...a) { open++; this.addEventListener('loadend', () => { open-- }); return xhr.apply(this, a) }
  const visible = (el) => el.getClientRects().length > 0
  let since = 0
  const tick = () => {
    const now = performance.now()
    const busy = open > 0 || ![...document.querySelectorAll('h1,h2')].some(visible) ||
      [...document.querySelectorAll('.animate-pulse,.animate-spin,[aria-busy="true"]')].some(visible)
    if (busy) since = 0
    else since ||= now
    if (since && now - since > 300) window.__ready = since
    else requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

;(async () => {
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: true }) // the policy blocks waitForFunction
  const page = await context.newPage()
  await page.goto(`${WEB_URL}/login`)
  await page.getByPlaceholder('company-slug').fill(MEASURE_TENANT)
  await page.getByPlaceholder('user@company.com').fill(MEASURE_EMAIL)
  await page.getByPlaceholder('••••••••').fill(MEASURE_PASSWORD)
  await page.getByRole('button', { name: 'Войти' }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })
  await page.waitForTimeout(1000)
  await context.addInitScript(watch)
  const cdp = await context.newCDPSession(page)
  const visit = async (path) => {
    const failed = []
    const onResponse = (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`) }
    page.on('response', onResponse)
    await page.goto(WEB_URL + path, { waitUntil: 'commit' })
    const ms = await page.waitForFunction(() => window.__ready, null, { timeout: 8000 }).then((h) => h.jsonValue(), () => NaN)
    page.off('response', onResponse)
    if (new URL(page.url()).pathname !== path) failed.push(`moved to ${new URL(page.url()).pathname}`)
    return { ms: Math.round(ms), failed }
  }
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
  let slow = 0
  console.log('screen'.padEnd(26), 'cold median/max'.padEnd(18), 'warm median/max'.padEnd(18), 'problems')
  for (const path of SCREENS) {
    const problems = new Set()
    const run = async (cold) => {
      const out = []
      for (let i = 0; i < Number(REPEATS); i++) {
        if (cold) await cdp.send('Network.clearBrowserCache')
        const { ms, failed } = await visit(path)
        out.push(ms)
        failed.forEach((f) => problems.add(f))
      }
      return out
    }
    const cold = await run(true)
    const warm = await run(false)
    if (!(Math.max(...cold, ...warm) <= TARGET) || problems.size) slow++
    console.log(path.replace(MEASURE_WAREHOUSE, ':id').padEnd(26), `${median(cold)}/${Math.max(...cold)}`.padEnd(18), `${median(warm)}/${Math.max(...warm)}`.padEnd(18), [...problems].join('; '))
  }
  await browser.close()
  console.log(slow ? `${slow} screen(s) over ${TARGET} ms or with problems` : `All screens within ${TARGET} ms`)
  process.exitCode = slow ? 1 : 0
})().catch((e) => { console.error(e); process.exit(1) })

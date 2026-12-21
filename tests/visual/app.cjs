const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { checkSource, referenceThemes, checkFirstPaint, checkTheme, checkChart } = require('./tokens.cjs')

const DIST = path.resolve(__dirname, '../../dist')
const OUT = path.resolve(__dirname, '../../test-results/app-visual')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0]
      let filePath = path.join(DIST, urlPath === '/' ? 'index.html' : urlPath)
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST, 'index.html')
      }
      const ext = path.extname(filePath).toLowerCase()
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function main() {
  checkSource()
  fs.mkdirSync(OUT, { recursive: true })
  const { server, url } = await serve()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const errors = []

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
    context.setDefaultTimeout(6000)
    const reference = await referenceThemes(context)
    await checkFirstPaint(context, url, OUT)
    const page = await context.newPage()
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(url, { waitUntil: 'networkidle' })
    await page.locator('.app').waitFor()
    await checkTheme(page, 'dark', reference)

    const shot = async (name) => {
      await page.waitForTimeout(180)
      await page.screenshot({ path: path.join(OUT, `${name}.png`) })
    }

    const toggle = page.getByRole('button', { name: '切换主题' })
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 900 })
      for (const theme of ['dark', 'light']) {
        await page.mouse.move(0, 0)
        await checkTheme(page, theme, reference)
        await shot(`work-${theme}-${width}`)
        await toggle.click()
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('header .chg').click()
    await shot('work-inspector-dark-1440')
    await page.locator('header .chg').click()

    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    await shot('board-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: /收件箱/ }).click()
    await shot('inbox-dark-1440')

    await page.locator('button.quota').click()
    await shot('usage-cost-dark-1440')
    await page.getByRole('tab', { name: 'token' }).click()
    for (const theme of ['dark', 'light']) {
      await page.mouse.move(0, 0)
      await shot(`usage-token-${theme}-1440`)
      await checkChart(page, theme)
      await toggle.click()
    }
    await page.locator('#v-usage').getByRole('tab', { name: '限制' }).click()
    await shot('usage-limits-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '笔记' }).click()
    await shot('notes-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '自动化' }).click()
    await shot('auto-dark-1440')

    await page.locator('button[aria-label="设置"]').click()
    await shot('settings-dark-1440')
    await page.getByRole('tab', { name: '外观' }).click()
    assert.equal(await page.getByText('背景纹理').count(), 0)
    await page.getByRole('radio', { name: '跟随系统' }).click()
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForFunction(t => document.documentElement.dataset.theme === t, colorScheme)
      assert.equal(await page.evaluate(() => localStorage.getItem('sonnet-theme')), 'system')
    }

    // Review view
    await page.locator('.sess').first().click()
    await page.getByRole('button', { name: /审阅/ }).first().click()
    await shot('review-dark-1440')

    await toggle.click()
    await page.locator('.sess').first().click()
    await checkTheme(page, 'light', reference)
    await page.setViewportSize({ width: 1100, height: 900 })
    await toggle.click()
    await checkTheme(page, 'dark', reference)
    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    await shot('board-dark-1100')

    await context.close()
    console.log(`Captured screenshots in ${OUT}`)
    if (errors.length) {
      console.error('Console/Page errors:')
      for (const e of errors) console.error(' -', e)
      process.exitCode = 1
    }
  } finally {
    await browser.close()
    server.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

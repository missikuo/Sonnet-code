const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright')

const DIST = path.resolve(__dirname, '../../dist')
const OUT = path.resolve(__dirname, '../../test-results/app-visual')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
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
  fs.mkdirSync(OUT, { recursive: true })
  const { server, url } = await serve()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const errors = []

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })

    await page.goto(url, { waitUntil: 'networkidle' })
    await page.waitForTimeout(300)

    const shot = async (name) => {
      await page.waitForTimeout(180)
      await page.screenshot({ path: path.join(OUT, `${name}.png`) })
    }

    // Dark 1440 views
    await shot('work-dark-1440')
    await page.locator('header .chg').click()
    await shot('work-inspector-dark-1440')
    await page.locator('header .chg').click()

    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    await shot('board-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: /收件箱/ }).click()
    await shot('inbox-dark-1440')

    await page.locator('button.quota').click()
    await shot('usage-cost-dark-1440')
    await page.locator('#v-usage').getByRole('tab', { name: '限制' }).click()
    await shot('usage-limits-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '笔记' }).click()
    await shot('notes-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '自动化' }).click()
    await shot('auto-dark-1440')

    await page.locator('button[aria-label="设置"]').click()
    await shot('settings-dark-1440')

    // Review view
    await page.locator('.sess').first().click()
    await page.getByRole('button', { name: /审阅/ }).first().click()
    await shot('review-dark-1440')

    // Light 1440 work & usage
    await page.locator('button[aria-label="切换主题"]').click()
    await page.locator('.sess').first().click()
    await shot('work-light-1440')

    // Narrow 1100 dark
    await page.locator('button[aria-label="切换主题"]').click()
    await page.setViewportSize({ width: 1099, height: 800 })
    await shot('work-dark-1099')
    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    await shot('board-dark-1099')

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

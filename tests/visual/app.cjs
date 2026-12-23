const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { checkSource, referenceThemes, checkFirstPaint, checkTheme, checkChart } = require('./tokens.cjs')

const DIST = path.resolve(__dirname, '../../dist')
const OUT = path.resolve(__dirname, '../../test-results/app-visual')
const LAYOUT_OUT = path.resolve(__dirname, '../../test-results/ui-layout')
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

async function checkLayout(page, width) {
  const result = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    }
    const overflow = (sel) =>
      [...document.querySelectorAll(sel)].map((el) => ({
        sel,
        text: (el.textContent || '').trim().slice(0, 24),
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
        height: el.getBoundingClientRect().height,
      }))
    const sideStyle = getComputedStyle(document.querySelector('#side'))
    const qaStyle = getComputedStyle(document.querySelector('.side .field.qa'))
    const actNavStyle = getComputedStyle(document.querySelector('.nav button.act') || document.querySelector('.nav button'))
    return {
      header: rect('header'),
      side: rect('#side'),
      status: rect('#status'),
      sideRadius: sideStyle.borderRadius,
      qaRadius: qaStyle.borderRadius,
      navRadius: actNavStyle.borderRadius,
      wHeadCount: document.querySelectorAll('#w-head').length,
      quotaCount: document.querySelectorAll('.side .quota').length,
      summaryBtnCount: [...document.querySelectorAll('header button')].filter((b) =>
        (b.textContent || '').includes('从摘要新建'),
      ).length,
      hactsCount: document.querySelectorAll('header .hacts button').length,
      acctText: (document.querySelector('.sfoot-bar .acct-me')?.textContent || '').trim(),
      acctTruncated: (() => {
        const span = document.querySelector('.sfoot-bar .acct-me > span:last-child')
        return span ? span.scrollWidth > span.clientWidth + 1 : false
      })(),
      statusText: (document.querySelector('#status')?.textContent || '').trim(),
      dcard: rect('#dcard'),
      dcardCards: document.querySelectorAll('#dcard .t3card').length,
      navOverflow: overflow('.nav button'),
      sessOverflow: overflow('.sess'),
      sbhOverflow: overflow('.sbh'),
      footOverflow: overflow('.sfoot-bar'),
      hdrOverflow: overflow('header .tools'),
      navHeights: [...document.querySelectorAll('.nav button')].map((el) => el.getBoundingClientRect().height),
      sessHeights: [...document.querySelectorAll('.sess')].map((el) => el.getBoundingClientRect().height),
      navCntCount: document.querySelectorAll('.nav .cnt').length,
      qaHeight: document.querySelector('.side .field.qa')?.getBoundingClientRect().height,
      sbhHeight: document.querySelector('.sbh')?.getBoundingClientRect().height,
      footHeight: document.querySelector('.sfoot-bar')?.getBoundingClientRect().height,
    }
  })

  assert.deepEqual(result.side, { x: 8, y: 8, width: 256, height: 884, right: 264, bottom: 892 })
  assert.deepEqual(result.header, { x: 264, y: 0, width: width - 264, height: 48, right: width, bottom: 48 })
  assert.equal(result.status.height, 30)
  assert.equal(result.sideRadius, '16px')
  assert.equal(result.qaRadius, '999px')
  assert.equal(result.navRadius, '999px')
  assert.equal(result.wHeadCount, 0, '对话内大标题应已移除')
  assert.equal(result.quotaCount, 0, '侧栏底部额度条应已移除')
  assert.equal(result.summaryBtnCount, 0, '本轮不放置从摘要新建按钮')
  assert.equal(result.hactsCount, 3, '标题栏右侧应有详情、代码分栏、更多三个会话操作')
  assert.match(result.acctText, /^(Codex|Antigravity|Pi)$/, '账号胶囊只显示品牌名')
  assert.equal(result.acctTruncated, false, `账号胶囊不应截断: ${result.acctText}`)
  assert.match(result.statusText, /UTF-8 · LF/)
  assert.match(result.statusText, /上下文 \d+%/)
  assert.equal(result.sbhHeight, 56)
  assert.equal(result.qaHeight, 38)
  assert.equal(result.footHeight, 56)
  assert.ok(result.navHeights.every((h) => h === 36), `导航行高应为 36: ${result.navHeights}`)
  assert.ok(result.sessHeights.every((h) => h === 36), `会话行高应为 36: ${result.sessHeights}`)
  assert.ok(result.navCntCount >= 3, '收件箱、笔记、自动化非零计数应右对齐显示')
  for (const list of [result.navOverflow, result.sessOverflow, result.sbhOverflow, result.footOverflow, result.hdrOverflow]) {
    for (const item of list) {
      assert.ok(item.scrollW <= item.clientW + 1, `${width}px ${item.sel} 水平溢出: ${item.scrollW} > ${item.clientW} (${item.text})`)
    }
  }
  if (width >= 1280) {
    assert.equal(result.dcard.width, 264)
    assert.equal(result.dcard.x, width - 292)
    assert.ok(result.dcardCards >= 3, '详情应使用分组卡片')
  } else {
    assert.equal(result.dcard.width, 0, '1100px 下详情默认应隐藏')
  }
}

async function main() {
  checkSource()
  fs.mkdirSync(OUT, { recursive: true })
  fs.mkdirSync(LAYOUT_OUT, { recursive: true })
  const { server, url } = await serve()
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'msedge', headless: true })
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
    const protoPage = await context.newPage()
    await protoPage.route(/^https?:/, (route) => route.abort())
    await protoPage.emulateMedia({ reducedMotion: 'reduce' })
    await protoPage.goto(pathToFileURL(path.resolve(__dirname, '../../design/prototype.html')).href)

    await page.goto(url, { waitUntil: 'networkidle' })
    await page.locator('.app').waitFor()
    await checkTheme(page, 'dark', reference)

    const shot = async (name) => {
      await page.waitForTimeout(180)
      await page.screenshot({ path: path.join(OUT, `${name}.png`) })
    }

    const setThemeMode = async (theme, verifySurface = true) => {
      const btn = page.locator(`.thseg button[aria-label="${theme === 'light' ? '浅色' : '深色'}"]`)
      await btn.click()
      if (verifySurface) {
        await checkTheme(page, theme, reference)
      } else {
        await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme)
      }
    }

    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 900 })
      await protoPage.setViewportSize({ width, height: 900 })
      for (const theme of ['dark', 'light']) {
        await page.mouse.move(0, 0)
        await setThemeMode(theme)
        await checkLayout(page, width)
        await shot(`work-${theme}-${width}`)
        await page.screenshot({ path: path.join(LAYOUT_OUT, `app-${theme}-${width}.png`) })
        await protoPage.evaluate(async (t) => {
          window.setTheme(t)
          await document.fonts.ready
        }, theme)
        await protoPage.waitForTimeout(120)
        await protoPage.screenshot({ path: path.join(LAYOUT_OUT, `proto-${theme}-${width}.png`) })
      }
    }

    // 1100px details expand/collapse must NOT occlude messages
    await page.setViewportSize({ width: 1100, height: 900 })
    await setThemeMode('dark')
    await page.locator('header .hacts button[aria-label="会话详情"]').click()
    await page.locator('#dcard').waitFor({ state: 'visible' })
    const noOverlap = await page.evaluate(() => {
      const thread = document.querySelector('#w-thread').getBoundingClientRect()
      const user = document.querySelector('#w-thread .user').getBoundingClientRect()
      const dcard = document.querySelector('#dcard').getBoundingClientRect()
      return { threadRight: thread.right, userRight: user.right, dcardLeft: dcard.left, dcardWidth: dcard.width }
    })
    assert.equal(noOverlap.dcardWidth, 264)
    assert.ok(noOverlap.threadRight <= noOverlap.dcardLeft + 1, `1100px 详情遮挡了对话: ${JSON.stringify(noOverlap)}`)
    assert.ok(noOverlap.userRight <= noOverlap.dcardLeft + 1, `1100px 详情遮挡了用户气泡: ${JSON.stringify(noOverlap)}`)
    await page.waitForTimeout(160)
    await page.screenshot({ path: path.join(LAYOUT_OUT, 'app-dark-1100-details.png') })
    await page.locator('header .hacts button[aria-label="会话详情"]').click()
    assert.equal(await page.locator('#dcard').isVisible(), false, '再次点击详情应能收起')

    // 1100px worst-case long labels check (no overflow or wrap)
    await page.evaluate(() => {
      const ws = document.querySelector('.sbh .n > span:not(.ws-mark)')
      if (ws) ws.textContent = 'super-long-workspace-directory-name-without-spaces'
      const tt = document.querySelector('.sess .tt')
      if (tt) tt.textContent = '非常非常长的会话标题在窄窗口下必须单行省略不能换行也不能溢出'
      const ac = document.querySelector('.sfoot-bar .acct-me > span:last-child')
      if (ac) ac.textContent = 'Antigravity'
    })
    await checkLayout(page, 1100)
    await page.goto(url, { waitUntil: 'networkidle' })
    await page.locator('.app').waitFor()
    await setThemeMode('dark')

    // Narrow 1099px rail screenshot
    await page.setViewportSize({ width: 1099, height: 900 })
    await page.waitForTimeout(160)
    await page.screenshot({ path: path.join(LAYOUT_OUT, 'app-dark-1099.png') })

    await page.setViewportSize({ width: 1440, height: 900 })
    // Collapse & expand sidebar + QA capsule & Ctrl K
    await page.locator('#side button[aria-label="收起侧边栏"]').click()
    assert.equal(await page.locator('#side').isVisible(), false)
    assert.equal((await page.locator('header').boundingBox()).x, 0)
    await page.locator('header .sbopen').click()
    assert.equal((await page.locator('#side').boundingBox()).x, 8)
    await page.locator('.side .field.qa').click()
    await page.locator('.pal.show').waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+k')
    await page.locator('.pal.show').waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')

    // Session actions and status context ring hidden on v-new & other views
    await page.keyboard.press('Control+n')
    await page.locator('#v-new').waitFor({ state: 'visible' })
    assert.equal(await page.locator('header .hacts').count(), 0)
    assert.equal(await page.locator('#status').getByText(/上下文/).count(), 0)
    await page.locator('.sess', { hasText: '优化侧栏与会话详情布局' }).click()
    assert.equal(await page.locator('header .hacts button').count(), 3)

    // Sidebar filter & Ctrl 1-9 visible order (collapsed 已沉淀 excludes settled items)
    const visibleTitles = await page.locator('#slist .sess .tt').allTextContents()
    assert.ok(visibleTitles.length >= 2)
    await page.keyboard.press('Control+2')
    assert.equal(await page.locator('header .crumb b').textContent(), visibleTitles[1])
    await page.keyboard.press('Control+1')
    assert.equal(await page.locator('header .crumb b').textContent(), visibleTitles[0])
    await page.locator('#szone .sz-head').click()
    await page.locator('#szone.open').waitFor()
    await page.locator('#szone .sess', { hasText: '优化侧栏与会话详情布局' }).click()

    await page.locator('header .chg').click()
    await shot('work-inspector-dark-1440')
    await page.locator('header .chg').click()

    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    assert.equal(await page.locator('header .hacts').count(), 0)
    await shot('board-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: /收件箱/ }).click()
    await shot('inbox-dark-1440')

    await page.locator('.sfoot-bar .acct-me').click()
    await shot('usage-overview-dark-1440')
    const usage = page.locator('#v-usage')
    assert.deepEqual(await usage.getByRole('tab').allTextContents(), ['24h', '7d', '30d', '90d', '使用量', '限制'])
    assert.doesNotMatch(await usage.innerText(), /费用|美元|成本|USD|\$\d/)
    await usage.getByRole('tab', { name: '使用量' }).click()
    assert.match(await usage.innerText(), /其中缓存写入 [\d.]+.*部分记录/)
    assert.match(await usage.innerText(), /其中推理 [\d.]+.*部分记录/)
    for (const theme of ['dark', 'light']) {
      await page.mouse.move(0, 0)
      await setThemeMode(theme, false)
      await shot(`usage-token-${theme}-1440`)
      await checkChart(page, theme)
    }
    await setThemeMode('dark', false)
    await page.locator('#v-usage').getByRole('tab', { name: '限制' }).click()
    await shot('usage-limits-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '笔记' }).click()
    await shot('notes-dark-1440')

    await page.locator('nav.nav').getByRole('button', { name: '自动化' }).click()
    await shot('auto-dark-1440')

    await page.locator('.sfoot-bar button[aria-label="设置"]').click()
    await shot('settings-dark-1440')
    assert.equal(await page.locator('.set-dialog [role="tab"]').count(), 7)
    await page.getByRole('tab', { name: '外观' }).click()
    assert.equal(await page.getByText('背景纹理').count(), 0)
    await page.getByRole('radio', { name: '跟随系统' }).click()
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForFunction(t => document.documentElement.dataset.theme === t, colorScheme)
      assert.equal(await page.evaluate(() => localStorage.getItem('sonnet-theme')), 'system')
    }

    // Review view (open settled session from expanded 已沉淀 drawer)
    await page.locator('#szone .sess', { hasText: '优化侧栏与会话详情布局' }).click()
    await page.getByRole('button', { name: /审阅/ }).first().click()
    await shot('review-dark-1440')

    await setThemeMode('light', false)
    await page.locator('#szone .sess', { hasText: '优化侧栏与会话详情布局' }).click()
    await checkTheme(page, 'light', reference)
    await page.setViewportSize({ width: 1100, height: 900 })
    await setThemeMode('dark')
    await page.locator('nav.nav').getByRole('button', { name: '并行看板' }).click()
    await shot('board-dark-1100')

    await context.close()
    console.log(`Captured screenshots in ${OUT} and ${LAYOUT_OUT}`)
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

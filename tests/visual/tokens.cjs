const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '../..')
const canvas = { light: 'rgb(239, 234, 224)', dark: 'rgb(20, 19, 17)' }

function checkSource() {
  const source = path.join(root, 'src')
  const files = fs.readdirSync(source, { recursive: true })
    .filter(file => /\.(?:css|tsx?)$/.test(file))
    .filter(file => !['styles/tokens.css', 'styles/tokens.ts', 'ipc/generated.ts'].includes(file.replaceAll('\\', '/')))
    .map(file => path.join(source, file))
  const errors = []
  for (const file of [...files, path.join(root, 'index.html')]) {
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [
      /#[\da-f]{3,4}(?:[\da-f]{3,4})?\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color-mix)\(|\btransparent\b/i,
      /(?:color|background|fill|stroke)\s*[:=]\s*['"]?(?:black|white|red|blue|green)\b/i,
      /(?:border(?:-\w+)*-radius|box-shadow|text-shadow|borderRadius|boxShadow|textShadow)\s*:\s*['"]?(?:-?\d|inset\b)/,
      /(?:\d*\.)?\d+(?:ms|s)\b/,
      /\b(?:setTimeout|setInterval)\([^;\n]*,\s*[\d_]+\s*\)/,
      /(?:^|[;{\s])(?:gap|row-gap|column-gap|(?:padding|margin)(?:-[a-z-]+)?)\s*:[^;{}]*?\b[1-9]\d*px\b/,
      /\b(?:gap|rowGap|columnGap|(?:margin|padding)(?:Top|Bottom|Left|Right|Inline|Block)?)\s*:\s*-?[1-9]\d*\b/,
    ]
    for (const line of text.split('\n')) {
      if (line.trimStart().startsWith('//')) continue
      for (const rule of rules) {
        const match = line.match(rule)
        if (match) errors.push(`${path.relative(root, file)}: ${match[0]}`)
      }
    }
  }
  assert.deepEqual(errors, [], '自有 UI 存在未使用令牌的样式或时长')
}

function readTheme() {
  const style = getComputedStyle(document.documentElement)
  const probe = document.createElement('div')
  document.body.append(probe)
  const values = {}
  for (const name of style) {
    if (!name.startsWith('--') || ['--vf', '--vo', '--u-codex'].includes(name)) continue
    const raw = style.getPropertyValue(name).trim()
    if (CSS.supports('color', raw)) {
      probe.style.color = raw
      values[name] = getComputedStyle(probe).color
    } else if (name === '--popsh') {
      probe.style.boxShadow = raw
      values[name] = getComputedStyle(probe).boxShadow
    } else {
      values[name] = raw.replace(/[\s'"]/g, '').replace(/\b0\./g, '.')
    }
  }
  probe.remove()
  return values
}

async function referenceThemes(context) {
  const page = await context.newPage()
  try {
    await page.route(/^https?:/, route => route.abort())
    await page.goto(pathToFileURL(path.join(root, 'design/prototype.html')).href)
    const reference = {}
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => window.setTheme(value), theme)
      reference[theme] = await page.evaluate(readTheme)
      assert.ok(Object.keys(reference[theme]).length >= 60)
    }
    return reference
  } finally {
    await page.close()
  }
}

async function checkTheme(page, theme, reference) {
  await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme)
  const actual = await page.evaluate(readTheme)
  for (const [key, value] of Object.entries(reference[theme])) {
    assert.equal(actual[key], value, `${theme} ${key}`)
  }
  const surface = await page.evaluate(() => {
    const app = document.querySelector('.app')
    const dots = getComputedStyle(app, '::before')
    return [getComputedStyle(app).backgroundColor, dots.backgroundSize, dots.backgroundImage,
      document.querySelectorAll('video, #bgv').length, getComputedStyle(document.querySelector('.composer')).borderRadius]
  })
  assert.equal(surface[0], canvas[theme])
  assert.equal(surface[1], '10px 10px')
  assert.match(surface[2], /^radial-gradient/)
  assert.equal(surface[3], 0)
  assert.equal(surface[4], '14px')
}

async function checkFirstPaint(context, url, out) {
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  const cdp = await context.newCDPSession(page)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.themeFrames = []
    function record() {
      const el = document.documentElement
      if (el?.dataset.theme && document.body) {
        window.themeFrames.push([el.dataset.theme, getComputedStyle(el).backgroundColor])
      }
      if (window.themeFrames.length < 90) requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
  })
  for (const [cache, os, expected] of [[null, 'light', 'light'], ['light', 'dark', 'light'], ['dark', 'light', 'dark'], ['system', 'dark', 'dark']]) {
    if (cache) await page.evaluate(mode => localStorage.setItem('sonnet-theme', mode), cache)
    await page.emulateMedia({ colorScheme: os })
    // Hold React until the document has painted the preloaded theme on its own.
    let release
    const gate = new Promise(resolve => { release = resolve })
    await page.route('**/*.js', async route => { await gate; await route.continue() })
    try {
      await page.goto(url, { waitUntil: 'commit' })
      await page.waitForFunction(() => window.themeFrames?.length >= 3)
      assert.equal(await page.locator('#root > *').count(), 0)
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(out, `boot-${cache || 'system'}-${os}.png`), data, 'base64')
    } finally {
      release()
    }
    await page.locator('.app').waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const frames = await page.evaluate(() => window.themeFrames)
    assert.deepEqual([...new Set(frames.map(frame => frame.join('/')))], [`${expected}/${canvas[expected]}`])
    await page.unroute('**/*.js')
  }
  await page.evaluate(() => localStorage.removeItem('sonnet-theme'))
  assert.deepEqual(errors, [])
  await page.close()
}

async function checkChart(page, theme) {
  const { lines, dots } = await page.evaluate(() => ({
    lines: [...document.querySelectorAll('.uchart path.uln')].map(el => getComputedStyle(el).stroke),
    dots: [...document.querySelectorAll('.up1 .ud')].map(el => getComputedStyle(el).backgroundColor),
  }))
  const palette = theme === 'light'
    ? ['rgb(58, 55, 50)', 'rgb(62, 83, 181)', 'rgb(16, 105, 79)', 'rgb(170, 69, 32)']
    : ['rgb(207, 202, 193)', 'rgb(157, 174, 255)', 'rgb(96, 179, 148)', 'rgb(244, 154, 115)']
  assert.deepEqual(lines, palette, `${theme} 图表应使用已确认的合计线和三家配色`)
  assert.equal(new Set(lines).size, 4, `${theme} 合计和三个提供方应有四种颜色`)
  assert.deepEqual(dots.toSorted(), lines.slice(1).toSorted())
  const bucket = page.locator('.usage-bucket-hit').first()
  await bucket.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('.usage-bucket-hit').nth(1).evaluate(el => document.activeElement === el), true)
  await page.locator('.usage-utip').waitFor({ state: 'visible' })
  await page.keyboard.press('Tab')
}

module.exports = { checkSource, referenceThemes, checkFirstPaint, checkTheme, checkChart }

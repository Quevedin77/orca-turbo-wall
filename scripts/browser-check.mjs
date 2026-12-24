// Draws the panel in a headless Chromium with a stand-in for Orca's bridge and checks what a
// person would notice: nothing injected, clicks that reach Orca, focus that stays put.
// It never talks to the app. Screenshots go to .orca/shots/browser (git-ignored) unless
// `--out <dir>` says otherwise.
//
//   npm run test:browser
//   npm run test:browser -- --out review/browser
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { readFile, mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const outFlag = process.argv.indexOf('--out')
const OUT = outFlag > 0 ? process.argv[outFlag + 1] : '.orca/shots/browser'

/** Playwright's own browser if it is installed; else any Chromium it downloaded before. */
async function launch() {
  try {
    return await chromium.launch({ headless: true })
  } catch (first) {
    const cache =
      process.env.PLAYWRIGHT_BROWSERS_PATH ??
      (process.platform === 'darwin'
        ? path.join(homedir(), 'Library/Caches/ms-playwright')
        : process.platform === 'win32'
          ? path.join(process.env.LOCALAPPDATA ?? homedir(), 'ms-playwright')
          : path.join(homedir(), '.cache/ms-playwright'))
    const names = new Set(['Google Chrome for Testing', 'Chromium', 'chrome', 'chrome.exe', 'headless_shell', 'chrome-headless-shell'])
    const found = []
    const walk = async (dir, depth) => {
      if (depth > 6) return
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(full, depth + 1)
        else if (names.has(entry.name)) found.push(full)
      }
    }
    await walk(cache, 0)
    if (!found.length) throw new Error(`No Chromium to run the panel in. Install one with: npx playwright install chromium\n(${first.message.split('\n')[0]})`)
    return chromium.launch({ executablePath: found.sort().at(-1), headless: true })
  }
}

const bundle = async (entry, extra = {}) =>
  (await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', logLevel: 'error', ...extra })).outputFiles[0].text
const app = await bundle('panel/app.ts')
const fixtures = await bundle('src/fixtures.ts', { globalName: 'fixtures' })
const html = (await readFile('panel/index.html', 'utf8')).replace(/<script[\s\S]*?<\/script>/g, '')

const browser = await launch()
const passed = []

/** A fresh panel. `setup` runs in the page before the panel starts, to change what the bridge answers. */
async function panel(setup) {
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } })
  page.errors = []
  page.on('pageerror', (e) => page.errors.push(String(e)))
  await page.setContent(html)
  await page.addScriptTag({ content: fixtures })
  await page.evaluate(() => {
    const w = window
    Object.assign(w, { data: w.fixtures.sampleSnapshot(Date.now()), stored: null, saved: {}, events: {}, sent: [], urls: [], openOK: true, snapshots: 0, hold: null })
    w.orca = {
      plugin: {
        request: async (name, input) => {
          if (name === 'snapshot') {
            w.snapshots++
            if (w.hold) await w.hold
            return w.data
          }
          // As Orca: a request that carries `undefined` is refused.
          if (Object.values(input).some((v) => v === undefined)) throw new Error('Invalid input at ["input"]')
          w.sent.push({ name, input })
          return { ok: w.openOK }
        }
      },
      storage: { get: async () => w.stored, set: async (key, value) => void (w.saved[key] = value), onDidChange: () => {} },
      on: (name, fn) => void (w.events[name] = fn),
      host: { call: async () => null },
      shell: { openExternal: async (url) => void w.urls.push(url) }
    }
  })
  if (setup) await page.evaluate(setup)
  await page.addScriptTag({ content: app })
  await page.waitForSelector('[data-row]')
  return page
}
const refreshed = async (page) => {
  await page.evaluate(() => window.events['agent.status.changed']())
  await page.waitForTimeout(600)
}
const check = async (name, run) => {
  const page = await run()
  if (page) {
    assert.deepEqual(page.errors, [], `${name}: the panel threw`)
    await page.close()
  }
  passed.push(name)
}
const HOSTILE = '<img src=x onerror="window.injected=true">'

try {
  await mkdir(OUT, { recursive: true })

  await check('hostile text and numbers are drawn as text', async () => {
    const page = await panel(() => {
      const hostile = '<img src=x onerror="window.injected=true">'
      window.data.waiting[1].title = hostile
      window.data.worktrees[0].pr.number = hostile
      window.data.worktrees[0].pr.passed = hostile
      window.data.remoteErrors = [hostile]
      window.data.warnings = [hostile]
      window.data.enrichmentError = hostile
    })
    for (const tab of ['overview', 'sessions', 'worktrees', 'prs']) {
      await page.locator(`[data-tab="${tab}"]`).click()
      assert.equal(await page.locator('#app img').count(), 0, tab)
    }
    assert.equal(await page.evaluate(() => window.injected), undefined)
    return page
  })

  await check('a PR state Orca never sends does not break a tab', async () => {
    const page = await panel(() => void (window.data.worktrees[0].pr.state = 'constructor'))
    for (const tab of ['worktrees', 'prs']) {
      await page.locator(`[data-tab="${tab}"]`).click()
      assert.equal(await page.locator('[role=tab][aria-selected=true]').getAttribute('data-tab'), tab)
    }
    return page
  })

  await check('a session is marked seen only when Orca opened it', async () => {
    const page = await panel(() => void (window.openOK = false))
    assert.equal(await page.locator('button button').count(), 0, 'no button inside a button')
    const done = page.locator('.item[data-row]').nth(1)
    await done.click()
    await page.waitForTimeout(100)
    assert.deepEqual(await page.evaluate(() => window.saved), {})
    assert.match(await page.locator('.alert').first().innerText(), /Could not open/)
    await page.evaluate(() => void (window.openOK = true))
    await done.click()
    await page.waitForTimeout(100)
    assert.equal(Object.keys(await page.evaluate(() => window.saved['seen-v2'])).length, 1)
    return page
  })

  await check('worktree and PR rows open their worktree', async () => {
    const page = await panel()
    await page.locator('[data-tab="worktrees"]').click()
    await page.locator('[data-ws]').first().click()
    await page.locator('[data-tab="prs"]').click()
    await page.locator('[data-ws]').first().click()
    await page.waitForTimeout(100)
    const sent = await page.evaluate(() => window.sent)
    assert.equal(sent.length, 2)
    for (const { name, input } of sent) assert.deepEqual([name, typeof input.workspaceId, input.terminalId], ['open', 'string', null])
    assert.equal(await page.locator('.alert').count(), 0)
    return page
  })

  await check("a session's PR link is its own button, drawn inside the session's row", async () => {
    const page = await panel()
    const link = page.locator('button[data-pr]').first()
    await link.focus()
    await page.keyboard.press('Enter')
    assert.equal((await page.evaluate(() => window.urls)).length, 1)
    assert.deepEqual(await page.evaluate(() => window.sent), [], 'the PR link does not open the session too')
    for (const tab of ['overview', 'sessions']) {
      await page.locator(`[data-tab="${tab}"]`).click()
      const outside = await page.evaluate(() =>
        [...document.querySelectorAll('.pr-line')].filter((pr) => {
          const row = pr.previousElementSibling.getBoundingClientRect()
          const box = pr.getBoundingClientRect()
          return !(box.top >= row.top && box.bottom <= row.bottom && box.left >= row.left && box.right <= row.right)
        }).length
      )
      assert.equal(outside, 0, `${tab}: a PR link sits outside its row`)
    }
    return page
  })

  await check('a refresh keeps keyboard focus on the same row, in the same place', async () => {
    const page = await panel()
    for (const selector of ['.item[data-row]', '.node[data-row]', 'button[data-pr]', '[data-tab="prs"]']) {
      await page.locator(selector).first().focus()
      const where = () =>
        page.evaluate(() => {
          const el = document.activeElement
          return [el.className.split(' ')[0], !!el.closest('.chart'), el.getAttribute('data-row') ?? el.getAttribute('data-pr') ?? el.getAttribute('data-tab')]
        })
      const before = await where()
      await refreshed(page)
      assert.deepEqual(await where(), before, selector)
    }
    return page
  })

  await check('seen marks survive a round where a source was down, and are tidied on a full one', async () => {
    const page = await panel(() => {
      const w = window
      w.stored = { '["gone","term_x","done",1]': true }
      w.data.incomplete = true
    })
    await page.waitForTimeout(200)
    assert.deepEqual(await page.evaluate(() => window.saved), {})
    await page.evaluate(() => void (window.data.incomplete = false))
    await refreshed(page)
    assert.deepEqual(await page.evaluate(() => window.saved['seen-v2']), {})
    return page
  })

  await check("a paired server's finished session remains unread when navigation is unavailable", async () => {
    const page = await panel(() => {
      const done = window.data.waiting.find((a) => a.state === 'done')
      Object.assign(done, { host: 'colima', workspaceId: `remote:env-1:${done.workspaceId}`, terminalId: null })
    })
    await page.locator('[data-tab="sessions"]').click()
    await page.locator('.item[data-row]', { hasText: 'COLIMA' }).click()
    await page.waitForTimeout(100)
    assert.deepEqual(await page.evaluate(() => window.sent), [])
    assert.equal(Object.keys(await page.evaluate(() => window.saved['seen-v2'] ?? {})).length, 0)
    assert.equal(await page.locator('details .item[data-row]').count(), 0)
    return page
  })

  await check('many warnings take four lines, not the whole panel', async () => {
    const page = await panel(() => {
      window.data.remoteErrors = ['broken: unreachable', 'slow: no answer in 3 s; showing data from 2\u00a0min ago']
      window.data.warnings = Array.from({ length: 8 }, (_, i) => `Bot ${i}: offline`)
    })
    const lines = await page.locator('.alert').allInnerTexts()
    assert.equal(lines.length, 4)
    assert.equal(lines[0], 'Paired server broken: unreachable')
    assert.match(lines[3], /7 more warnings/)
    await page.screenshot({ path: path.join(OUT, 'warnings.png') })
    return page
  })

  await check('a change that arrives during a refresh is followed by another refresh', async () => {
    const page = await panel()
    const before = await page.evaluate(() => window.snapshots)
    await page.evaluate(() => {
      window.hold = new Promise((resolve) => (window.release = resolve))
      window.events['agent.status.changed']()
    })
    await page.waitForTimeout(600)
    await page.evaluate(() => {
      window.events['agent.status.changed']()
    })
    await page.waitForTimeout(600)
    await page.evaluate(() => {
      window.hold = null
      window.release()
    })
    await page.waitForTimeout(300)
    assert.equal((await page.evaluate(() => window.snapshots)) - before, 2)
    return page
  })

  await check('screenshots', async () => {
    const page = await panel()
    await page.screenshot({ path: path.join(OUT, 'overview.png'), fullPage: true })
    for (const tab of ['sessions', 'worktrees', 'prs']) {
      await page.locator(`[data-tab="${tab}"]`).click()
      await page.screenshot({ path: path.join(OUT, `${tab}.png`), fullPage: true })
    }
    return page
  })

  console.log(`PASS (${passed.length} checks, stand-in bridge, not Orca itself):\n${passed.map((p) => `  - ${p}`).join('\n')}\nScreenshots in ${OUT}`)
} finally {
  await browser.close()
}

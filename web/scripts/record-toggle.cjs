// Records the week/day toggle on a phone and a desktop against a server in
// demo mode (MELON_DEMO=1). Throwaway: only used to make a video for PR #118.
//
//   BASE_URL=http://127.0.0.1:8080 OUT=videos node web/scripts/record-toggle.cjs
const { chromium } = require('playwright')
const fs = require('node:fs')
const path = require('node:path')

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8080'
const OUT = path.resolve(process.env.OUT || 'videos')
const pause = (page, ms = 1400) => page.waitForTimeout(ms)

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const info = await (await fetch(`${BASE}/api/app/session`)).json()
  if (!info.data.demo) throw new Error('The server is not in demo mode; refusing to record.')
  const browser = await chromium.launch()

  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]]) {
    for (const theme of ['light', 'dark']) {
      console.log(`${name}, ${theme}`)
      const dir = path.join(OUT, `${name}-${theme}`)
      const context = await browser.newContext({
        viewport, colorScheme: theme, locale: 'nl-NL', timezoneId: 'Europe/Amsterdam', hasTouch: name === 'phone',
        serviceWorkers: 'block', recordVideo: { dir, size: viewport },
      })
      await context.addInitScript(() => {
        localStorage.setItem('melon.lang', 'nl')
        // Wave off the PIN prompt, and draw a dot where each tap or click lands so the video shows it.
        new MutationObserver(() => {
          for (const d of document.querySelectorAll('[role="dialog"]:not([data-closed])')) {
            if (!/Maak een pincode|Create a PIN/.test(d.querySelector('h2')?.textContent ?? '')) continue
            for (const b of d.querySelectorAll('button')) if (b.textContent === 'Later') b.click()
          }
        }).observe(document, { childList: true, subtree: true })
        addEventListener('pointerdown', (e) => {
          const dot = document.createElement('div')
          dot.style.cssText = `position:fixed;left:${e.clientX - 22}px;top:${e.clientY - 22}px;width:44px;height:44px;border-radius:50%;background:rgba(236,72,153,.45);border:3px solid rgb(236,72,153);pointer-events:none;z-index:2147483647;transition:opacity .6s,transform .6s`
          document.documentElement.append(dot)
          requestAnimationFrame(() => requestAnimationFrame(() => { dot.style.opacity = '0'; dot.style.transform = 'scale(1.6)' }))
          setTimeout(() => dot.remove(), 800)
        }, true)
      })
      const page = await context.newPage()
      await page.goto(BASE)
      await page.getByRole('button', { name: 'Bekijk de demo' }).click()
      await page.locator('[data-status]:visible').first().waitFor()
      await page.waitForLoadState('networkidle')
      await pause(page, 1800)

      const view = (v) => page.locator(`[data-view="${v}"] [data-status]:visible`).first().waitFor()
      if (name === 'phone') {
        // Day to week with the round button, a day header back to that day, and the button again.
        for (let i = 0; i < 2; i++) {
          await page.getByRole('button', { name: 'Week bekijken' }).click()
          await view('week')
          await pause(page, 2200)
          if (i === 0) {
            await page.getByRole('button', { name: /openen$/ }).nth(2).click()
          } else {
            await page.getByRole('button', { name: 'Dag bekijken' }).click()
          }
          await view('day')
          await pause(page, 1800)
        }
      } else {
        // Week to day and back with the Dag/Week switch, then a day header opens that day.
        await page.getByRole('button', { name: 'Dag', exact: true }).click()
        await view('day')
        await pause(page, 1800)
        await page.getByRole('button', { name: 'Week', exact: true }).click()
        await view('week')
        await pause(page, 1800)
        await page.getByRole('button', { name: /openen$/ }).nth(2).click()
        await view('day')
        await pause(page, 1800)
        await page.getByRole('button', { name: 'Week', exact: true }).click()
        await view('week')
        await pause(page, 1800)
      }
      const video = page.video()
      await context.close()
      fs.renameSync(await video.path(), path.join(OUT, `toggle-${name}-${theme}.webm`))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  await browser.close()
}

main().catch((e) => { console.error(e); process.exit(1) })

// Takes screenshots of Melon's main screens against a server running in demo
// mode (MELON_DEMO=1). Only generated demo data is used, never a real account.
//
//   BASE_URL=http://127.0.0.1:8080 OUT=screenshots node web/scripts/screenshots.cjs
const { chromium } = require('playwright')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8080'
const OUT = path.resolve(process.env.OUT || 'screenshots')
const SCALE = Number(process.env.SCALE || 2)
const phone = { width: 390, height: 844 }
const desktop = { width: 1280, height: 800 }

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch()
  const problems = []

  // After the schedule loads, a profile without a PIN is asked to choose one.
  // Flows that are about something else wave it off with "Later" as soon as
  // it shows (see session()).
  const pinPrompt = (page) => page.getByRole('dialog', { name: /Maak een pincode|Create a PIN/ })

  // Demo profiles are never asked for a PIN. Flows about the PIN prompt put
  // the accounts on a made-up real school in the session answer instead.
  // context.route also sees what a service worker fetches.
  async function realSchool(context) {
    await context.route('**/api/app/session', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const res = await route.fetch()
      const body = await res.json()
      for (const a of body.data?.accounts ?? []) a.school = 'voorbeeld'
      await route.fulfill({ response: res, json: body })
    })
  }

  // Service workers are blocked unless a flow is about them: page.route() cannot
  // see requests that a service worker answers, and many flows rely on it.
  async function session({ viewport, theme, lang = 'nl', keepPinPrompt = false, serviceWorkers = 'block' }) {
    const context = await browser.newContext({ serviceWorkers, viewport, deviceScaleFactor: SCALE, colorScheme: theme, locale: 'nl-NL', timezoneId: 'Europe/Amsterdam', hasTouch: viewport.width < 600 })
    await context.addInitScript(([l]) => localStorage.setItem('melon.lang', l), [lang])
    if (!keepPinPrompt) {
      await context.addInitScript(() => {
        new MutationObserver(() => {
          for (const d of document.querySelectorAll('[role="dialog"]:not([data-closed])')) {
            if (!/Maak een pincode|Create a PIN/.test(d.querySelector('h2')?.textContent ?? '')) continue
            for (const b of d.querySelectorAll('button')) if (b.textContent === 'Later') b.click()
          }
        }).observe(document, { childList: true, subtree: true })
      })
    }
    const page = await context.newPage()
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    page.on('console', (m) => {
      // The API reference probes for eval(); Melon's CSP rightly refuses it and the page works without.
      // The offline flows break the connection on purpose.
      if (m.type() === 'error' && !/script-src|Content Security Policy|ERR_INTERNET_DISCONNECTED|ERR_FAILED|status of (502|503)/.test(m.text())) problems.push(`console: ${m.text()}`)
    })
    const shot = async (name) => {
      await page.waitForLoadState('networkidle')
      if (!keepPinPrompt) await pinPrompt(page).waitFor({ state: 'detached' })
      await page.waitForTimeout(350) // let transitions settle
      await page.screenshot({ path: path.join(OUT, `${name}.png`) })
      console.log(`  ${name}.png`)
    }
    return { context, page, shot }
  }

  // Refuse to run against anything but a demo server.
  const info = await (await fetch(`${BASE}/api/app/session`)).json()
  if (!info.data.demo) throw new Error('The server is not in demo mode; refusing to take screenshots.')

  for (const theme of ['light', 'dark']) {
    console.log(`phone, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Koppelen' }).waitFor()
    await shot(`01-welcome-${theme}`)

    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await shot(`02-schedule-${theme}`)

    await page.locator('[data-status="changed"]:visible, [data-status="cancelled"]:visible').first().click()
    await page.locator('[data-slot="drawer-popup"]').waitFor()
    await shot(`03-lesson-${theme}`)
    // The lesson's link, the same one the calendar feed has on every event.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.locator('[data-slot="drawer-popup"]').getByRole('button', { name: 'Link naar deze les kopiëren' }).click()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    if (!/\/\?account=acc_\w+&day=\d{4}-\d{2}-\d{2}&lesson=\d+$/.test(copied)) throw new Error(`unexpected lesson link: ${copied}`)
    await page.getByText('Link gekopieerd').waitFor()
    await shot(`03-lesson-link-copied-${theme}`)
    await page.keyboard.press('Escape')
    await page.locator('[data-slot="drawer-popup"]').waitFor({ state: 'detached' })

    // Homework on a lesson that drops out: written with the editor's buttons,
    // shown on the lesson, and listed in the homework menu to move along.
    for (const d of await page.locator('nav [data-day]').all()) {
      await d.click()
      if (await page.locator('[data-status="cancelled"]:visible').count()) break
    }
    await page.locator('[data-status="cancelled"]:visible').first().click()
    const drawer = page.locator('[data-slot="drawer-popup"]')
    await drawer.waitFor()
    await drawer.getByRole('button', { name: 'Huiswerk toevoegen' }).click()
    const box = drawer.getByRole('textbox', { name: 'Huiswerk toevoegen' })
    await box.fill('Maak opgaven 12 t/m 18\nLeer de woordjes van hoofdstuk 4')
    await box.press('ControlOrMeta+a')
    await drawer.getByRole('button', { name: 'Takenlijst' }).click()
    await box.press('ControlOrMeta+End')
    await box.press('Enter')
    await box.press('Enter')
    await box.pressSequentially('Inleveren via ')
    await drawer.getByRole('button', { name: 'Link', exact: true }).click()
    await box.pressSequentially('de ELO')
    await box.press('End')
    await box.press('ArrowLeft')
    await box.pressSequentially('elo.example.nl')
    await shot(`23-homework-editor-${theme}`)
    await drawer.locator('section[aria-labelledby="homework-title"]').getByRole('button', { name: 'Opslaan' }).click()
    await drawer.locator('li[data-task] [role="checkbox"]').first().click()
    await drawer.locator('li[data-task="done"]').waitFor()
    await shot(`24-homework-lesson-${theme}`)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Huiswerk', exact: true }).click()
    await page.getByRole('heading', { name: 'Zonder les' }).waitFor()
    await shot(`25-homework-menu-${theme}`)
    await page.getByRole('button', { name: 'Naar volgende les' }).click()
    await page.getByRole('heading', { name: 'Komt nog' }).waitFor()
    await page.getByRole('heading', { name: 'Zonder les' }).waitFor({ state: 'detached' })
    await shot(`26-homework-moved-${theme}`)
    await page.locator('[data-slot="drawer-popup"]').locator('li button').first().click()
    await page.locator('[data-slot="drawer-popup"]').waitFor({ state: 'detached' })
    await page.getByRole('img', { name: 'Huiswerk' }).locator('visible=true').first().waitFor()
    await shot(`27-homework-on-lesson-${theme}`)

    // A week plan link for the subject, shown on each of its lessons that week.
    await page.locator('[data-status]:visible').filter({ has: page.getByRole('img', { name: 'Huiswerk' }) }).first().click()
    await drawer.waitFor()
    await drawer.getByRole('button', { name: 'Weekplanning toevoegen' }).click()
    await drawer.getByRole('textbox', { name: /Weekplanning/ }).fill('https://jfc.itslearning.com/plans/courses/32813/plan/413396')
    await drawer.locator('form').filter({ has: page.locator('#week-plan') }).getByRole('button', { name: 'Opslaan' }).click()
    await drawer.getByRole('link', { name: /Weekplanning week/ }).waitFor()
    await shot(`28-week-plan-${theme}`)
    const planned = (await drawer.getByRole('heading').first().innerText()).toLowerCase()
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Search: the button grows into a bar that reads plain questions, typos and all.
    await page.getByRole('button', { name: 'Zoeken', exact: true }).click()
    const search = page.getByRole('combobox', { name: 'Zoeken' })
    await search.fill(`volgnde les ${planned}`)
    await page.locator('#schedule-search-results [role="option"]').first().waitFor()
    await shot(`30-search-next-${theme}`)
    await search.press('Enter')
    await search.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Zoeken', exact: true }).click()
    await search.fill(`weekplanning ${planned}`)
    await page.locator('#schedule-search-results [role="option"]', { hasText: 'Weekplanning' }).first().waitFor()
    await shot(`31-search-week-plan-${theme}`)
    await search.press('Escape')
    await search.waitFor({ state: 'detached' })

    // The calendar feed links every lesson to Melon: that link opens it, even in another week.
    const target = await page.evaluate(async () => {
      const session = (await (await fetch('/api/app/session')).json()).data
      const account = session.accounts.find((a) => a.role === 'student').id
      const next = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
      const sched = (await (await fetch(`/api/v1/accounts/${account}/schedule?from=${next}&to=${next}`)).json()).data
      const l = sched.lessons.find((x) => x.status !== 'cancelled') ?? sched.lessons[0]
      return l && { account, day: l.date, lesson: l.instance, title: l.title }
    })
    if (target) {
      await page.goto(`${BASE}/?account=${target.account}&day=${target.day}&lesson=${target.lesson}`)
      await drawer.waitFor()
      await drawer.getByRole('heading', { name: target.title }).waitFor()
      await page.waitForURL(`${BASE}/`)
      await shot(`29-lesson-link-${theme}`)
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'detached' })
    }

    // An open keuze-uur (demo: Wednesday's last period) lists what you can choose
    // from, read-only, and says that choosing happens in Zermelo.
    const choice = await page.evaluate(async () => {
      const session = (await (await fetch('/api/app/session')).json()).data
      const account = session.accounts.find((a) => a.role === 'student').id
      const monday = new Date(Date.now() + 7 * 86400000)
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
      const wed = new Date(monday.getTime() + 2 * 86400000).toISOString().slice(0, 10)
      const sched = (await (await fetch(`/api/v1/accounts/${account}/schedule?from=${wed}&to=${wed}`)).json()).data
      const l = sched.lessons.find((x) => x.type === 'choice' && x.options?.length)
      return l && { account, day: l.date, lesson: l.instance }
    })
    if (!choice) throw new Error('the demo schedule has no open choice slot')
    await page.goto(`${BASE}/?account=${choice.account}&day=${choice.day}&lesson=${choice.lesson}`)
    await drawer.waitFor()
    await drawer.getByRole('heading', { name: 'Keuzeles, nog kiezen' }).waitFor()
    await drawer.getByText('Je kunt kiezen uit').waitFor()
    await drawer.getByText('Kiezen doe je in Zermelo.').scrollIntoViewIfNeeded()
    await page.waitForURL(`${BASE}/`)
    await shot(`32-choice-options-${theme}`)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await page.locator('[data-slot="drawer-popup"]').waitFor({ state: 'detached' })

    await page.getByRole('button', { name: 'Wissel van account' }).click()
    await page.getByRole('menuitem', { name: /Noor Bakker/ }).waitFor()
    await shot(`04-accounts-${theme}`)
    await page.getByRole('menuitem', { name: /Noor Bakker/ }).click()
    // A teacher sees which class comes on each card, not their own name.
    await page.locator('[data-lesson]:visible').first().waitFor()
    await shot(`30-teacher-day-${theme}`)
    // A teacher names a class from a lesson; the cards then show that name.
    await page.locator('[data-lesson]:visible').first().click()
    await page.getByLabel('Naam van deze klas').first().fill('TA3B')
    await shot(`31-group-name-${theme}`)
    await page.getByLabel('Naam van deze klas').first().press('Enter')
    await page.getByText('Opgeslagen').first().waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[data-slot="drawer-popup"]').waitFor({ state: 'detached' })

    await page.getByRole('searchbox').fill('van')
    await page.getByRole('option').first().waitFor()
    await shot(`05-search-${theme}`)
    await page.getByRole('option', { name: /Daan van den Berg/ }).click()
    await page.getByText('Rooster van Daan van den Berg').waitFor()
    await shot(`06-student-view-${theme}`)

    await page.getByRole('link', { name: 'Instellingen' }).click()
    await page.getByRole('heading', { name: 'Instellingen' }).waitFor()
    await shot(`07-settings-accounts-${theme}`)
    await page.getByRole('tab', { name: 'Namen' }).click()
    await shot(`08-settings-names-${theme}`)
    // Everyone can share the names of students and teachers by pasting a list.
    await page.getByRole('tab', { name: 'Samen' }).click()
    await page.getByRole('button', { name: 'Namen toevoegen' }).click()
    await page.getByLabel('Lijst').fill('Anna Jansen <20001@school.nl>, Dana Smit <20005@school.nl>, Bas Visser <bv@school.nl>')
    await shot(`08-settings-together-${theme}`)
    await page.getByRole('button', { name: 'Toevoegen', exact: true }).click()
    // The second theme runs on the same data, so only the wording is stable.
    await page.getByText(/toegevoegd, \d+ stonden er al/).waitFor()
    await page.getByRole('tab', { name: 'Koppelingen' }).click()
    // Notifications through ntfy. CI points Melon at an ntfy server that is not
    // there, which is fine: nothing is sent until the poller finds news.
    const notify = page.getByRole('switch', { name: 'Meldingen sturen' })
    if ((await notify.getAttribute('aria-checked')) !== 'true') await notify.click()
    await page.getByRole('link', { name: 'Openen in ntfy' }).waitFor()
    const next = page.getByRole('switch', { name: /Volgende les/ })
    if ((await next.getAttribute('aria-checked')) !== 'true') await next.click()
    await next.and(page.locator('[aria-checked="true"]:not([data-disabled])')).waitFor()
    await page.getByText('Meldingen op je telefoon').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    // The "added" toast from the Samen tab covers the card's title until it fades.
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })
    await shot(`09-settings-notifications-${theme}`)
    await page.getByText('Waarover?').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await shot(`09-settings-notification-kinds-${theme}`)
    const calendar = page.getByRole('switch', { name: 'Rooster delen met mijn agenda' })
    await calendar.click()
    await page.getByRole('link', { name: 'Toevoegen aan agenda' }).waitFor()
    await calendar.scrollIntoViewIfNeeded()
    await shot(`09-settings-connections-${theme}`)

    // OAuth consent, with a client registered just for this screenshot.
    const client = await (await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json()
    await page.goto(`${BASE}/oauth/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&state=demo&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`)
    await page.getByRole('button', { name: 'Toestaan' }).waitFor()
    await page.getByRole('checkbox').first().click()
    await shot(`10-consent-${theme}`)

    // An account: set a PIN, sign out, and sign back in with number + PIN.
    // This also proves the whole round trip works in a real browser.
    await page.goto(`${BASE}/settings`)
    await page.getByRole('button', { name: 'Pincode instellen' }).click()
    await page.locator('#new-pin').fill('4821')
    await shot(`13-set-pin-${theme}`)
    await page.getByRole('button', { name: 'Opslaan' }).click()
    await page.getByRole('button', { name: 'Uitloggen' }).waitFor()
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })
    await shot(`14-settings-signed-in-${theme}`)
    await page.getByRole('button', { name: 'Uitloggen' }).click()
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Uitloggen' }).click()
    await page.getByRole('button', { name: /Al een Melon-account/ }).click()
    await page.getByLabel('Gebruikersnummer').fill('100001')
    await page.getByLabel('Pincode').fill('4821')
    await shot(`15-sign-in-${theme}`)
    await page.getByRole('button', { name: 'Inloggen', exact: true }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await context.close()
  }

  // A teacher whose Zermelo token cannot list people gets a code field instead
  // of name search. The demo teacher can list people, so the session answer is
  // rewritten in the browser to show that variant.
  for (const theme of ['light', 'dark']) {
    console.log(`teacher without name search, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.route('**/api/app/session', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      for (const a of body.data?.accounts ?? []) if (a.role === 'employee') a.canViewOthers = false
      await route.fulfill({ response: res, json: body })
    })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByRole('button', { name: 'Wissel van account' }).click()
    await page.getByRole('menuitem', { name: /Noor Bakker/ }).click()
    const field = page.getByLabel('Zoek op naam of code (123456, abc)')
    await field.waitFor()
    // A name finds the person among the people who use Melon at the school.
    await field.fill('van')
    await page.getByRole('option').first().waitFor()
    await shot(`16-teacher-name-lookup-${theme}`)
    await field.fill('123456')
    await shot(`16-teacher-code-lookup-${theme}`)
    await context.close()
  }

  // Someone new links their school: the schedule loads behind a blur and asks
  // for a PIN, with the "Gekoppeld" toast still on top. "Later" puts it off
  // until the next visit (see realSchool()).
  for (const theme of ['light', 'dark']) {
    console.log(`pin prompt, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme, keepPinPrompt: true })
    await realSchool(context)
    await page.goto(BASE)
    await page.locator('#school').fill('demo')
    await page.locator('#secret').fill('123456789012')
    await page.getByRole('button', { name: 'Koppelen' }).click()
    const prompt = pinPrompt(page)
    await prompt.waitFor()
    await page.getByText(/^Gekoppeld:/).waitFor()
    await shot(`40-pin-prompt-${theme}`)
    await prompt.getByRole('button', { name: 'Later' }).click()
    await prompt.waitFor({ state: 'detached' })
    await page.reload()
    await prompt.waitFor()
    await prompt.getByLabel('Pincode').fill('4821')
    await prompt.getByRole('button', { name: 'Opslaan' }).click()
    await prompt.waitFor({ state: 'detached' })
    await page.getByText(/^Pincode opgeslagen/).waitFor()
    await shot(`41-pin-saved-${theme}`)
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.waitForTimeout(500)
    if (await prompt.isVisible()) throw new Error('asked for a PIN again after setting one')
    await context.close()
  }

  // A parent: linking gives one account per child, which can each get a nickname.
  for (const theme of ['light', 'dark']) {
    console.log(`parent, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.goto(BASE)
    await page.locator('#school').fill('demo')
    await page.locator('#secret').fill('ouder')
    await page.getByRole('button', { name: 'Koppelen' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    // Look a week ahead, then switch child: the day stays where it was.
    await page.getByRole('button', { name: 'Volgende week' }).click()
    const selectedDay = () => page.locator('[aria-current="date"]:visible').first().getAttribute('data-day')
    const picked = await selectedDay()
    await page.getByRole('button', { name: 'Wissel van account' }).click()
    await page.getByRole('menuitem', { name: /Finn Visser/ }).waitFor()
    await shot(`17-parent-children-${theme}`)
    await page.getByRole('menuitem', { name: /Finn Visser/ }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    const after = await selectedDay()
    if (after !== picked) throw new Error(`day changed on switching child: ${picked} -> ${after}`)
    await shot(`21-parent-same-day-${theme}`)

    // Admins answer feedback from the dashboard. CI makes the demo parent an
    // admin (MELON_ADMINS). A student sends something first, so the button
    // at the bottom right carries the "new" dot.
    {
      const other = await session({ viewport: phone, theme })
      await other.page.goto(BASE)
      await other.page.locator('#school').fill('demo')
      await other.page.locator('#secret').fill('123456789012')
      await other.page.getByRole('button', { name: 'Koppelen' }).click()
      await other.page.locator('[data-status]:visible').first().waitFor()
      await other.page.getByRole('button', { name: 'Ideeën en bugs' }).click()
      await other.page.getByRole('radio', { name: 'Bug' }).click()
      await other.page.getByRole('textbox', { name: 'Nieuw bericht' }).fill('De pauze staat een kwartier te laat in mijn rooster.')
      await other.page.getByRole('button', { name: 'Versturen' }).click()
      await other.page.getByText('De pauze staat').first().waitFor()
      await other.context.close()
    }
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByRole('link', { name: /Ideeën en bugs · Nieuw/ }).waitFor()
    await shot(`27-admin-feedback-button-${theme}`)
    await page.getByRole('link', { name: /Ideeën en bugs/ }).click()
    await page.getByRole('tab', { name: /Feedback/, selected: true }).waitFor()
    await page.getByRole('button', { name: /De pauze staat/ }).first().waitFor()
    await shot(`28-admin-feedback-tab-${theme}`)

    // An admin can send an idea or a bug of their own from here, about the
    // child that was open (a parent is who it is from).
    await page.getByRole('button', { name: 'Nieuw bericht' }).click()
    await page.getByRole('textbox', { name: 'Nieuw bericht' }).fill('Als ik van kind wissel zou de dag gelijk moeten blijven.')
    await shot(`29-admin-feedback-new-${theme}`)
    await page.getByRole('button', { name: 'Versturen' }).click()
    await page.getByText('Van Eva de Vries', { exact: true }).waitFor()
    await shot(`22-parent-feedback-admin-${theme}`)
    await page.keyboard.press('Escape')
    // The "sent" toast covers the header on a phone; let it fade first.
    await page.mouse.move(phone.width / 2, phone.height - 10)
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })

    // And back from the admin dashboard, the schedule is still on that day.
    await page.getByRole('link', { name: 'Terug' }).click()
    await page.getByRole('heading', { name: 'Instellingen' }).waitFor()
    await page.getByRole('link', { name: 'Terug' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    if ((await selectedDay()) !== picked) throw new Error(`day changed after visiting admin: ${picked} -> ${await selectedDay()}`)

    // The "linked" toast sits on top of the header on a phone until it fades.
    // Sonner pauses a toast while the mouse is over it, and the mouse is still
    // up in the header from the account switcher, so move it out of the way.
    await page.mouse.move(phone.width / 2, phone.height - 10)
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })
    await page.getByRole('link', { name: 'Instellingen' }).click()
    await page.getByRole('heading', { name: 'Instellingen' }).waitFor()
    await page.getByRole('button', { name: 'Naam geven' }).nth(1).click()
    await page.locator('#nickname').fill('Jongste')
    await shot(`18-parent-nickname-${theme}`)
    await page.getByRole('button', { name: 'Opslaan' }).click()
    await page.getByText('Jongste').first().waitFor()
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })
    await shot(`19-parent-settings-${theme}`)

    // Notifications are per account, like the calendar feed: on for the open
    // child, still off for the other one.
    await page.getByRole('tab', { name: 'Koppelingen' }).click()
    const notify = page.getByRole('switch', { name: 'Meldingen sturen' })
    await notify.click()
    await page.getByRole('link', { name: 'Openen in ntfy' }).waitFor()
    await page.getByText('Meldingen op je telefoon').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await shot(`30-parent-notifications-on-${theme}`)
    await page.getByRole('radio', { checked: false }).first().click()
    if ((await notify.getAttribute('aria-checked')) !== 'false') throw new Error('notifications went on for the other child too')
    await shot(`30-parent-notifications-other-child-${theme}`)
    await context.close()
  }

  // The feedback chat, both sides: a long link wraps, quick messages group,
  // a thread has its own address, read receipts, and editing and deleting.
  // CI makes the demo parent an admin.
  for (const theme of ['light', 'dark']) {
    console.log(`feedback chat, ${theme}`)
    const student = await session({ viewport: phone, theme })
    await student.page.goto(BASE)
    await student.page.locator('#school').fill('demo')
    await student.page.locator('#secret').fill('123456789012')
    await student.page.getByRole('button', { name: 'Koppelen' }).click()
    await student.page.locator('[data-status]:visible').first().waitFor()
    await student.page.getByRole('button', { name: /Ideeën en bugs/ }).click()
    const newButton = student.page.getByRole('button', { name: 'Nieuw bericht' })
    if (await newButton.isVisible()) await newButton.click()
    await student.page.getByRole('radio', { name: 'Bug' }).click()
    await student.page.getByRole('textbox', { name: 'Nieuw bericht' }).fill('Mijn rooster laadt niet op maandag. Zie https://hackclub.slack.com/archives/C0ABCDEF123/p1733480000123456?thread_ts=1733480000.123456&cid=C0ABCDEF123')
    await student.page.getByRole('button', { name: 'Versturen' }).click()
    const reply = student.page.getByRole('textbox', { name: 'Antwoord' })
    await reply.waitFor()
    await reply.fill('Het gebeurt ook in de weekweergave.')
    await student.page.getByRole('button', { name: 'Versturen' }).click()
    await student.page.getByText('Het gebeurt ook').waitFor()
    await student.shot(`50-feedback-user-sent-${theme}`)
    const id = await student.page.evaluate(() => fetch('/api/app/feedback').then((r) => r.json()).then((b) => b.data[0].id))

    // The admin opens the thread's own address on a fresh page.
    const admin = await session({ viewport: phone, theme })
    await admin.page.goto(BASE)
    await admin.page.locator('#school').fill('demo')
    await admin.page.locator('#secret').fill('ouder')
    await admin.page.getByRole('button', { name: 'Koppelen' }).click()
    await admin.page.locator('[data-status]:visible').first().waitFor()
    await admin.page.goto(`${BASE}/admin/feedback/${id}`)
    await admin.page.getByText('Het gebeurt ook').waitFor()
    await admin.page.getByRole('textbox', { name: 'Antwoord' }).fill(`Dank je! Lijkt op ${id}, we kijken ernaar.`)
    await admin.page.getByRole('button', { name: 'Versturen' }).click()
    await admin.page.getByText('Dank je!').waitFor()
    await admin.shot(`51-feedback-admin-permalink-${theme}`)
    if (!admin.page.url().endsWith(`/admin/feedback/${id}`)) throw new Error(`thread address: ${admin.page.url()}`)
    await admin.page.keyboard.press('Escape')
    await admin.page.getByRole('tab', { name: /Feedback/, selected: true }).waitFor()
    if (new URL(admin.page.url()).pathname !== '/admin') throw new Error(`closing the thread left ${admin.page.url()}`)

    // The student sees the answer and two ticks: the admin read their messages.
    await student.page.reload()
    await student.page.locator('[data-status]:visible').first().waitFor()
    await student.page.getByRole('button', { name: /Ideeën en bugs/ }).click()
    await student.page.getByRole('button', { name: /Mijn rooster laadt niet/ }).click()
    await student.page.getByText('Dank je!').waitFor()
    await student.page.getByRole('img', { name: /^Gelezen/ }).first().waitFor()
    // Edit the second message.
    const second = student.page.getByRole('listitem').filter({ hasText: 'Het gebeurt ook' })
    await second.getByRole('button', { name: 'Opties voor dit bericht' }).click()
    await student.page.getByRole('menuitem', { name: 'Bewerken' }).click()
    await student.page.getByRole('textbox', { name: 'Bewerken' }).fill('Het gebeurt ook in de weekweergave, op mijn telefoon.')
    await student.page.getByRole('button', { name: 'Opslaan' }).click()
    await student.page.getByText('(bewerkt)').waitFor()
    await student.shot(`52-feedback-user-read-edited-${theme}`)
    // Deleting the first message asks first, since the whole thread goes.
    const first = student.page.getByRole('listitem').filter({ hasText: 'Mijn rooster laadt niet' })
    await first.getByRole('button', { name: 'Opties voor dit bericht' }).click()
    await student.page.getByRole('menuitem', { name: 'Verwijderen' }).click()
    await student.page.getByRole('heading', { name: 'Hele gesprek verwijderen?' }).waitFor()
    await student.shot(`53-feedback-delete-thread-${theme}`)
    await student.page.getByRole('button', { name: 'Annuleren' }).click()
    await admin.context.close()
    await student.context.close()
  }

  // Release notes: a profile that last saw an older note gets everything
  // since, once. A new profile (like the demo) starts caught up, so the
  // screenshots rewind it first. Light shows a long catch-up, dark a single note.
  for (const [theme, seen] of [['light', 'overlap-cards'], ['dark', 'parents']]) {
    console.log(`release notes, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    const status = await page.evaluate((id) => fetch('/api/app/releases/seen', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).then((r) => r.status), seen)
    if (status !== 204) throw new Error(`rewinding release notes: ${status}`)
    await page.reload()
    const dialog = page.getByRole('dialog', { name: 'Nieuw in Melon' })
    await dialog.waitFor()
    await shot(`20-release-notes-${theme}`)
    await dialog.getByRole('button', { name: 'Top, verder' }).click()
    await dialog.waitFor({ state: 'detached' })
    // Once seen, it stays away after a reload.
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.waitForTimeout(500)
    if (await dialog.isVisible()) problems.push('release notes showed again after being dismissed')
    await context.close()
  }

  // Detention: drag across periods on the schedule from the add dialog, then see it share the
  // card of the lesson in that period (or take a free period whole).
  for (const theme of ['light', 'dark']) {
    console.log(`detention, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByRole('button', { name: 'Afspraak toevoegen' }).click()
    const dialog = page.getByRole('dialog', { name: 'Afspraak toevoegen' })
    await dialog.waitFor()
    // The dialog steps aside; the periods are dragged over on the schedule itself.
    await dialog.getByRole('button', { name: 'Kies de uren op je rooster' }).click()
    await dialog.waitFor({ state: 'detached' })
    const bar = page.getByRole('region', { name: 'Afspraak toevoegen' })
    await bar.waitFor()
    const cells = page.locator('[data-pick-day]:visible')
    if ((await cells.count()) < 3) throw new Error('no periods to pick a detention from')
    const a = await cells.nth(1).boundingBox()
    const b = await cells.nth(2).boundingBox()
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 })
    await page.mouse.up()
    await shot(`22-detention-pick-${theme}`)
    await bar.getByRole('button', { name: 'Klaar' }).click()
    await dialog.waitFor()
    if (!/t\/m/.test(await dialog.getByRole('button', { name: /uur, kies opnieuw/ }).innerText())) problems.push('dragging across two periods on the schedule did not pick both')
    await dialog.getByRole('radio').nth(1).click()
    await dialog.getByRole('button', { name: 'SO', exact: true }).click()
    await dialog.locator('#detention-location').fill('B014')
    await dialog.locator('#detention-date').focus()
    await shot(`23-detention-add-${theme}`)
    await dialog.getByRole('button', { name: 'Toevoegen' }).click()
    await dialog.waitFor({ state: 'detached' })
    // An SO folds into the lesson it sits on: one card, with the SO as an icon.
    const soCard = page.locator('[data-so]:visible')
    await soCard.first().waitFor()
    await page.mouse.move(phone.width / 2, phone.height - 10)
    await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'))
    await soCard.first().scrollIntoViewIfNeeded()
    if ((await soCard.first().getByRole('img', { name: 'SO' }).count()) === 0) problems.push('the SO is not an icon on its lesson card')
    await shot(`24-detention-schedule-${theme}`)
    // Change it again from the lesson sheet: the form comes back filled in.
    await soCard.first().click()
    await page.getByRole('button', { name: 'Aanpassen' }).click()
    const edit = page.getByRole('dialog', { name: 'Afspraak aanpassen' })
    await edit.waitFor()
    if ((await edit.locator('#detention-location').inputValue()) !== 'B014') problems.push('editing a detention did not fill in its location')
    await edit.locator('#detention-location').fill('B015')
    await edit.locator('#detention-date').focus()
    await shot(`25-detention-edit-${theme}`)
    await edit.getByRole('button', { name: 'Opslaan' }).click()
    await edit.waitFor({ state: 'detached' })
    // The new room is in the lesson sheet; the card itself only shows it when the SO has a card of its own.
    await page.mouse.move(phone.width / 2, phone.height - 10)
    await soCard.first().scrollIntoViewIfNeeded()
    await soCard.first().click()
    await page.getByRole('dialog').getByText('B015').first().waitFor()
    await context.close()
  }

  // Adding to a lesson from its sheet: the same form as the + in the header, already filled in from the lesson.
  for (const [theme, viewport] of [['light', phone], ['dark', desktop]]) {
    console.log(`add to lesson, ${theme}`)
    const { context, page, shot } = await session({ viewport, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    const card = page.locator('[data-status="scheduled"]:visible').first()
    await card.waitFor()
    const lessonId = await card.getAttribute('data-lesson')
    await card.click()
    const add = page.getByRole('button', { name: 'Afspraak toevoegen aan dit uur' })
    await add.waitFor()
    await add.scrollIntoViewIfNeeded()
    await shot(`26-add-to-lesson-button-${theme}`)
    await add.click()
    const dialog = page.getByRole('dialog', { name: 'Afspraak toevoegen' })
    await dialog.waitFor()
    if (!(await dialog.locator('#detention-start').inputValue())) problems.push('adding to a lesson did not fill in its start time')
    if (!/uur, kies opnieuw/.test(await dialog.getByRole('button', { name: /uur, kies opnieuw/ }).innerText())) problems.push('adding to a lesson did not pick its period')
    if ((await dialog.getByRole('radio', { checked: true }).innerText()).trim() === 'Geen vak') problems.push('adding to a lesson did not pick its subject')
    await dialog.getByRole('button', { name: 'SO', exact: true }).click()
    await dialog.locator('#detention-date').focus()
    await shot(`26-add-to-lesson-form-${theme}`)
    await dialog.getByRole('button', { name: 'Toevoegen' }).click()
    await dialog.waitFor({ state: 'detached' })
    // An SO folds into the lesson's card, with the SO as an icon on it.
    const shared = page.locator(`[data-lesson="${lessonId}"][data-so]:visible`)
    await shared.first().waitFor().catch(() => problems.push('an appointment added to a lesson is not on that lesson'))
    await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'))
    await page.locator(`[data-lesson="${lessonId}"]:visible`).first().scrollIntoViewIfNeeded()
    if ((await shared.first().getByRole('img', { name: 'SO' }).count().catch(() => 0)) === 0) problems.push('the label of an appointment added to a lesson is not on its card')
    await shot(`26-add-to-lesson-schedule-${theme}`)
    await context.close()
  }

  // Compact lesson cards: one fixed height, changes coloured in place, icons before the title.
  // Every case lives in the demo week: a room change (ma), the short day (di), a test with a room
  // change (wo), a test, a moved lesson and a Zermelo remark (do), two cancelled lessons that
  // become one block (vr) and "Meerdere afspraken" (ma), whose drawer lists each appointment.
  for (const [theme, viewport] of [['light', phone], ['dark', desktop]]) {
    console.log(`compact cards, ${theme}`)
    const { context, page, shot } = await session({ viewport, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    const drawer = page.locator('[data-slot="drawer-popup"]')
    const closeDrawer = async () => {
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'detached' })
    }
    const phoneView = viewport.width < 600
    if (phoneView) {
      for (const [i, name] of [[0, 'mon'], [1, 'tue-short'], [2, 'wed'], [3, 'thu'], [4, 'fri-merged']]) {
        await page.locator('nav [data-day]').nth(i).click()
        await page.waitForTimeout(300)
        await shot(`60-cards-${name}-${theme}`)
      }
      await page.locator('nav [data-day]').nth(0).click()
    } else {
      await shot(`60-cards-week-${theme}`)
    }
    // "Meerdere afspraken" opens the drawer instead of expanding in the schedule.
    await page.locator('[data-lessons]:visible', { hasText: 'Meerdere afspraken' }).first().click()
    await drawer.waitFor()
    await shot(`61-multiple-drawer-${theme}`)
    await closeDrawer()
    // The merged block: both lessons, one drawer.
    if (phoneView) await page.locator('nav [data-day]').nth(4).click()
    await page.locator('button[data-lessons][data-status="cancelled"]:visible').first().click()
    await drawer.waitFor()
    await shot(`62-merged-drawer-${theme}`)
    await closeDrawer()
    // The i on a card: the full text is in the drawer.
    if (phoneView) await page.locator('nav [data-day]').nth(3).click()
    await page.locator('[data-lesson]:visible').filter({ has: page.getByRole('img', { name: 'Meer uitleg in de details' }) }).first().click()
    await drawer.waitFor()
    await shot(`63-remark-drawer-${theme}`)
    await context.close()
  }

  console.log('desktop')
  const { context, page, shot } = await session({ viewport: desktop, theme: 'light' })
  await page.goto(BASE)
  await page.getByRole('button', { name: 'Bekijk de demo' }).click()
  await page.locator('[data-status]:visible').first().waitFor()
  await shot('11-week-desktop-light')
  // The arrow keys move between weeks.
  const weekLabel = page.locator('header span.tabular-nums', { hasText: /^Week \d+$/ })
  const week = Number((await weekLabel.innerText()).replace('Week ', ''))
  await page.keyboard.press('ArrowRight')
  await page.getByText(`Week ${week + 1}`, { exact: true }).waitFor()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.getByText(`Week ${week - 1}`, { exact: true }).waitFor()
  await shot('12-week-arrow-keys-desktop-light')
  await page.goto(`${BASE}/docs`)
  await page.waitForLoadState('networkidle')
  await shot('12-api-docs-light')
  await context.close()

  // The notifications card on a wide screen, closed fold and all.
  for (const theme of ['light', 'dark']) {
    const { context, page, shot } = await session({ viewport: { width: 1280, height: 1000 }, theme })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.goto(`${BASE}/settings`)
    await page.getByRole('tab', { name: 'Koppelingen' }).click()
    const notify = page.getByRole('switch', { name: 'Meldingen sturen' })
    if ((await notify.getAttribute('aria-checked')) !== 'true') await notify.click()
    await page.getByRole('link', { name: 'Openen in ntfy' }).waitFor()
    await page.getByText('Meldingen op je telefoon').evaluate((el) => el.closest('[data-slot="card"]')?.scrollIntoView({ block: 'start' }))
    await shot(`09-settings-notifications-desktop-${theme}`)
    await context.close()
  }

  // On a phone, swiping the row of days goes to another week on the same weekday: left is the
  // next week, right the previous one. A vertical drag on the row still scrolls the page.
  {
    const { context, page, shot } = await session({ viewport: phone, theme: 'light' })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    const strip = page.locator('header nav').filter({ has: page.locator('[data-day]') })
    const selectedDay = async () => strip.locator('[aria-current="date"]').getAttribute('data-day')
    const cdp = await context.newCDPSession(page)
    const drag = async (dx, dy = 0) => {
      const box = await strip.boundingBox()
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] })
        await page.waitForTimeout(16)
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const plusDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
    // Tap Wednesday, then swipe left: Wednesday of the next week.
    const wednesdayButton = strip.locator('[data-day]').nth(2)
    const wednesday = await wednesdayButton.getAttribute('data-day')
    await wednesdayButton.click()
    await strip.locator(`[data-day="${wednesday}"][aria-current="date"]`).waitFor()
    await drag(-160)
    await strip.locator(`[data-day="${plusDays(wednesday, 7)}"][aria-current="date"]`).waitFor()
    await page.locator('[data-status]:visible').first().waitFor()
    await shot('12-week-swipe-phone-light')
    // Swipe right twice: the week before the first one, still a Wednesday.
    await drag(160)
    await strip.locator(`[data-day="${wednesday}"][aria-current="date"]`).waitFor()
    await drag(160)
    await strip.locator(`[data-day="${plusDays(wednesday, -7)}"][aria-current="date"]`).waitFor()
    // Too short, or mostly up and down: the week stays.
    const before = await selectedDay()
    await drag(-20)
    await drag(-60, 200)
    await page.waitForTimeout(400)
    if ((await selectedDay()) !== before) throw new Error('a short or vertical drag on the day row changed the week')
    await context.close()
  }

  // A teacher's week has busy cards (meetings, room changes); each row only grows to its own tallest card.
  {
    const { context, page, shot } = await session({ viewport: desktop, theme: 'dark' })
    await page.goto(BASE)
    await page.locator('#school').fill('demo')
    await page.locator('#secret').fill('docent')
    await page.getByRole('button', { name: 'Koppelen' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await shot('14-week-desktop-teacher-dark')
    await context.close()
  }

  // Settings opened from far down the schedule start at the top, not where the schedule was scrolled to.
  {
    const { context, page, shot } = await session({ viewport: { width: 390, height: 600 }, theme: 'dark' })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.waitForLoadState('networkidle')
    await page.mouse.wheel(0, 5000)
    await page.waitForFunction(() => window.scrollY > 0)
    await page.getByRole('link', { name: 'Instellingen' }).click()
    await page.waitForURL('**/settings')
    await page.getByRole('heading', { name: 'Instellingen' }).waitFor()
    await page.waitForFunction(() => window.scrollY === 0, null, { timeout: 3000 }).catch(async () => {
      throw new Error(`settings opened scrolled to ${await page.evaluate(() => window.scrollY)}`)
    })
    await shot('15-settings-from-scrolled-dark')
    await context.close()
  }

  // The admin dashboard's homework and detention numbers. CI makes the demo parent an admin.
  {
    const { context, page, shot } = await session({ viewport: desktop, theme: 'light' })
    await page.goto(BASE)
    await page.locator('#school').fill('demo')
    await page.locator('#secret').fill('ouder')
    await page.getByRole('button', { name: 'Koppelen' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.goto(`${BASE}/admin`)
    // The numbers at the top: how many people are teachers.
    await page.getByText('Docenten', { exact: true }).waitFor()
    await shot('26-admin-overview-light')
    const planner = page.getByText('Huiswerk en nakomen', { exact: true })
    await planner.waitFor()
    await planner.evaluate((el) => el.closest('[data-slot="card"]')?.scrollIntoView({ block: 'start' }) ?? el.scrollIntoView({ block: 'start' }))
    await shot('13-admin-planner-light')

    // Sign-up growth, active users and when Melon is opened.
    const signups = page.getByText('Aanmeldingen', { exact: true })
    await signups.waitFor()
    await signups.evaluate((el) => el.closest('[data-slot="card"]')?.scrollIntoView({ block: 'start' }) ?? el.scrollIntoView({ block: 'start' }))
    await shot('23-admin-growth-light')
    // Statistics. A few visitors first, each in their own browser (device and
    // referrer), with a user agent that is not a crawler's. The same flow as real
    // visitors: open the demo and look at the schedule.
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    const safariPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0'
    // The last element: opened as an installed app (like a home screen icon) and not in a tab.
    for (const [ua, mobile, referer, installed] of [
      [safariPhone, true, undefined, true],
      [safariPhone, true, undefined, false],
      [chrome, false, 'https://www.google.com/', false],
      [safariPhone, true, 'https://wa.me/', true],
      [firefox, false, undefined, false],
      [chrome, false, 'https://github.com/', false],
      [chrome, false, undefined, false],
      [safariPhone, true, undefined, false],
    ]) {
      const visitor = await browser.newContext({ viewport: mobile ? phone : desktop, userAgent: ua, hasTouch: mobile, locale: 'nl-NL' })
      if (installed) await visitor.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
      const v = await visitor.newPage()
      await v.goto(BASE, { referer })
      await v.getByRole('button', { name: 'Bekijk de demo' }).click()
      await v.locator('[data-status]:visible').first().waitFor()
      await v.waitForTimeout(500)
      await v.close() // the browser reports how long the page was in view
      await visitor.close()
    }
    // Someone taps a notification: it counts once and the mark leaves the address.
    {
      const visitor = await browser.newContext({ viewport: phone, userAgent: safariPhone, hasTouch: true, locale: 'nl-NL' })
      const v = await visitor.newPage()
      const counted = v.waitForResponse((r) => r.url().endsWith('/api/app/track') && r.request().postData().includes('push_open'))
      const visited = v.waitForResponse((r) => r.url().endsWith('/api/app/track') && r.request().postData().includes('"ref":"ntfy"'))
      await v.goto(`${BASE}/?push=next`)
      await visited
      if ((await counted).status() !== 204) throw new Error('an opened notification was not counted')
      if (new URL(v.url()).search) throw new Error(`the address keeps ${v.url()}`)
      await visitor.close()
    }
    // Demo accounts are left out of who has notifications on, and CI sends
    // none, so those numbers are made up here.
    await page.route('**/api/app/admin/analytics*', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      const n = body.data.notify
      if (!n.available || !n.opened) throw new Error('no notification statistics')
      const rows = (list, values) => list.forEach((k, i) => (k.n = values[i]))
      Object.assign(n.use, { profiles: 42, profilesOn: 17, active: 31, activeOn: 16, accounts: 51, accountsOn: 19 })
      rows(n.kinds, [17, 15, 9, 6, 12, 14])
      n.days.forEach((d, i) => Object.assign(d, { sent: [0, 0, 41, 38, 45, 36, 52][(i + 3) % 7] + (i % 3), failed: i === 20 ? 9 : 0 }))
      Object.assign(n, { sent: n.days.reduce((a, d) => a + d.sent, 0), failed: 9, since: n.days[0].day })
      n.total = n.sent
      rows(n.openedKinds, [58, 71, 64, 22, 15, 4, 9])
      n.opened = 243
      n.days.forEach((d) => (d.opened = Math.round(d.sent / 4)))
      rows(n.sentKinds, [96, 141, n.sent - 460, 173, 24, 5, 21])
      await route.fulfill({ response: res, json: body })
    })
    await page.getByRole('tab', { name: 'Statistieken' }).click()
    await page.getByText('Bezoeken per dag', { exact: true }).waitFor()
    await shot('30-admin-stats-light')
    const card = (title) => page.getByText(title, { exact: true }).evaluate((el) => el.closest('[data-slot="card"]')?.scrollIntoView({ block: 'start' }))
    // The map: the demo school stands in Barneveld. A fresh demo has nobody
    // active in the last 30 days yet, so show all profiles.
    await card('Waar Melon gebruikt wordt')
    await page.locator('svg circle[role="img"]').first().waitFor()
    await page.getByRole('button', { name: 'Alle profielen' }).click()
    await shot('31-admin-stats-places-light')
    // The heatmap lives here now: profiles that opened Melon, visits or page views.
    await card('Wanneer wordt Melon geopend?')
    await page.getByRole('button', { name: 'Bezoeken', exact: true }).click()
    await shot('24-admin-opened-light')
    // Where visits came from: the tapped notification is one of them.
    await page.getByText('Melding (ntfy)', { exact: true }).waitFor()
    await card('Herkomst')
    await shot('35-admin-stats-from-light')
    await card('Wat mensen doen')
    await shot('32-admin-stats-events-light')
    await card('Meldingen (ntfy)')
    await shot('34-admin-stats-notifications-light')
    await page.getByRole('tab', { name: 'Overzicht' }).click()

    // The log sits behind a button in the header, not in the tabs. Make a few
    // entries first: a teacher name, a subject name and a profile looked at.
    const put = (url, data) => page.evaluate(([u, d]) => fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }).then((r) => r.status), [url, data])
    await put('/api/app/admin/teachers/demo/jan', { name: 'Jansen' })
    await put('/api/app/admin/subjects/wis', { nl: 'Wiskunde', en: 'Maths' })
    await page.evaluate(async () => {
      const { data } = await fetch('/api/app/admin/profiles').then((r) => r.json())
      for (const p of data.slice(0, 2)) await fetch(`/api/app/admin/profiles/${p.id}/unlock`, { method: 'POST' })
    })
    await page.getByRole('button', { name: 'Logboek openen' }).click()
    await page.getByRole('heading', { name: 'Logboek' }).waitFor()
    await page.getByText('Gaf docent').waitFor()
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot('16-admin-log-light')
    // An entry about a name opens the names tab.
    await page.getByRole('button', { name: /Gaf docent JAN een naam/ }).click()
    await page.getByRole('tab', { name: 'Namen', selected: true }).waitFor()
    await context.close()
  }

  // The homework drawer lists what is overdue and, folded open, what is done.
  {
    const { context, page, shot } = await session({ viewport: phone, theme: 'dark' })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    // Homework on a lesson last week (overdue), one this week, and one done.
    await page.waitForLoadState('networkidle')
    const accountId = await page.evaluate(() => fetch('/api/app/session').then((r) => r.json()).then((j) => j.data.accounts[0].id))
    const add = (offset, text, done) =>
      page.evaluate(
        async ([id, offset, text, done]) => {
          const d = new Date()
          d.setDate(d.getDate() + offset)
          const day = d.toLocaleDateString('sv')
          const sched = await fetch(`/api/v1/accounts/${id}/schedule?from=${day}&to=${day}`).then((r) => r.json())
          const lesson = sched.data.lessons.find((l) => l.status !== 'cancelled')
          if (!lesson) return
          const h = await fetch(`/api/v1/accounts/${id}/homework`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lesson: lesson.id, date: lesson.date, text }) }).then((r) => r.json())
          if (done) await fetch(`/api/v1/accounts/${id}/homework/${h.data.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) })
        },
        [accountId, offset, text, done],
      )
    for (const o of [-1, -2, -3, -4, -5, -6, -7]) await add(o, 'Opgaven 4 t/m 9 van paragraaf 2', false)
    for (const o of [-8, -9, -10, -11]) await add(o, 'Samenvatting hoofdstuk 3', true)
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByRole('button', { name: 'Huiswerk', exact: true }).click()
    await page.getByRole('heading', { name: 'Te laat' }).waitFor()
    await page.getByRole('button', { name: /^Af \(/ }).click()
    await shot('17-homework-overdue-dark')
    await context.close()
  }

  // The server is gone (Nest down): Melon still opens from its service worker, with the
  // last schedule it saved, marked as possibly outdated.
  for (const theme of ['light', 'dark']) {
    console.log(`offline, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme, serviceWorkers: 'allow' })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    // Once the service worker is in charge, load again so it saves what the app asks for.
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.waitForLoadState('networkidle')
    await context.setOffline(true)
    await page.reload()
    // The friendly page comes first, with a way on to what is saved.
    await page.getByRole('heading', { name: 'Geen internet' }).waitFor()
    await shot(`32-offline-start-saved-${theme}`)
    await page.getByRole('button', { name: 'Bekijk je bewaarde rooster' }).click()
    await page.getByText('Geen internet', { exact: true }).waitFor()
    await page.locator('[data-status]:visible').first().waitFor()
    await shot(`27-offline-schedule-${theme}`)
    // A week that was never opened is not saved: say so, and offer one that is.
    await page.getByRole('button', { name: 'Volgende week' }).click()
    await page.getByText('niet op dit apparaat bewaard').waitFor()
    await shot(`29-offline-week-not-saved-${theme}`)
    await page.getByRole('button', { name: /^Naar week \d+$/ }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByText('niet op dit apparaat bewaard').waitFor({ state: 'detached' })
    // And it picks up where it left off as soon as the server is back.
    await context.setOffline(false)
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.getByText('Geen internet', { exact: true }).waitFor({ state: 'detached' }).catch(() => {})
    await page.getByRole('heading', { name: 'Geen internet' }).waitFor({ state: 'detached' })
    await context.close()
  }

  // A new version took over while Melon is open: a toast with a button to reload.
  for (const theme of ['light', 'dark']) {
    console.log(`update toast, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme, serviceWorkers: 'allow' })
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await page.locator('[data-status]:visible').first().waitFor()
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    // The browser fires this when a new service worker takes over.
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')))
    await page.getByText('Er is een nieuwe versie van Melon').waitFor()
    await shot(`34-update-toast-${theme}`)
    await context.close()
  }

  // Melon itself is down while the internet is fine: Nest answers with its bare 502.
  // A small proxy in front of the demo server plays Nest, so the service worker sees a real answer.
  {
    let down = false
    const nest = http.createServer((req, res) => {
      if (down) {
        res.writeHead(502, { 'Content-Type': 'text/plain' })
        return res.end('Bad Gateway')
      }
      const url = new URL(BASE)
      const up = http.request({ host: url.hostname, port: url.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode, r.headers)
        r.pipe(res)
      })
      up.on('error', () => res.writeHead(502).end())
      req.pipe(up)
    })
    await new Promise((resolve) => nest.listen(0, '127.0.0.1', resolve))
    const front = `http://127.0.0.1:${nest.address().port}`
    for (const theme of ['light', 'dark']) {
      console.log(`melon down, ${theme}`)
      const { context, page, shot } = await session({ viewport: phone, theme, serviceWorkers: 'allow' })
      down = false
      await page.goto(front)
      await page.getByRole('button', { name: 'Bekijk de demo' }).click()
      await page.locator('[data-status]:visible').first().waitFor()
      await page.evaluate(() => navigator.serviceWorker.ready)
      await page.reload()
      await page.locator('[data-status]:visible').first().waitFor()
      await page.waitForLoadState('networkidle')
      down = true
      await page.reload()
      await page.getByRole('heading', { name: 'Melon is even offline' }).waitFor()
      await shot(`33-melon-down-start-saved-${theme}`)
      await page.getByRole('button', { name: 'Bekijk je bewaarde rooster' }).click()
      await page.getByText('Melon is even offline', { exact: true }).waitFor()
      await page.locator('[data-status]:visible').first().waitFor()
      await shot(`31-melon-down-${theme}`)
      await context.close()
    }
    nest.close()
  }

  // Without a connection a PIN cannot be set: the dialog says so instead of failing.
  for (const theme of ['light', 'dark']) {
    console.log(`offline pin prompt, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme, serviceWorkers: 'allow', keepPinPrompt: true })
    await realSchool(context)
    await page.goto(BASE)
    await page.getByRole('button', { name: 'Bekijk de demo' }).click()
    await pinPrompt(page).waitFor()
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.getByRole('button', { name: 'Later' }).click()
    await page.reload()
    await pinPrompt(page).waitFor()
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: 'Later' }).click()
    await page.reload()
    await pinPrompt(page).waitFor()
    await context.unrouteAll() // the schedule saved for offline use already has it
    await context.setOffline(true)
    await page.reload()
    await page.getByRole('button', { name: 'Bekijk je bewaarde rooster' }).click()
    await pinPrompt(page).waitFor()
    await page.getByText('Je kunt nu geen pincode instellen').waitFor()
    await page.getByRole('textbox').first().fill('1234')
    if (!(await pinPrompt(page).getByRole('button', { name: 'Opslaan' }).isDisabled())) throw new Error('Opslaan should be disabled offline')
    await shot(`30-offline-pin-${theme}`)
    await context.close()
  }

  // Nothing saved yet and the server answers with the host's bare 502: a friendly screen instead.
  for (const theme of ['light', 'dark']) {
    console.log(`offline without a saved schedule, ${theme}`)
    const { context, page, shot } = await session({ viewport: phone, theme })
    await page.route('**/api/app/session', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502 Bad Gateway</h1>' }))
    await page.goto(BASE)
    await page.getByRole('heading', { name: 'Melon is even offline' }).waitFor()
    await shot(`28-offline-screen-${theme}`)
    await context.close()

    // The same with no internet at all: the request gets no answer.
    const net = await session({ viewport: phone, theme })
    await net.page.route('**/api/app/session', (route) => route.abort())
    await net.page.goto(BASE)
    await net.page.getByRole('heading', { name: 'Geen internet' }).waitFor()
    await net.shot(`28-offline-screen-internet-${theme}`)
    await net.context.close()
  }

  await browser.close()
  if (problems.length) {
    console.error(`\nBrowser reported problems:\n${[...new Set(problems)].join('\n')}`)
    process.exit(1)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

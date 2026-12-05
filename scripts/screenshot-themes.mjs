// Retakes the three theme screenshots against `vite preview` — headless,
// the owner's screen is never touched.
// Usage: node scripts/screenshot-themes.mjs [baseUrl]
import { chromium } from 'file:///C:/nvm4w/nodejs/node_modules/omniroute/node_modules/playwright/index.mjs'

const base = process.argv[2] ?? 'http://localhost:4173'
const shots = [
  { file: 'docs/screenshots/en-theme-dark.png', theme: 'dark', lang: 'en' },
  { file: 'docs/screenshots/en-theme-studio.png', theme: 'studio', lang: 'en' },
  { file: 'docs/screenshots/en-theme-light.png', theme: 'light', lang: 'en' },
]

const browser = await chromium.launch({
  executablePath: 'C:/Users/roma1/AppData/Local/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-win64/chrome-headless-shell.exe',
})
const page = await browser.newPage({ viewport: { width: 2560, height: 1439 } })
for (const s of shots) {
  await page.addInitScript(([lang]) => {
    localStorage.setItem('nm-lang', lang)
  }, [s.lang])
  await page.goto(`${base}/?theme=${s.theme}`, { waitUntil: 'networkidle' })
  // let fonts settle and idle meters settle
  await page.waitForTimeout(2500)
  await page.screenshot({ path: s.file })
  const applied = await page.evaluate(() => document.documentElement.dataset.theme)
  if (applied !== s.theme) throw new Error(`theme not applied: wanted ${s.theme}, got ${applied}`)
  console.log('shot', s.file)
}
await browser.close()

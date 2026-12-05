// Retake the RVC voice changer panel screenshot — headless, owner's screen untouched.
// Usage: node scripts/screenshot-rvc.mjs [baseUrl]
import { chromium } from 'file:///C:/nvm4w/nodejs/node_modules/omniroute/node_modules/playwright/index.mjs'

const base = process.argv[2] ?? 'http://localhost:4173'
const shots = [
  { file: 'docs/screenshots/ru-voice-ai.png', lang: 'ru' },
  { file: 'docs/screenshots/en-voice-ai.png', lang: 'en' },
]

const browser = await chromium.launch({
  executablePath: 'C:/Users/roma1/AppData/Local/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-win64/chrome-headless-shell.exe',
})
for (const s of shots) {
  const context = await browser.newContext({ viewport: { width: 2560, height: 1439 } })
  await context.addInitScript(([lang]) => {
    localStorage.setItem('nm-lang', lang)
  }, [s.lang])
  const page = await context.newPage()
  await page.goto(`${base}/?theme=dark`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(2000)
  const voice = page.getByText(/VOICE|ГОЛОС/i).first()
  if (await voice.count()) await voice.click()
  await page.waitForTimeout(1500)
  const dir = await page.evaluate(() => document.documentElement.getAttribute('dir') || document.body.textContent?.includes('МАТРИЦА') ? 'ru?' : '')
  const isRu = await page.evaluate(() => !!document.body.textContent.match(/МАТРИЦА|ИСТОЧНИКИ/))
  if ((s.lang === 'ru') !== isRu) console.log('WARN lang mismatch for', s.lang)
  await page.screenshot({ path: s.file })
  console.log('shot', s.file, 'ru-ui:', isRu)
  await context.close()
}
await browser.close()

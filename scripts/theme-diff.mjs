import { readFileSync } from 'node:fs'

const css = readFileSync('src/styles/console-v2.css', 'utf8')

function tokens(header) {
  const m = css.match(header)
  if (!m) return {}
  const start = css.indexOf('{', m.index)
  let depth = 1
  let end = start + 1
  while (depth > 0) {
    const c = css[end]
    if (c === '{') depth++
    if (c === '}') depth--
    end++
  }
  const seg = css.slice(start, end)
  const out = {}
  for (const mm of seg.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out['--' + mm[1]] = mm[2].trim()
  return out
}

const dark = tokens(/:root,\s*\n?:root\[data-theme='dark'\]/)
const light = tokens(/:root\[data-theme='light'\]/)
const studio = tokens(/:root\[data-theme='studio'\]/)

const keys = ['--bg', '--bg-2', '--panel', '--panel-strong', '--panel-inset', '--stroke', '--stroke-strong', '--text', '--text-dim', '--faint', '--accent', '--accent-bright', '--accent-deep', '--accent-soft', '--blue', '--good', '--warn', '--bad', '--fader-slot', '--fader-cap-a', '--fader-cap-b']
console.log('token'.padEnd(16), 'dark'.padEnd(18), 'light'.padEnd(18), 'studio')
for (const k of keys) console.log(k.padEnd(16), String(dark[k]).padEnd(18), String(light[k]).padEnd(18), String(studio[k]))

const hex = (h) => {
  h = String(h).replace('#', '')
  if (h.length === 7) h = h.slice(1)
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
}
const dist = (a, b) => {
  if (!a || !b || !a.startsWith('#')) return NaN
  const A = hex(a)
  const B = hex(b)
  return Math.round(Math.sqrt(A.reduce((s, v, i) => s + (v - B[i]) ** 2, 0)))
}

console.log('\nEuclidean RGB distance dark↔studio:')
for (const k of ['--bg', '--panel', '--panel-strong', '--stroke', '--text', '--accent', '--good', '--bad']) {
  console.log(' ', k, dist(dark[k], studio[k]))
}

import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const repoRoot = process.cwd()
const r = spawnSync(process.execPath, ['tools/spikes/launch.ts', '--name', 'seat-probe', '--port', '9336',
  '--home', process.env.USERPROFILE + '/.dsh', '--userdata', '/tmp/dsh-ud-seat', '--hold', '60'],
  { cwd: repoRoot, encoding: 'utf8', timeout: 120_000 })
if (!r.stdout.includes('cdpReady=true')) { console.log('launch failed:', r.stderr || r.stdout); process.exit(1) }

const targets = await (await fetch('http://127.0.0.1:9336/json/list')).json()
const page = targets.find((t) => t.type === 'page' && t.url.includes('dsh-app://app/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } })
const evaluate = async (expression) => {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
  const m = await new Promise((res) => pending.set(mid, res))
  return m.result?.result?.value
}
await evaluate('1')

// open a session in the default workspace
await evaluate(`(() => {
  const b = [...document.querySelectorAll('button,[role=button]')].find((el) => /新建会话/.test(el.getAttribute('aria-label') || el.innerText || ''));
  if (b) b.click();
  return Boolean(b);
})()`)
await delay(4000)

const seat = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('[class*="_seat"]')].find((el) => el.tagName === 'BUTTON' && el.offsetParent !== null);
  return btn ? (btn.innerText || '').trim() : null;
})()`)
console.log('seatText:', JSON.stringify(seat))

// open the seat menu
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('[class*="_seat"]')].find((el) => el.tagName === 'BUTTON' && el.offsetParent !== null);
  if (btn) btn.click();
  return Boolean(btn);
})()`)
await delay(1200)
const menu = await evaluate(`(() => [...document.querySelectorAll('[role="menu"] [role=menuitem]')].map((el) => (el.innerText || '').trim()))()`)
console.log('menuItems:', JSON.stringify(menu))
const bodyText = await evaluate(`(document.body.innerText || '').slice(0, 400)`)
console.log('body:', JSON.stringify(bodyText))
ws.close()
process.exit(0)

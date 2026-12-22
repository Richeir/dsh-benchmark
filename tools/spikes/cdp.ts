#!/usr/bin/env node
// Raw CDP client (no Playwright) for the desktop E2E spikes. Node >= 22 global
// WebSocket is the only transport; the endpoint comes from /json/list.
//
//   node tools/spikes/cdp.ts targets
//   node tools/spikes/cdp.ts eval    '<js expression>' [--match <url-substr>]
//   node tools/spikes/cdp.ts audit                     [--match <url-substr>]
//   node tools/spikes/cdp.ts shot    <out.png>         [--match <url-substr>]
//   node tools/spikes/cdp.ts click   '<css selector>'  [--match <url-substr>]
//   node tools/spikes/cdp.ts fill    '<css selector>' '<text>'
//   node tools/spikes/cdp.ts key     Enter|Escape|Tab|Control+...
//   node tools/spikes/cdp.ts wait    '<css selector>' [timeoutSec]
//   node tools/spikes/cdp.ts text    '<css selector>'
//   node tools/spikes/cdp.ts watch   <seconds> [--out <file.ndjson>]
//
// --port defaults to 9222; --match defaults to the dsh-app://app/ main window.
import { appendFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import type { CdpEvent, CdpTarget, EvalEnvelope } from './types.ts'

const argv = process.argv.slice(2)
const mode = argv[0]
const rest: string[] = []
let port = Number(process.env.DSH_CDP_PORT ?? 9222)
let match = 'dsh-app://app/'
let out: string | undefined
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === '--port') port = Number(argv[++i])
  else if (argv[i] === '--match') match = argv[++i]
  else if (argv[i] === '--out') out = argv[++i]
  else rest.push(argv[i])
}
const base = `http://127.0.0.1:${port}`

async function pickTarget(): Promise<{ target: CdpTarget; wsUrl: string }> {
  const list = (await (await fetch(`${base}/json/list`)).json()) as CdpTarget[]
  const pages = list.filter((t) => t.type === 'page')
  const target = pages.find((t) => t.url.includes(match)) ?? pages[0]
  if (!target) throw new Error(`no CDP page target matching ${match}; have: ${list.map((t) => t.url).join(', ')}`)
  if (!target.webSocketDebuggerUrl) throw new Error(`target ${target.url} has no webSocketDebuggerUrl`)
  return { target, wsUrl: target.webSocketDebuggerUrl }
}

interface KeyDesc {
  key: string
  code: string
  windowsVirtualKeyCode: number
  nativeVirtualKeyCode?: number
  text?: string
}

const KEYS: Record<string, KeyDesc> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, text: '\x1b' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, text: '\t' },
}
const MODIFIERS: Record<string, number> = { Control: 17, Alt: 18, Shift: 16, Meta: 91 }

type CdpParams = Record<string, unknown>
interface PendingEntry { resolve: (v: unknown) => void; reject: (e: Error) => void }

class Session {
  ws: WebSocket
  target: CdpTarget
  id = 0
  events: CdpEvent[] = []
  private pending = new Map<number, PendingEntry>()

  constructor(ws: WebSocket, target: CdpTarget) {
    this.ws = ws
    this.target = target
  }

  cmd<T = unknown>(method: string, params: CdpParams = {}): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>()
    const id = ++this.id
    const timer = setTimeout(() => {
      if (this.pending.delete(id)) reject(new Error(`${method} timed out`))
    }, 30_000)
    this.pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v as T) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    this.ws.send(JSON.stringify({ id, method, params }))
    return promise
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.cmd<EvalEnvelope<T>>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result?.value as T
  }

  attach(): void {
    this.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data as string) as CdpEvent
      const id = msg.id
      const handler = id === undefined ? undefined : this.pending.get(id)
      if (id === undefined || !handler) {
        if (msg.method) this.events.push(msg)
        return
      }
      this.pending.delete(id)
      msg.error ? handler.reject(new Error(JSON.stringify(msg.error))) : handler.resolve(msg.result)
    }
  }
}

async function connect(): Promise<Session> {
  const { target, wsUrl } = await pickTarget()
  const ws = new WebSocket(wsUrl)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  ws.onopen = () => resolve()
  ws.onerror = () => reject(new Error(`cdp ws open failed (readyState=${ws.readyState})`))
  await promise
  const s = new Session(ws, target)
  s.attach()
  return s
}

const s = await connect()
await s.cmd('Runtime.enable')
await s.cmd('Page.enable')
try { await s.cmd('Log.enable') } catch {}

const AUDIT_EXPR = `(() => {
    const q = (s) => [...document.querySelectorAll(s)]
    const textOf = (e) => (e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 60)
    return {
      url: location.href, title: document.title, readyState: document.readyState,
      counts: {
        total: document.querySelectorAll('*').length,
        dataTestid: q('[data-testid]').length,
        dataQa: q('[data-qa],[data-test],[data-cy]').length,
        role: q('[role]').length, ariaLabel: q('[aria-label]').length,
        placeholder: q('[placeholder]').length,
        button: q('button').length, input: q('input,textarea,[contenteditable="true"]').length,
      },
      roles: Object.entries(q('[role]').reduce((a, e) => (a[e.getAttribute('role')] = (a[e.getAttribute('role')] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]).slice(0, 12),
      interactive: q('button,[role="button"],[role="textbox"],input,textarea,[contenteditable="true"]').slice(0, 40).map((e) => ({
        tag: e.tagName.toLowerCase(), role: e.getAttribute('role') || '', label: textOf(e),
        ph: e.getAttribute('placeholder') || '', id: e.id || '', cls: (e.className || '').toString().slice(0, 40),
      })),
    }
  })()`

switch (mode) {
  case 'targets': {
    const list = (await (await fetch(`${base}/json/list`)).json()) as CdpTarget[]
    for (const t of list) console.log(`${t.type}\t${t.url}\t${t.title}`)
    break
  }
  case 'eval': {
    console.log(JSON.stringify(await s.eval(rest[0]), null, 2))
    break
  }
  case 'audit': {
    console.log(JSON.stringify(await s.eval(AUDIT_EXPR), null, 2))
    break
  }
  case 'text': {
    console.log(await s.eval(`(() => { const e = document.querySelector(${JSON.stringify(rest[0])}); return e ? (e.innerText ?? e.value ?? '') : null })()`))
    break
  }
  case 'wait': {
    const timeout = Number(rest[1] ?? 20) * 1000
    const t0 = Date.now()
    for (;;) {
      const ok = await s.eval<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(rest[0])}); return !!e && e.offsetParent !== null })()`)
      if (ok) { console.log(`found after ${Date.now() - t0}ms`); break }
      if (Date.now() - t0 > timeout) { console.error(`not found in ${timeout}ms: ${rest[0]}`); process.exit(1) }
      await new Promise((r) => setTimeout(r, 150))
    }
    break
  }
  case 'click': {
    const rect = await s.eval<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${JSON.stringify(rest[0])}); if (!e) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    if (!rect) { console.error(`no element: ${rest[0]}`); process.exit(1) }
    const common = { x: Math.round(rect.x), y: Math.round(rect.y), buttons: 1, clickCount: 1 }
    await s.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: common.x, y: common.y })
    await s.cmd('Input.dispatchMouseEvent', { ...common, type: 'mousePressed' })
    await s.cmd('Input.dispatchMouseEvent', { ...common, type: 'mouseReleased' })
    console.log(`clicked ${rest[0]} at ${common.x},${common.y}`)
    break
  }
  case 'fill': {
    const ok = await s.eval<boolean>(`(() => {
      const e = document.querySelector(${JSON.stringify(rest[0])})
      if (!e) return false
      e.focus()
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : (e.isContentEditable ? null : HTMLInputElement.prototype)
      if (proto) { Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(rest[1] ?? '')}) }
      else { e.textContent = ${JSON.stringify(rest[1] ?? '')} }
      e.dispatchEvent(new Event('input', { bubbles: true }))
      e.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    if (!ok) { console.error(`no element: ${rest[0]}`); process.exit(1) }
    console.log(`filled ${rest[0]}`)
    break
  }
  case 'key': {
    const name = rest[0]
    if (name.includes('+')) {
      const [mod, key] = name.split('+')
      const modifiers = MODIFIERS[mod]
      const base = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }
      await s.cmd('Input.dispatchKeyEvent', { ...base, type: 'rawKeyDown', modifiers })
      await s.cmd('Input.dispatchKeyEvent', { ...base, type: 'keyUp', modifiers })
    } else {
      const k = KEYS[name]
      if (!k) { console.error(`unsupported key: ${name}`); process.exit(2) }
      await s.cmd('Input.dispatchKeyEvent', { ...k, type: 'keyDown' })
      await s.cmd('Input.dispatchKeyEvent', { ...k, type: 'char', text: k.text })
      await s.cmd('Input.dispatchKeyEvent', { ...k, type: 'keyUp' })
    }
    console.log(`pressed ${name}`)
    break
  }
  case 'shot': {
    const { data } = await s.cmd<{ data: string }>('Page.captureScreenshot', { format: 'png' })
    writeFileSync(rest[0], Buffer.from(data, 'base64'))
    console.log(`wrote ${rest[0]}`)
    break
  }
  case 'watch': {
    const secs = Number(rest[0] ?? 10)
    const ndjson = out ?? `cdp-events-${Date.now()}.ndjson`
    const t0 = Date.now()
    while (Date.now() - t0 < secs * 1000) {
      const n = s.events.length
      if (n) {
        for (const e of s.events.splice(0, n)) appendFileSync(ndjson, `${JSON.stringify({ t: new Date().toISOString(), ...e })}\n`)
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    console.log(`wrote ${ndjson} (${s.target.url})`)
    break
  }
  default:
    console.error('mode: targets|eval|audit|text|wait|click|fill|key|shot|watch')
    process.exit(2)
}

s.ws.close()
const { promise: closed, resolve: onClose } = Promise.withResolvers<void>()
s.ws.addEventListener('close', () => onClose())
setTimeout(onClose, 2000)
await closed

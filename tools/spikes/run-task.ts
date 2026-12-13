#!/usr/bin/env node
// Minimal M1-style desktop E2E driver: pick an agent preset in the installed
// DSH desktop app, submit a task through the real UI, wait for the final
// answer, then cross-check the persisted session record.
//
//   node tools/spikes/run-task.ts --name s3-task [--preset "OPS (PTC)"]
//        [--text "..."] [--timeout 300] [--port 9222] [--home <DSH_HOME>]
//
// Artifacts under target/spike-runs/<name>/: cdp.ndjson (console+log events),
// screenshots/*.png on demand, result.json (verdict + oracle evidence).
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { scanSession, sessionFiles } from './session-reader.ts'
import type { AppIdentity, CdpEvent, CdpTarget, CdpVersion, EvalEnvelope, OracleReport, RunReport, RunReportCore, SessionFileRef, SessionScan } from './types.ts'

const argv = process.argv.slice(2)

interface RunOpt {
  name: string
  preset: string | null
  presetCss: string | null
  newSession: boolean
  expectPresetId: string | null
  text: string
  timeout: number
  port: number
  home: string | null
}

const opt: RunOpt = {
  name: `task-${Date.now()}`, preset: 'OPS (PTC)', presetCss: null, home: null, newSession: false, expectPresetId: null,
  timeout: 300, port: 9222, text: '只回复一行：当前工作区根目录（不含子目录）下 .md 文件的数量。',
}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--name') opt.name = argv[++i]
  else if (a === '--preset') opt.preset = argv[++i]
  else if (a === '--preset-css') opt.presetCss = argv[++i]
  else if (a === '--new-session') opt.newSession = true
  else if (a === '--expect-preset-id') opt.expectPresetId = argv[++i]
  else if (a === '--text') opt.text = argv[++i]
  else if (a === '--timeout') opt.timeout = Number(argv[++i])
  else if (a === '--port') opt.port = Number(argv[++i])
  else if (a === '--home') opt.home = argv[++i]
  else if (a === '--no-preset') opt.preset = null
  else { console.error(`unknown flag: ${a}`); process.exit(2) }
}

const match = 'dsh-app://app/'
const home = opt.home ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const runDir = path.resolve(`target/spike-runs/${opt.name}`)
mkdirSync(`${runDir}/screenshots`, { recursive: true })
const eventsPath = `${runDir}/cdp.ndjson`
const startedAt = new Date().toISOString()
const base = `http://127.0.0.1:${opt.port}`

let msgId = 0
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

async function cmd<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const id = ++msgId
  const timer = setTimeout(() => {
    if (pending.delete(id)) reject(new Error(`${method} timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  pending.set(id, {
    resolve: (v) => { clearTimeout(timer); resolve(v as T) },
    reject: (e) => { clearTimeout(timer); reject(e) },
  })
  ws.send(JSON.stringify({ id, method, params }))
  return promise
}

async function connect(): Promise<{ target: CdpTarget; ws: WebSocket }> {
  const list = (await (await fetch(`${base}/json/list`)).json()) as CdpTarget[]
  const pages = list.filter((t) => t.type === 'page')
  const target = pages.find((t) => t.url.includes(match)) ?? pages[0]
  if (!target?.webSocketDebuggerUrl) throw new Error(`no page target; have: ${pages.map((p) => p.url).join(', ')}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  ws.onopen = () => resolve()
  ws.onerror = () => reject(new Error('cdp ws open failed'))
  await promise
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data as string) as CdpEvent
    const id = msg.id
    const handler = id === undefined ? undefined : pending.get(id)
    if (id === undefined || !handler) {
      if (msg.method) appendFileSync(eventsPath, `${JSON.stringify({ t: new Date().toISOString(), ...msg })}\n`)
      return
    }
    pending.delete(id)
    msg.error ? handler.reject(new Error(JSON.stringify(msg.error))) : handler.resolve(msg.result)
  }
  return { target, ws }
}

async function evaluate<T = unknown>(expression: string): Promise<T> {
  const r = await cmd<EvalEnvelope<T>>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
  return r.result?.value as T
}

async function wait(expr: string, timeoutMs: number, label: string): Promise<number> {
  const t0 = Date.now()
  for (;;) {
    if (await evaluate<boolean>(`(() => { try { return Boolean(${expr}) } catch { return false } })()`)) return Date.now() - t0
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${label} (${timeoutMs}ms)`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const jstr = (v: unknown): string => JSON.stringify(String(v))

const { target, ws } = await connect()
await cmd('Runtime.enable'); await cmd('Page.enable')
try { await cmd('Log.enable') } catch {}
// Chromium stops painting occluded windows, which makes Page.captureScreenshot
// hang; bring the app window to the foreground before driving the UI.
spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'tools/spikes/focus.ps1'], { windowsHide: true, stdio: 'ignore' })

// The CDP endpoint comes up before the renderer finishes mounting, and clicks
// issued against the half-built DOM are swallowed (measured: 新建会话 click
// returned false ~1 s after CDP ready). Gate the whole flow on the composer
// existing, then let the seat/menu widgets settle.
await wait('document.querySelector("[role=textbox]") !== null', 45_000, 'composer mount')
await new Promise((r) => setTimeout(r, 1500))

const report: RunReportCore = {
  name: opt.name, startedAt, port: opt.port, targetUrl: target.url, requestedPreset: opt.preset,
  task: opt.text, permissionPrompts: [], stages: {}, completed: false, screenshots: [], screenshotFailures: [],
}

async function shot(file: string): Promise<string | null> {
  const errors: string[] = []
  for (const params of [{ format: 'png' }, { format: 'png', fromSurface: false }]) {
    try {
      const { data } = await cmd<{ data: string }>('Page.captureScreenshot', params, 8_000)
      writeFileSync(`${runDir}/screenshots/${file}`, Buffer.from(data, 'base64'))
      report.screenshots.push({ file, waitedForFreshFrame: params.fromSurface !== false })
      return file
    } catch (e) { errors.push(String((e as Error).message ?? e)) }
  }
  report.screenshotFailures.push({ file, errors })
  return null
}

// 0. optional fresh session: the desktop resumes the workspace's last session,
// whose persisted agentPreset would mask whatever the seat menu selected here.
if (opt.newSession) {
  const clicked = await evaluate<boolean>(`(() => {
    const b = [...document.querySelectorAll('button,[role="button"]')].find(e => /新建会话|新会话|New session/i.test((e.getAttribute('aria-label') || '') + (e.innerText || '')))
    if (!b) return false
    b.click(); return true
  })()`)
  if (!clicked) throw new Error('no 新会话 control visible')
  await wait('document.querySelector("[role=textbox]") !== null', 15_000, 'composer after new session')
  report.stages.newSessionAt = new Date().toISOString()
  await shot('00-new-session.png')
}

// 1. agent preset via the seat menu (role=menu / role=menuitem)
if (opt.preset) {
  const seatSel = opt.presetCss ?? '[class*="_seat"]'
  const findSeat = `[...document.querySelectorAll(${jstr(seatSel)})].find(e => e.tagName === 'BUTTON' && e.offsetParent !== null)`
  const seatTextExpr = `(() => { const b = ${findSeat}; return b ? (b.innerText || '').trim() : null })()`
  await wait(`(() => Boolean(${findSeat}))()`, 20_000, 'preset seat button')
  report.stages.presetBefore = await evaluate<string | null>(seatTextExpr)
  let menuItem: string | null = null
  let applied = false
  for (let attempt = 1; attempt <= 4 && !applied; attempt++) {
    await evaluate(`(() => { const b = ${findSeat}; if (b && !document.querySelector('[role="menu"]')) b.click(); return true })()`)
    await wait('document.querySelectorAll("[role=menu] [role=menuitem]").length > 0', 10_000, `preset menu (attempt ${attempt})`)
    // Menu items exist in the DOM before the menu is interactive; clicking too
    // early is swallowed by the mount/animation, so settle first.
    await new Promise((r) => setTimeout(r, 600))
    menuItem = await evaluate<string | null>(`(() => {
      const want = ${jstr(opt.preset)}.toLowerCase()
      const item = [...document.querySelectorAll('[role="menu"] [role=menuitem]')].find(e => (e.innerText || '').trim().toLowerCase().startsWith(want))
      if (!item) return null
      item.click(); return (item.innerText || '').trim().slice(0, 60)
    })()`)
    if (!menuItem) break
    await wait('!document.querySelector("[role=menu]")', 8_000, 'preset menu close')
    for (let i = 0; i < 20 && !applied; i++) {
      const t = await evaluate<string | null>(seatTextExpr)
      applied = !!t && t.toLowerCase().includes(opt.preset!.toLowerCase())
      if (!applied) await new Promise((r) => setTimeout(r, 250))
    }
    report.stages.presetAttempts = attempt
  }
  if (!menuItem) throw new Error(`preset menu item not found: ${opt.preset}; page: ${String(await evaluate('document.body.innerText.slice(0, 160)')).replace(/\s+/g, ' ')}`)
  if (!applied) throw new Error(`preset ${opt.preset} not applied after 4 attempts; seat shows: ${await evaluate<string>(seatTextExpr)}`)
  report.stages.presetMenuItem = menuItem
  report.stages.presetAfter = await evaluate<string | null>(seatTextExpr)
  await shot('01-preset-selected.png')
}

// 2. composer input
const baseline = Number(await evaluate('document.body.innerText.length'))
const focused = await evaluate<boolean>(`(() => { const e = document.querySelector('[role="textbox"]'); if (!e) return false; e.focus(); return document.activeElement === e })()`)
if (!focused) throw new Error('composer [role=textbox] not focusable')
await cmd('Input.insertText', { text: opt.text })
await wait(`(document.querySelector('[role="textbox"]') || {innerText:""}).innerText.includes(${jstr(opt.text.slice(0, 12))})`, 15_000, 'composer text')
await shot('02-composer-filled.png')

// 3. submit
const sent = await evaluate<boolean>(`(() => {
  const b = [...document.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '').includes('发送') || (e.getAttribute('aria-label') || '').toLowerCase().includes('send'))
  if (!b || b.disabled) return false
  b.click(); return true
})()`)
if (!sent) throw new Error('send button not found or disabled')
await wait(`document.body.innerText.length > ${baseline + 5}`, 60_000, 'transcript growth')

// 4. stream to completion: no stop control and stable DOM text
const deadline = Date.now() + opt.timeout * 1000
let stableFor = 0
let last = -1
let elapsedMs = 0
for (;;) {
  const state = await evaluate<{ len: number; running: boolean; approveLabel: string | null }>(`(() => {
    const btns = [...document.querySelectorAll('button,[role="button"]')]
    const stop = btns.find(e => /停止|中断|取消任务|stop|interrupt/i.test((e.getAttribute('aria-label') || '') + (e.innerText || '')))
    const approve = btns.find(e => /^(允许|本次允许|允许一次|批准|同意|Allow|Approve)/i.test((e.getAttribute('aria-label') || e.innerText || '').trim()))
    return { len: document.body.innerText.length, running: !!stop, approveLabel: approve ? (approve.getAttribute('aria-label') || approve.innerText).trim() : null }
  })()`)
  if (state.approveLabel) {
    const clicked = await evaluate<boolean>(`(() => {
      const b = [...document.querySelectorAll('button,[role="button"]')]
      const e = b.find(e => /^(允许|本次允许|允许一次|批准|同意|Allow|Approve)/i.test((e.getAttribute('aria-label') || e.innerText || '').trim()))
      if (!e) return false; e.click(); return true
    })()`)
    report.permissionPrompts.push({ at: new Date().toISOString(), label: state.approveLabel, clicked })
  }
  if (!state.running && state.len > baseline && state.len === last) stableFor++
  else if (!state.running && state.len > baseline && state.len !== last) stableFor = 0
  last = state.len
  if (stableFor >= 6) { elapsedMs = Date.now() - Date.parse(startedAt); report.completed = true; break }
  if (Date.now() > deadline) { elapsedMs = Date.now() - Date.parse(startedAt); break }
  await new Promise((r) => setTimeout(r, 1000))
}
await shot('03-final.png')
report.stages.elapsedMs = elapsedMs
report.stages.answerTextTail = String(await evaluate('document.body.innerText.slice(-1200)'))
report.stages.domTextLength = last

// 5. session-side oracle: the record must carry this run's preset selection
// and the submitted task text (sessions/<cwd-slug>/session-*/session.v4.jsonl.zstd).
const runStartMs = Date.parse(startedAt)
type SessionCandidate = SessionFileRef & SessionScan
const candidates: SessionCandidate[] = sessionFiles(home)
  .filter((f) => f.mtimeMs >= runStartMs)
  .map((f) => ({ ...f, ...scanSession(f.path, { sinceMs: runStartMs, contains: opt.text.slice(0, 12) }) }))
  .sort((a, b) => Number(b.containsText ?? false) - Number(a.containsText ?? false) || b.mtimeMs - a.mtimeMs)
const chosen: SessionCandidate | null = candidates[0] ?? null
const oracle: OracleReport = {
  candidateCount: candidates.length,
  session: chosen ? { slug: chosen.slug, session: chosen.session, path: chosen.path } : null,
  records: chosen?.records ?? 0,
  recordTypes: chosen?.recordTypes ?? null,
  zstdFrames: chosen?.zstdFrames ?? null,
  containsTaskText: chosen?.containsText ?? null,
  agentPresetSelectionsInRun: chosen?.agentPresetSelections ?? [],
  turns: chosen?.recordTypes['turn/start'] ?? 0,
  assistantMessages: chosen?.recordTypes['assistant/message'] ?? 0,
  expectedPresetId: opt.expectPresetId,
}
if (!chosen) {
  oracle.error = 'no session file modified during run'
  oracle.presetOk = false
} else {
  oracle.presetOk = opt.expectPresetId
    ? chosen.agentPresetSelections.some((s) => s.agentPreset === opt.expectPresetId)
    : chosen.agentPresetSelections.length > 0
}
const ok = report.completed && oracle.containsTaskText === true && oracle.presetOk === true

// 6. run metadata: app/dsh versions, profile hash, console errors
let asarManifest: { version?: string; dshBuildCommit?: string; dshDesktopUpdateChannel?: string } = {}
try {
  const r = spawnSync(process.execPath, ['tools/spikes/asar.ts', 'cat', 'package.json'], { encoding: 'utf8' })
  asarManifest = JSON.parse(r.stdout ?? '{}') as typeof asarManifest
} catch {}
const version = (await (await fetch(`${base}/json/version`)).json()) as CdpVersion
const profileHash = (p: string): string | null => {
  try { return createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16) } catch { return null }
}
const meta: AppIdentity = {
  appVersion: asarManifest.version ?? null, dshBuildCommit: asarManifest.dshBuildCommit ?? null,
  updateChannel: asarManifest.dshDesktopUpdateChannel ?? null,
  electronBrowser: version.Browser, userAgent: version['User-Agent'],
  profileHashPatchYml: profileHash(path.join(home, 'profiles/desktop/cordis.patch.yml')),
  profileHashCordisYml: profileHash(path.join(home, 'profiles/desktop/cordis.yml')),
  runDir,
}
const consoleEvents = readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean).length

const result: RunReport = { ...report, oracle, meta, consoleEvents, ok }
writeFileSync(`${runDir}/result.json`, JSON.stringify(result, null, 2))
console.log(JSON.stringify({
  completed: result.completed, elapsedMs: result.stages.elapsedMs,
  presetBefore: result.stages.presetBefore, presetAfter: result.stages.presetAfter,
  permissionPrompts: result.permissionPrompts.length, consoleEvents: result.consoleEvents,
  oracle: result.oracle,
  answerTail: String(result.stages.answerTextTail ?? '').slice(-260),
  appVersion: result.meta.appVersion, electron: result.meta.electronBrowser,
}, null, 2))
ws.close()
const { promise: closed, resolve: onClose } = Promise.withResolvers<void>()
ws.addEventListener('close', () => onClose())
setTimeout(() => onClose(), 1500)
await closed
process.exitCode = result.ok ? 0 : 1

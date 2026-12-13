#!/usr/bin/env node
// Stop one desktop spike run and verify nothing of *that instance* survives.
//
//   node tools/spikes/stop.ts --name <run-name> [--graceful 10]
//
// Tries CDP Browser.close first (keeps the app's own shutdown/tray path), then
// taskkill /T /F on the recorded pid. Checks only this run's process subtree:
// other concurrently running DSH instances are reported, not counted as residue.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import type { CdpVersion, RunMeta, StopReport } from './types.ts'

const argv = process.argv.slice(2)
let name: string | null = null
let graceful = 10
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--name') name = argv[++i]
  else if (argv[i] === '--graceful') graceful = Number(argv[++i])
}
if (!name) { console.error('usage: stop.ts --name <run-name>'); process.exit(2) }

const runDir = process.env.DSH_RUNS_DIR ? `${process.env.DSH_RUNS_DIR}/${name}` : `target/spike-runs/${name}`
const meta: RunMeta = JSON.parse(readFileSync(`${runDir}/meta.json`, 'utf8')) as RunMeta

const sh = (cmd: string): Promise<string> =>
  new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true, maxBuffer: 8 << 20 }, (_e, out, err) => res(`${out}${err}`)))

async function cdpClose(): Promise<boolean> {
  if (!meta.cdpPort) return false
  try {
    const info = (await (await fetch(`http://127.0.0.1:${meta.cdpPort}/json/version`, { signal: AbortSignal.timeout(2000) })).json()) as CdpVersion
    if (!info.webSocketDebuggerUrl) return false
    const ws = new WebSocket(info.webSocketDebuggerUrl)
    const { promise: open, resolve: onOpen, reject: onErr } = Promise.withResolvers<void>()
    ws.onopen = () => onOpen()
    ws.onerror = () => onErr(new Error('cdp ws open failed'))
    await open
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
    const { promise: closed, resolve: onDone } = Promise.withResolvers<void>()
    ws.onclose = () => onDone()
    setTimeout(() => onDone(), 3000)
    await closed
    return true
  } catch { return false }
}

async function snapshot(): Promise<{ pids: number[]; belongsTo: (pid: number) => boolean }> {
  const out = await sh('Get-CimInstance Win32_Process -Filter "Name LIKE \'%Harness%\'" | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)" }')
  const rows = out.split('\n').map((l) => l.split('\t')).filter((c) => c.length >= 2 && Number(c[0]))
  const byId = new Map(rows.map(([pid, ppid]): [number, number] => [Number(pid), Number(ppid)]))
  const belongsTo = (pid: number): boolean => {
    const seen = new Set<number>()
    for (let cur = pid; cur && !seen.has(cur); cur = byId.get(cur) ?? 0) {
      if (cur === meta.pid) return true
      seen.add(cur)
      // A parent outside the Harness name filter means this pid is not ours.
      if (!byId.has(cur)) return false
    }
    return false
  }
  return { pids: rows.map((r) => Number(r[0])), belongsTo }
}

async function portOpen(port: number | null): Promise<boolean> {
  if (!port) return false
  const out = await sh(`(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count`)
  return Number(out.trim()) > 0
}

function userDataDir(userdata: string | null | undefined): string | null {
  if (!userdata || userdata.startsWith('(electron default)')) return process.env.APPDATA ? `${process.env.APPDATA}\\@deepseek-ai\\dsh-desktop` : null
  return userdata
}
function locks(userdata: string | null | undefined): string[] {
  const dir = userDataDir(userdata)
  if (!dir || !existsSync(dir)) return []
  return readdirSync(dir).filter((f) => /^Singleton|\.lock$/i.test(f)).map((f) => `${dir}\\${f}`)
}
function devToolsPortFile(userdata: string | null | undefined): string | null {
  const dir = userDataDir(userdata)
  if (!dir) return null
  const f = `${dir}\\DevToolsActivePort`
  return existsSync(f) ? f : null
}

let closedVia: string | null = null
if (meta.cdpPort && await portOpen(meta.cdpPort)) closedVia = (await cdpClose()) ? 'cdp-browser-close' : null
for (let i = 0; i < graceful; i++) {
  const s = await snapshot()
  if (!s.pids.some(s.belongsTo)) break
  await new Promise((r) => setTimeout(r, 1000))
}
let forced = false
{
  const s = await snapshot()
  if (s.pids.some(s.belongsTo)) {
    await sh(`taskkill /PID ${meta.pid} /T /F`)
    forced = true
    closedVia = 'taskkill-tree'
    for (let i = 0; i < 10; i++) {
      const s2 = await snapshot()
      if (!s2.pids.some(s2.belongsTo)) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

const after = await snapshot()
const residual = after.pids.filter(after.belongsTo)
const otherInstances = after.pids.filter((p) => !after.belongsTo(p))
const stillListening = await portOpen(meta.cdpPort)
const lockFiles = locks(meta.userdata)
// Redaction: the app prints its own loopback web endpoint (with a session
// token) and other secrets to stdout/stderr; scrub them from the run artifacts.
function scrub(file: string): number | null {
  const p = `${runDir}/${file}`
  if (!existsSync(p)) return null
  const text = readFileSync(p, 'utf8')
  const hits = (text.match(/[?&](token|key)=[A-Za-z0-9_\-]{16,}/g) ?? []).length
  if (hits) writeFileSync(p, text.replace(/([?&](?:token|key)=)[A-Za-z0-9_\-]{16,}/g, '$1<redacted>'))
  return hits
}
const scrubbed: Record<string, number | null> = { stdoutLog: scrub('stdout.log'), stderrLog: scrub('stderr.log'), electronLog: scrub('electron.log') }
const report: StopReport = {
  name, pid: meta.pid, stoppedAt: new Date().toISOString(), closedVia, forcedKill: forced,
  residualProcessesOfThisRun: residual, concurrentlyRunningOtherInstances: otherInstances,
  cdpPortStillListening: stillListening, userDataLockFiles: lockFiles,
  redactedSecrets: scrubbed,
  devToolsActivePortFile: devToolsPortFile(meta.userdata),
  clean: residual.length === 0 && !stillListening && lockFiles.length === 0,
}
writeFileSync(`${runDir}/stop.json`, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
if (!report.clean) process.exit(1)

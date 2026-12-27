#!/usr/bin/env node
// Launch the installed DeepSeek Harness desktop app with isolated state and
// optional CDP port, capturing stdout/stderr into a per-run directory.
//
//   node tools/spikes/launch.ts --name s1 [--port 9222] [--home <DSH_HOME>]
//        [--userdata <dir>] [--logging stderr|file] [--hold 45]
//        [--env K=V ...] [--arg <raw electron arg> ...] [--no-cdp]
//
// The app is spawned detached with stdout/stderr redirected to real files
// (not pipes): pipe capture blocks the app once the 64 KB pipe buffer fills
// and a dead reader closes the stream. Artifacts under
// target/spike-runs/<name>/: meta.json, stdout.log, stderr.log, electron.log,
// cdp-targets.json, cdp-version.json, procs.txt.
import { spawn, execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, openSync, closeSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import type { CdpTarget, CdpVersion, RunMeta } from './types.ts'

const DEFAULT_EXES = [
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : '',
  'D:\\Software\\DeepSeek Harness\\DeepSeek Harness.exe',
]
const EXE = process.env.DSH_EXE ?? DEFAULT_EXES.find((candidate) => candidate !== '' && existsSync(candidate)) ?? DEFAULT_EXES[DEFAULT_EXES.length - 1]
const RUNS = process.env.DSH_RUNS_DIR ?? 'target/spike-runs'

type LoggingMode = 'stderr' | 'file'

interface LaunchOpt {
  name: string
  home?: string
  userdata?: string
  port: number
  logging: LoggingMode | null
  hold: number
  env: string[]
  arg: string[]
}

const argv = process.argv.slice(2)
const opt: LaunchOpt = { env: [], arg: [], hold: 0, port: 9222, logging: null, name: `run-${Date.now()}` }
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  // All flags take exactly one value token; bumping i in lockstep keeps the
  // outer loop from re-reading it.
  const next = (): string => argv[++i]
  switch (a) {
    case '--name': opt.name = next(); break
    case '--home': opt.home = next(); break
    case '--userdata': opt.userdata = next(); break
    case '--port': opt.port = Number(next()); break
    case '--no-cdp': opt.port = 0; break
    case '--logging': {
      const v = next()
      if (v !== 'stderr' && v !== 'file') { console.error(`--logging wants stderr|file, got: ${v}`); process.exit(2) }
      opt.logging = v
      break
    }
    case '--hold': opt.hold = Number(next()); break
    case '--env': opt.env.push(next()); break
    case '--arg': opt.arg.push(next()); break
    default: console.error(`unknown flag: ${a}`); process.exit(2)
  }
}

const runDir = path.resolve(`${RUNS}/${opt.name}`)
mkdirSync(`${runDir}/screenshots`, { recursive: true })
const stdoutPath = `${runDir}/stdout.log`
const stderrPath = `${runDir}/stderr.log`

const args: string[] = []
if (opt.port) args.push(`--remote-debugging-port=${opt.port}`)
if (opt.userdata) args.push(`--user-data-dir=${opt.userdata}`)
if (opt.logging === 'file') args.push('--enable-logging', `--log-file=${runDir}/electron.log`)
if (opt.logging === 'stderr') args.push('--enable-logging=stderr', `--log-file=${runDir}/electron.log`)
args.push(...opt.arg)

const env: NodeJS.ProcessEnv = { ...process.env }
// When this launcher runs inside DSH's own Electron-as-Node host, that flag is
// inherited; the GUI Electron binary would treat our flags as Node options.
delete env.ELECTRON_RUN_AS_NODE
if (opt.home) env.DSH_HOME = opt.home
for (const kv of opt.env) {
  const i = kv.indexOf('=')
  env[kv.slice(0, i)] = kv.slice(i + 1)
}

const startedAt = new Date().toISOString()
const fdOut = openSync(stdoutPath, 'a')
const fdErr = openSync(stderrPath, 'a')
const child = spawn(EXE, args, { cwd: runDir, env, windowsHide: true, detached: true, stdio: ['ignore', fdOut, fdErr] })
closeSync(fdOut)
closeSync(fdErr)
child.unref()

const TREE_FILTER = `Get-CimInstance Win32_Process -Filter "Name LIKE '%Harness%' OR Name LIKE '%dsh%' OR Name LIKE '%node%'" | ForEach-Object { "PID=$($_.ProcessId) PPID=$($_.ParentProcessId) :: $($_.CommandLine)" }`

async function tree(): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>()
  execFile('powershell.exe', ['-NoProfile', '-Command', TREE_FILTER], { windowsHide: true, maxBuffer: 8 << 20 },
    (_e, out, err) => resolve(`${out}${err}`))
  const out = await promise
  writeFileSync(`${runDir}/procs.txt`, out)
  return out
}

async function waitCdp(port: number, timeoutMs: number): Promise<CdpVersion | null> {
  const t0 = Date.now()
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (r.ok) return await r.json() as CdpVersion
    } catch {}
    if (Date.now() - t0 >= timeoutMs) return null
    await new Promise((r) => setTimeout(r, 250))
  }
}

let cdp: CdpVersion | null = null
if (opt.port) cdp = await waitCdp(opt.port, 45_000)
const procs = await tree()
const hostLine = procs.split('\n').find((l) => l.includes('--expose-internals')) ?? '(no desktop-host process yet)'

let targets: CdpTarget[] = []
if (cdp) {
  targets = await (await fetch(`http://127.0.0.1:${opt.port}/json/list`)).json() as CdpTarget[]
  writeFileSync(`${runDir}/cdp-targets.json`, JSON.stringify(targets, null, 2))
  writeFileSync(`${runDir}/cdp-version.json`, JSON.stringify(cdp, null, 2))
}

const meta: RunMeta = {
  name: opt.name, startedAt, runDir, exe: EXE, args, pid: child.pid,
  dshHome: opt.home ?? '(unset -> ~/.dsh)', userdata: opt.userdata ?? '(electron default)',
  cdpPort: opt.port || null, cdpReady: !!cdp,
  cdpVersion: cdp, exitSeen: false,
}
writeFileSync(`${runDir}/meta.json`, JSON.stringify(meta, null, 2))

console.log(`pid=${child.pid} cdpReady=${!!cdp} home=${meta.dshHome}`)
if (cdp) {
  console.log(`cdp version: Browser=${cdp.Browser} protocol=${cdp['Protocol-Version']}`)
  for (const t of targets) console.log(`  target ${t.type} ${t.url} :: ${t.title}`)
}
console.log(`host-child-argv: ${hostLine.slice(0, 400)}`)
console.log(`stdout bytes=${statSync(stdoutPath).size} stderr bytes=${statSync(stderrPath).size}`)
if (opt.hold > 0) {
  const { promise, resolve } = Promise.withResolvers<string>()
  setTimeout(() => child.once('exit', (c, sig) => resolve(`${c}/${sig}`)), opt.hold * 1000)
  const code = await promise
  meta.exitSeen = true
  meta.exitCode = code
  writeFileSync(`${runDir}/meta.json`, JSON.stringify(meta, null, 2))
  console.log(`held ${opt.hold}s, child exit=${code}`)
}

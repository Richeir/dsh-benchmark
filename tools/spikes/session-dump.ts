#!/usr/bin/env node
// CLI over tools/spikes/session-reader.ts: index DSH session records.
//
//   node tools/spikes/session-dump.ts [--home <DSH_HOME>] [--since <ISO>]
//        [--contains <text>] [--slug <substring>] [--records <N>]
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { scanSession, sessionFiles } from './session-reader.ts'
import type { SessionScan } from './types.ts'

interface DumpOpt {
  home: string
  since: number
  contains: string | null
  slug: string | null
  records: number
}

const argv = process.argv.slice(2)
const opt: DumpOpt = { home: process.env.DSH_HOME ?? join(homedir(), '.dsh'), since: 0, contains: null, slug: null, records: 0 }
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--home') opt.home = argv[++i]
  else if (a === '--since') opt.since = Date.parse(argv[++i])
  else if (a === '--contains') opt.contains = argv[++i]
  else if (a === '--slug') opt.slug = argv[++i]
  else if (a === '--records') opt.records = Number(argv[++i])
  else { console.error(`unknown flag: ${a}`); process.exit(2) }
}

const out: (SessionScan & { slug: string; session: string; path: string; mtime: string })[] = []
for (const f of sessionFiles(opt.home, { slugFilter: opt.slug })) {
  if (opt.since && f.mtimeMs < opt.since) continue
  const scan = scanSession(f.path, { sinceMs: opt.since, contains: opt.contains })
  out.push({ slug: f.slug, session: f.session, path: f.path, mtime: new Date(f.mtimeMs).toISOString(), ...scan })
}
console.log(JSON.stringify(out, null, 2))

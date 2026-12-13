// Reader for DSH session records: sessions/<cwd-slug>/session-<uuid>/session.v4.jsonl.zstd
//
// The file is a sequence of *independent* zstd frames (one append per batch), so
// zlib.zstdDecompressSync on the whole buffer returns only the first frame. Split
// on the frame magic and decompress per frame.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import type { FrameError, SessionFileRef, SessionRecord, SessionScan } from './types.ts'

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const

export interface FramesResult {
  text: string
  /** Number of zstd frames decoded; 0 when the file is plain jsonl. */
  frames: number
  frameErrors: FrameError[]
  plain: boolean
}

export function decompressFrames(buf: Buffer): FramesResult {
  const offs: number[] = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i)
  }
  if (!offs.length) return { text: buf.toString('utf8'), frames: 0, frameErrors: [], plain: true }
  const parts: string[] = []
  const frameErrors: FrameError[] = []
  offs.forEach((start, k) => {
    const end = offs[k + 1] ?? buf.length
    try { parts.push(zstdDecompressSync(buf.subarray(start, end)).toString('utf8')) } catch (e) { frameErrors.push({ frame: k, error: String((e as Error).message ?? e) }) }
  })
  return { text: parts.join(''), frames: offs.length, frameErrors, plain: false }
}

export interface SessionFileContent {
  records: SessionRecord[]
  unparsable: number
  /** zstd frames reported for the file (1 for a plain jsonl file). */
  frames: number
  frameErrors: FrameError[]
}

export function readSessionFile(path: string): SessionFileContent {
  const res = decompressFrames(readFileSync(path))
  const records: SessionRecord[] = []
  let unparsable = 0
  for (const line of res.text.split('\n')) {
    if (!line.trim()) continue
    try { records.push(JSON.parse(line) as SessionRecord) } catch { unparsable++ }
  }
  return { records, unparsable, frames: res.plain ? 1 : res.frames, frameErrors: res.frameErrors }
}

/** Summarise one session file for E2E verdicts: record types, agent preset
 *  selections, permission/sandbox modes and the seq/time range. */
export function scanSession(path: string, { sinceMs = 0, contains = null }: { sinceMs?: number; contains?: string | null } = {}): SessionScan {
  const { records, unparsable, frames, frameErrors } = readSessionFile(path)
  const recordTypes: Record<string, number> = {}
  const agentPresetSelections: SessionScan['agentPresetSelections'] = []
  const permissionPresets: (string | null)[] = []
  const sandboxModes: unknown[] = []
  let firstTime: number | null = null
  let lastTime: number | null = null
  let maxSeq = -1
  for (const r of records) {
    const t = r.type ?? r.kind ?? '?'
    recordTypes[t] = (recordTypes[t] ?? 0) + 1
    if (typeof r.seq === 'number' && r.seq > maxSeq) maxSeq = r.seq
    if (typeof r.time === 'number') { if (firstTime === null) firstTime = r.time; lastTime = r.time }
    if (t === 'agent-preset/selected' && (r.time ?? 0) >= sinceMs) agentPresetSelections.push({ seq: r.seq ?? null, time: r.time ?? null, agentPreset: r.data?.agentPreset ?? null })
    if (t === 'permission/preset' && (r.time ?? 0) >= sinceMs) permissionPresets.push(r.data?.preset ?? null)
    if (t === 'sandbox/mode' && (r.time ?? 0) >= sinceMs) sandboxModes.push(r.data?.mode ?? r.data ?? null)
  }
  const raw = JSON.stringify(records)
  return {
    bytes: statSync(path).size, records: records.length, unparsable, zstdFrames: frames, frameErrors,
    recordTypes, maxSeq, firstTime, lastTime,
    agentPresetSelections, permissionPresets, sandboxModes,
    containsText: contains ? raw.includes(contains) : null,
  }
}

/** Every session file under `<home>/sessions`, newest first. */
export function sessionFiles(home: string, { slugFilter = null }: { slugFilter?: string | null } = {}): SessionFileRef[] {
  const root = join(home, 'sessions')
  const out: SessionFileRef[] = []
  let slugs: string[]
  try { slugs = readdirSync(root) } catch { return out }
  for (const slug of slugs) {
    if (slugFilter && !slug.includes(slugFilter)) continue
    const dir = join(root, slug)
    let sessions: string[]
    try { sessions = readdirSync(dir) } catch { continue }
    for (const s of sessions) {
      const f = join(dir, s, 'session.v4.jsonl.zstd')
      try { out.push({ slug, session: s, path: f, mtimeMs: statSync(f).mtimeMs }) } catch {}
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out
}

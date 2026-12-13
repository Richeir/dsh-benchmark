#!/usr/bin/env node
// Minimal read-only Electron .asar reader for the desktop E2E spikes.
// Usage:
//   node tools/spikes/asar.ts list  [pathPrefix]
//   node tools/spikes/asar.ts find  <pathRegex>
//   node tools/spikes/asar.ts cat   <path>
//   node tools/spikes/asar.ts grep  <regex> [pathPrefix]
import { open } from 'node:fs/promises'
import process from 'node:process'

const ASAR = process.env.DSH_ASAR ?? 'D:\\Software\\DeepSeek Harness\\resources\\app.asar'

/** asar index node: a directory carries `files`, a leaf carries offset/size. */
interface AsarNode {
  files?: Record<string, AsarNode>
  offset?: string
  size?: number
  unpacked?: boolean
}

interface AsarFile {
  path: string
  size: number
  offset: number
  unpacked: boolean
}

async function loadIndex(): Promise<{ header: AsarNode; base: number }> {
  const fh = await open(ASAR, 'r')
  try {
    const head = Buffer.alloc(8)
    await fh.read(head, 0, 8, 0)
    const blockSize = head.readUInt32LE(4)
    const block = Buffer.alloc(blockSize)
    await fh.read(block, 0, blockSize, 8)
    const strLen = block.readUInt32LE(4)
    const header = JSON.parse(block.subarray(8, 8 + strLen).toString('utf8')) as AsarNode
    return { header, base: 8 + blockSize }
  } finally {
    await fh.close()
  }
}

function walk(node: AsarNode, prefix: string, out: AsarFile[]): AsarFile[] {
  for (const [name, meta] of Object.entries(node.files ?? {})) {
    const p = prefix ? `${prefix}/${name}` : name
    if (meta.files) walk(meta, p, out)
    else out.push({ path: p, size: meta.size ?? 0, offset: Number(meta.offset ?? 0), unpacked: !!meta.unpacked })
  }
  return out
}

const [, , cmd, arg] = process.argv
const { header, base } = await loadIndex()
const all = walk(header, '', [])

const read = async (f: AsarFile): Promise<Buffer> => {
  const fh = await open(ASAR, 'r')
  try {
    const buf = Buffer.alloc(f.size)
    await fh.read(buf, 0, f.size, base + f.offset)
    return buf
  } finally {
    await fh.close()
  }
}

if (cmd === 'list') {
  const pre = process.argv[3] ?? ''
  for (const f of all.filter((f) => f.path.startsWith(pre))) console.log(`${f.size}\t${f.path}`)
} else if (cmd === 'find') {
  const re = new RegExp(arg, 'i')
  for (const f of all.filter((f) => re.test(f.path))) console.log(`${f.size}\t${f.path}`)
} else if (cmd === 'cat') {
  const f = all.find((f) => f.path === arg)
  if (!f) { console.error(`not found: ${arg}`); process.exit(2) }
  process.stdout.write(await read(f))
} else if (cmd === 'grep') {
  const re = new RegExp(arg)
  const pre = process.argv[3] ?? ''
  const fh = await open(ASAR, 'r')
  let hits = 0
  try {
    for (const f of all.filter((f) => f.path.startsWith(pre) && /\.(js|mjs|cjs|ts|tsx|jsx|json|css|html|ya?ml|md|svg)$/i.test(f.path) && f.size < 20_000_000)) {
      const b = Buffer.alloc(f.size)
      await fh.read(b, 0, f.size, base + f.offset)
      const text = b.toString('utf8')
      if (!re.test(text)) continue
      for (const [i, line] of text.split('\n').entries()) {
        if (re.test(line)) { console.log(`${f.path}:${i + 1}:${line.slice(0, 240)}`); hits++ }
      }
    }
  } finally {
    await fh.close()
  }
  if (!hits) { console.error(`no match: ${arg}`); process.exit(1) }
} else {
  console.error('cmd: list|find|cat|grep')
  process.exit(2)
}

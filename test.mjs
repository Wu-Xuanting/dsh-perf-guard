import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { slimLargeText, slimMessagesImmutable, apply } from './index.js'

const deepFreeze = (obj) => {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj
  Object.freeze(obj)
  for (const v of Object.values(obj)) deepFreeze(v)
  return obj
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perf-guard-test-'))

// 1. Oversized multi-line Maven-like log
const bigLog = Array.from({ length: 1200 }, (_, i) =>
  i === 500
    ? '[ERROR] Failed to execute goal: Could not resolve dependencies for pif_server'
    : i === 501
      ? 'Caused by: java.net.UnknownHostException: git.szkingdom.com'
      : `[INFO] Building module-${i} ... downloading artifact-${i}.jar padding-to-simulate-real-maven-log`,
).join('\n')
const res = slimLargeText(bigLog, { cacheDir: tmpDir, maxTextBytes: 16 * 1024, label: 'maven' })
assert.equal(res.changed, true)
assert.ok(fs.existsSync(res.filePath))
assert.ok(res.slimmedBytes < res.bytes * 0.2)
assert.match(res.text, /Could not resolve dependencies/)
assert.match(res.text, /UnknownHostException/)

// 2. Oversized single-line JSON (200 KB) must shrink dramatically
const singleLine = 'x'.repeat(200 * 1024)
const resSingle = slimLargeText(singleLine, { cacheDir: tmpDir, maxTextBytes: 16 * 1024, label: 'single' })
assert.equal(resSingle.changed, true)
assert.ok(resSingle.slimmedBytes < 2048, `single line too big: ${resSingle.slimmedBytes}`)

// 3. Content-hash dedup writes only 1 file for identical inputs
const resDup = slimLargeText(singleLine, { cacheDir: tmpDir, maxTextBytes: 16 * 1024, label: 'single' })
assert.equal(resDup.filePath, resSingle.filePath)

// 4. Deep-frozen DSH 0.3.0-rc.5 message through agent/pre-step
const agentHandlers = new Map()
const rootHandlers = new Map()
const mockAgent = {
  ctx: {
    on(event, fn) {
      agentHandlers.set(event, fn)
      return () => agentHandlers.delete(event)
    },
    effect(fn) {
      fn()
    },
  },
}
const mockCtx = {
  on(event, fn) {
    rootHandlers.set(event, fn)
  },
  logger() {
    return { info() {}, warn() {} }
  },
}
apply(mockCtx, { cacheDir: tmpDir, maxTextBytes: 16 * 1024 })
rootHandlers.get('agent/created')({ agent: mockAgent })

const frozenMessages = deepFreeze([
  { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: bigLog }] },
])
const decision = await agentHandlers.get('agent/pre-step')(
  { messages: frozenMessages },
  async () => ({ action: 'proceed', messages: frozenMessages }),
)
assert.ok(decision && decision.messages !== frozenMessages, 'must return new messages array')
assert.equal(decision.messages[0].id, 'u1')
assert.deepEqual(decision.messages[0].source, { kind: 'user' })
assert.match(decision.messages[0].content[0].text, /offloaded oversized user/)
assert.equal(frozenMessages[0].content[0].text, bigLog, 'original frozen message must stay untouched')

fs.rmSync(tmpDir, { recursive: true, force: true })
console.log(
  `OK v0.2.0: log ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB, 200KB single-line -> ${(resSingle.slimmedBytes / 1024).toFixed(2)} KB, deep-frozen pre-step verified.`,
)

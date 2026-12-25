import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { slimLargeText, LoopTracker, apply } from './index.js'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perf-guard-test-'))

// 1. Test oversized Maven-like log offloading
const lines = Array.from({ length: 1200 }, (_, i) =>
  i === 500
    ? '[ERROR] Failed to execute goal: Could not resolve dependencies for pif_server'
    : i === 501
      ? 'Caused by: java.net.UnknownHostException: git.szkingdom.com'
      : `[INFO] Building module-${i} ... downloading artifact-${i}.jar padding-to-simulate-real-maven-log`,
)
const bigLog = lines.join('\n')
const res = slimLargeText(bigLog, { cacheDir: tmpDir, maxTextBytes: 16 * 1024, label: 'maven' })

assert.equal(res.changed, true)
assert.ok(fs.existsSync(res.filePath), 'offloaded file must exist')
assert.ok(res.slimmedBytes < res.bytes * 0.2, `expected >80% reduction, got ${res.slimmedBytes}/${res.bytes}`)
assert.match(res.text, /Could not resolve dependencies/)
assert.match(res.text, /UnknownHostException/)

// 2. Test small text untouched
const small = slimLargeText('hello world', { cacheDir: tmpDir })
assert.equal(small.changed, false)

// 3. Test LoopTracker step & repeat warnings
const tracker = new LoopTracker({ stepWarnThreshold: 3, repeatWarnThreshold: 2 })
assert.equal(tracker.onStep(), null)
assert.equal(tracker.onStep(), null)
assert.match(tracker.onStep() || '', /reached 3 steps/)
assert.equal(tracker.onToolCall('read', '{"file_path":"a.md"}'), null)
assert.match(tracker.onToolCall('read', '{"file_path":"a.md"}') || '', /Repeated tool call/)

// 4. Test tool/result hook offloading via mock Cordis ctx
const handlers = new Map()
const mockCtx = {
  on(event, fn) {
    handlers.set(event, fn)
  },
  logger() {
    return { info() {}, warn() {} }
  },
}
apply(mockCtx, { cacheDir: tmpDir, maxTextBytes: 16 * 1024 })
const toolPayload = {
  name: 'grep',
  message: { content: [{ type: 'text', text: bigLog }] },
}
handlers.get('tool/result')(toolPayload)
assert.match(toolPayload.message.content[0].text, /offloaded oversized tool-grep/)
assert.ok(toolPayload.message.content[0].text.length < bigLog.length * 0.2)

fs.rmSync(tmpDir, { recursive: true, force: true })
console.log(
  `OK: offloaded ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB (${((1 - res.slimmedBytes / res.bytes) * 100).toFixed(1)}% saved), extracted ${res.errorCount} error lines, tool/result hook verified.`,
)

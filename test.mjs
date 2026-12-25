import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { slimLargeText, LoopTracker, apply } from './index.js'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perf-guard-test-'))

// 1. Oversized Maven-like log offloading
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
assert.ok(fs.existsSync(res.filePath))
assert.ok(res.slimmedBytes < res.bytes * 0.2)
assert.match(res.text, /Could not resolve dependencies/)
assert.match(res.text, /UnknownHostException/)

// 2. Oversized AGENTS.md outline offloading
const bigAgents = Array.from({ length: 400 }, (_, i) =>
  i % 50 === 0 ? `## Section ${i}` : `Some detailed instruction line ${i} padding-text-for-agents-md`,
).join('\n')
const resAgents = slimLargeText(bigAgents, {
  cacheDir: tmpDir,
  maxInstructionsBytes: 12 * 1024,
  isInstructions: true,
  label: 'agent-instructions',
})
assert.equal(resAgents.changed, true)
assert.match(resAgents.text, /Outline \(/)
assert.match(resAgents.text, /## Section 0/)

// 3. Real DSH 0.3.0-rc.5 hook simulation: agent/created -> agent/pre-step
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
apply(mockCtx, { cacheDir: tmpDir, maxTextBytes: 16 * 1024, stepWarnThreshold: 3 })
rootHandlers.get('agent/created')({ agent: mockAgent })

const messages = [
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'fix it' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'step 1' }] },
  { role: 'tool', content: [{ type: 'text', text: bigLog }] },
  { role: 'assistant', content: [{ type: 'text', text: 'step 2' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'step 3' }] },
]
let nextCalled = false
await agentHandlers.get('agent/pre-step')({ messages }, () => {
  nextCalled = true
})
assert.equal(nextCalled, true)
assert.match(messages[2].content[0].text, /offloaded oversized tool-result/)
assert.match(messages[messages.length - 1].content[0].text, /reached 3 assistant steps/)

fs.rmSync(tmpDir, { recursive: true, force: true })
console.log(
  `OK: log ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB, AGENTS.md ${(resAgents.bytes / 1024).toFixed(1)} KB -> ${(resAgents.slimmedBytes / 1024).toFixed(1)} KB, agent/pre-step hook verified.`,
)

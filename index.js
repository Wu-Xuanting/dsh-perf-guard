import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

export const name = 'dsh-perf-guard'

export const DEFAULT_CONFIG = {
  /** Offload user text or tool output larger than this many UTF-8 bytes */
  maxTextBytes: 16 * 1024,
  /** Number of leading lines to keep in preview */
  headLines: 20,
  /** Number of trailing lines to keep in preview */
  tailLines: 30,
  /** Maximum deduplicated error/highlight lines to keep */
  maxErrorLines: 40,
  /** Warn when a single turn reaches this many steps */
  stepWarnThreshold: 12,
  /** Warn when the same tool+target signature repeats this many times in a turn */
  repeatWarnThreshold: 3,
  /** Directory to store offloaded oversized inputs */
  cacheDir: path.join(os.homedir(), '.dsh', 'cache', 'dsh-perf-guard'),
}

const ERROR_LINE_RE =
  /(\[ERROR\]|\b(ERROR|FATAL|FAILURE|BUILD FAILURE|Exception|Traceback|SyntaxError|TypeError|ReferenceError|ENOENT|ECONNREFUSED|Could not resolve|Could not find|Cannot find)\b|Caused by:)/i

/**
 * Extract unique error-like lines from large text while preserving order.
 */
export function extractErrorLines(lines, maxLines = DEFAULT_CONFIG.maxErrorLines) {
  const seen = new Set()
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!ERROR_LINE_RE.test(raw)) continue
    const key = raw.trim().slice(0, 200)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(`L${i + 1}: ${raw.slice(0, 280)}`)
    if (out.length >= maxLines) break
  }
  return out
}

/**
 * Persist oversized text to disk and return a compact digest suitable for LLM context.
 */
export function slimLargeText(text, options = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...options }
  if (typeof text !== 'string') return { changed: false, text }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= cfg.maxTextBytes) return { changed: false, text, bytes }

  const label = cfg.label || 'input'
  fs.mkdirSync(cfg.cacheDir, { recursive: true })
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 10)
  const filePath = path.join(cfg.cacheDir, `${Date.now()}-${label}-${hash}.log`)
  fs.writeFileSync(filePath, text, 'utf8')

  const lines = text.split(/\r?\n/)
  const head = lines.slice(0, cfg.headLines).join('\n')
  const tail = lines.slice(Math.max(cfg.headLines, lines.length - cfg.tailLines)).join('\n')
  const errors = extractErrorLines(lines, cfg.maxErrorLines)
  const kb = (bytes / 1024).toFixed(1)

  const parts = [
    `[dsh-perf-guard: offloaded oversized ${label}]`,
    `Original size: ${kb} KB (${lines.length} lines). Full content saved to: ${filePath}`,
    `Use read (with line range) or grep on that file if you need more details.`,
    '',
    `--- Head (${Math.min(cfg.headLines, lines.length)} lines) ---`,
    head,
  ]

  if (errors.length > 0) {
    parts.push('', `--- Key error lines (${errors.length} deduplicated) ---`, errors.join('\n'))
  }

  if (lines.length > cfg.headLines) {
    parts.push('', `--- Tail (${Math.min(cfg.tailLines, lines.length)} lines) ---`, tail)
  }

  const slimmed = parts.join('\n')
  return {
    changed: true,
    text: slimmed,
    bytes,
    slimmedBytes: Buffer.byteLength(slimmed, 'utf8'),
    filePath,
    lineCount: lines.length,
    errorCount: errors.length,
  }
}

/**
 * Track per-turn steps and repeated tool calls to emit concise convergence reminders.
 */
export class LoopTracker {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config }
    this.reset()
  }

  reset() {
    this.steps = 0
    this.toolCalls = 0
    this.warnedStep = false
    this.sigCounts = new Map()
    this.warnedSigs = new Set()
  }

  onStep() {
    this.steps += 1
    if (!this.warnedStep && this.steps >= this.cfg.stepWarnThreshold) {
      this.warnedStep = true
      return `<system-reminder>[dsh-perf-guard] This turn has reached ${this.steps} steps (${this.toolCalls} tool calls). Stop small serial probes: summarize what you know, batch remaining checks, or ask the user to narrow scope.</system-reminder>`
    }
    return null
  }

  onToolCall(toolName, args) {
    this.toolCalls += 1
    let target = ''
    try {
      const obj = typeof args === 'string' ? JSON.parse(args) : args
      if (obj && typeof obj === 'object') {
        target = obj.file_path || obj.path || obj.command || obj.pattern || ''
      }
    } catch {
      target = String(args || '').slice(0, 120)
    }
    const sig = `${toolName}:${String(target).slice(0, 120)}`
    const count = (this.sigCounts.get(sig) || 0) + 1
    this.sigCounts.set(sig, count)
    if (!this.warnedSigs.has(sig) && count >= this.cfg.repeatWarnThreshold) {
      this.warnedSigs.add(sig)
      return `<system-reminder>[dsh-perf-guard] Repeated tool call detected (${count}x): ${sig}. Avoid re-reading/re-grepping the same target; synthesize existing results or narrow your query.</system-reminder>`
    }
    return null
  }
}

/**
 * Cordis plugin entry point for DeepSeek Harness.
 */
export function apply(ctx, userConfig = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...userConfig }
  const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : console
  const tracker = new LoopTracker(cfg)

  const safeOn = (event, handler) => {
    try {
      if (typeof ctx.on === 'function') {
        ctx.on(event, handler)
      }
    } catch (err) {
      logger.warn?.(`[${name}] failed to hook event ${event}:`, err?.message || err)
    }
  }

  // Turn/step/tool lifecycle hooks (gracefully no-op if a runtime uses a different event name)
  safeOn('turn/start', () => tracker.reset())
  safeOn('step/start', () => {
    const reminder = tracker.onStep()
    if (reminder) logger.info?.(reminder)
  })
  safeOn('tool/call', (payload) => {
    const toolName = payload?.name || payload?.toolName || 'unknown'
    const args = payload?.arguments ?? payload?.input ?? ''
    const reminder = tracker.onToolCall(toolName, args)
    if (reminder) logger.info?.(reminder)
  })

  // Guard oversized user text before it enters the model context
  const slimContentParts = (content, label) => {
    if (!Array.isArray(content)) return
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const res = slimLargeText(part.text, { ...cfg, label })
        if (res.changed) {
          part.text = res.text
          logger.info?.(
            `[${name}] offloaded ${label} ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB (${res.filePath})`,
          )
        }
      }
    }
  }

  safeOn('user/message', (payload) => {
    slimContentParts(payload?.content, 'user-paste')
  })

  // Guard oversized tool results (replaces dsh-context-guard pruning)
  safeOn('tool/result', (payload) => {
    const toolName = payload?.name || payload?.meta?.toolName || 'tool'
    slimContentParts(payload?.message?.content ?? payload?.content, `tool-${toolName}`)
  })

  logger.info?.(
    `[${name}] active (maxTextBytes=${cfg.maxTextBytes}, stepWarn=${cfg.stepWarnThreshold}, repeatWarn=${cfg.repeatWarnThreshold})`,
  )
}

export default { name, apply }

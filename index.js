import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

export const name = 'dsh-perf-guard'

export const DEFAULT_CONFIG = {
  /** Offload user text or tool output larger than this many UTF-8 bytes */
  maxTextBytes: 16 * 1024,
  /** Offload oversized AGENTS.md / agent-instructions larger than this */
  maxInstructionsBytes: 12 * 1024,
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

const MARKER_PREFIX = '[dsh-perf-guard: offloaded'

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
 * Extract Markdown heading outline for oversized AGENTS.md / instructions.
 */
export function extractHeadings(lines, maxHeadings = 50) {
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,4}\s+\S/.test(lines[i])) {
      out.push(`L${i + 1}: ${lines[i].trim().slice(0, 140)}`)
      if (out.length >= maxHeadings) break
    }
  }
  return out
}

/**
 * Persist oversized text to disk and return a compact digest suitable for LLM context.
 */
export function slimLargeText(text, options = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...options }
  if (typeof text !== 'string' || text.startsWith(MARKER_PREFIX)) {
    return { changed: false, text }
  }
  const threshold = cfg.isInstructions ? cfg.maxInstructionsBytes : cfg.maxTextBytes
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= threshold) return { changed: false, text, bytes }

  const label = cfg.label || 'input'
  fs.mkdirSync(cfg.cacheDir, { recursive: true })
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 10)
  const filePath = path.join(cfg.cacheDir, `${Date.now()}-${label}-${hash}.log`)
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, text, 'utf8')
  }

  const lines = text.split(/\r?\n/)
  const head = lines.slice(0, cfg.headLines).join('\n')
  const tail = lines.slice(Math.max(cfg.headLines, lines.length - cfg.tailLines)).join('\n')
  const kb = (bytes / 1024).toFixed(1)

  const parts = [
    `${MARKER_PREFIX} oversized ${label}]`,
    `Original size: ${kb} KB (${lines.length} lines). Full content saved to: ${filePath}`,
    `Use read (with line range) or grep on that file if you need more details.`,
    '',
    `--- Head (${Math.min(cfg.headLines, lines.length)} lines) ---`,
    head,
  ]

  if (cfg.isInstructions) {
    const headings = extractHeadings(lines)
    if (headings.length > 0) {
      parts.push('', `--- Outline (${headings.length} headings) ---`, headings.join('\n'))
    }
  } else {
    const errors = extractErrorLines(lines, cfg.maxErrorLines)
    if (errors.length > 0) {
      parts.push('', `--- Key error lines (${errors.length} deduplicated) ---`, errors.join('\n'))
    }
    if (lines.length > cfg.headLines) {
      parts.push('', `--- Tail (${Math.min(cfg.tailLines, lines.length)} lines) ---`, tail)
    }
  }

  const slimmed = parts.join('\n')
  return {
    changed: true,
    text: slimmed,
    bytes,
    slimmedBytes: Buffer.byteLength(slimmed, 'utf8'),
    filePath,
    lineCount: lines.length,
  }
}

/**
 * Slim oversized text parts in a message array in place.
 */
export function slimMessages(messages, cfg, logger) {
  if (!Array.isArray(messages)) return 0
  let count = 0
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue
    const role = msg.role || 'unknown'
    const kind = msg.source?.kind
    const isInstructions = kind === 'agent-instructions'
    const label = isInstructions ? 'agent-instructions' : role === 'tool' ? 'tool-result' : role
    for (const part of msg.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const res = slimLargeText(part.text, { ...cfg, label, isInstructions })
        if (res.changed) {
          part.text = res.text
          count += 1
          logger?.info?.(
            `[${name}] offloaded ${label} ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB (${res.filePath})`,
          )
        }
      }
    }
  }
  return count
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
 * Count steps/tools since the last real user message and build a convergence reminder if needed.
 */
export function buildLoopReminder(messages, cfg) {
  if (!Array.isArray(messages)) return null
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role === 'user' && (!m.source?.kind || m.source.kind === 'user')) {
      lastUserIdx = i
      break
    }
  }
  const slice = messages.slice(lastUserIdx + 1)
  const steps = slice.filter((m) => m?.role === 'assistant').length
  if (steps >= cfg.stepWarnThreshold) {
    return `<system-reminder>[dsh-perf-guard] This turn has reached ${steps} assistant steps. Stop small serial probes: summarize what you know, batch remaining checks, or ask the user to narrow scope.</system-reminder>`
  }
  return null
}

/**
 * Cordis plugin entry point for DeepSeek Harness (0.3.0-rc.5+).
 */
export function apply(ctx, userConfig = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...userConfig }
  const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : console

  const attachToAgent = (agent) => {
    const targetCtx = agent?.ctx || ctx
    const register = () =>
      targetCtx.on('agent/pre-step', async (payload, next) => {
        try {
          const messages = payload?.messages
          if (Array.isArray(messages)) {
            slimMessages(messages, cfg, logger)
            const reminder = buildLoopReminder(messages, cfg)
            if (reminder) {
              const already = messages.some(
                (m) =>
                  Array.isArray(m?.content) &&
                  m.content.some((p) => typeof p?.text === 'string' && p.text.includes('[dsh-perf-guard] This turn has reached')),
              )
              if (!already) {
                messages.push({ role: 'user', content: [{ type: 'text', text: reminder }] })
                logger.info?.(`[${name}] injected step-limit reminder`)
              }
            }
          }
        } catch (err) {
          logger.warn?.(`[${name}] pre-step guard error:`, err?.message || err)
        }
        return typeof next === 'function' ? next() : undefined
      })

    if (typeof targetCtx.effect === 'function') {
      targetCtx.effect(() => {
        const stop = register()
        return () => {
          if (typeof stop === 'function') stop()
        }
      }, `${name}: pre-step guard`)
    } else {
      register()
    }
  }

  ctx.on('agent/created', ({ agent }) => attachToAgent(agent))

  logger.info?.(
    `[${name}] active via agent/created -> agent/pre-step (maxTextBytes=${cfg.maxTextBytes}, maxInstructionsBytes=${cfg.maxInstructionsBytes}, stepWarn=${cfg.stepWarnThreshold})`,
  )
}

export default { name, apply }

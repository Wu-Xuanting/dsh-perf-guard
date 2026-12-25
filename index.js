import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

export const name = 'dsh-perf-guard'

export const DEFAULT_CONFIG = {
  /** Offload user text larger than this many UTF-8 bytes */
  maxTextBytes: 16 * 1024,
  /** Offload oversized AGENTS.md / agent-instructions larger than this */
  maxInstructionsBytes: 12 * 1024,
  /** Max characters kept from any single preview line */
  maxLineChars: 280,
  /** Number of leading lines to keep in preview */
  headLines: 20,
  /** Number of trailing lines to keep in preview */
  tailLines: 30,
  /** Maximum deduplicated error/highlight lines to keep */
  maxErrorLines: 40,
  /** Hard byte cap for the generated digest preview */
  maxPreviewBytes: 6 * 1024,
  /** Directory to store offloaded oversized inputs (content-hashed for dedup) */
  cacheDir: path.join(os.homedir(), '.dsh', 'cache', 'dsh-perf-guard'),
}

const ERROR_LINE_RE =
  /(\[ERROR\]|\b(ERROR|FATAL|FAILURE|BUILD FAILURE|Exception|Traceback|SyntaxError|TypeError|ReferenceError|ENOENT|ECONNREFUSED|Could not resolve|Could not find|Cannot find)\b|Caused by:)/i

const MARKER_PREFIX = '[dsh-perf-guard: offloaded'

function clipLine(line, maxChars) {
  if (line.length <= maxChars) return line
  return `${line.slice(0, maxChars)}… (+${line.length - maxChars} chars)`
}

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj
  Object.freeze(obj)
  for (const val of Object.values(obj)) deepFreeze(val)
  return obj
}

/**
 * Extract unique error-like lines from large text while preserving order.
 */
export function extractErrorLines(
  lines,
  maxLines = DEFAULT_CONFIG.maxErrorLines,
  maxLineChars = DEFAULT_CONFIG.maxLineChars,
) {
  const seen = new Set()
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!ERROR_LINE_RE.test(raw)) continue
    const key = raw.trim().slice(0, 200)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(`L${i + 1}: ${clipLine(raw, maxLineChars)}`)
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
      out.push(`L${i + 1}: ${clipLine(lines[i].trim(), 140)}`)
      if (out.length >= maxHeadings) break
    }
  }
  return out
}

/**
 * Persist oversized text to disk (content-hashed, deduplicated) and return a compact digest.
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
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
  const filePath = path.join(cfg.cacheDir, `${label}-${hash}.log`)
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 })
  }

  const lines = text.split(/\r?\n/)
  const head = lines.slice(0, cfg.headLines).map((l) => clipLine(l, cfg.maxLineChars)).join('\n')
  const tail = lines
    .slice(Math.max(cfg.headLines, lines.length - cfg.tailLines))
    .map((l) => clipLine(l, cfg.maxLineChars))
    .join('\n')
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
    const errors = extractErrorLines(lines, cfg.maxErrorLines, cfg.maxLineChars)
    if (errors.length > 0) {
      parts.push('', `--- Key error lines (${errors.length} deduplicated) ---`, errors.join('\n'))
    }
    if (lines.length > cfg.headLines) {
      parts.push('', `--- Tail (${Math.min(cfg.tailLines, lines.length)} lines) ---`, tail)
    }
  }

  let slimmed = parts.join('\n')
  if (Buffer.byteLength(slimmed, 'utf8') > cfg.maxPreviewBytes) {
    slimmed = slimmed.slice(0, cfg.maxPreviewBytes) + `\n…[preview truncated; read full file: ${filePath}]`
  }

  const slimmedBytes = Buffer.byteLength(slimmed, 'utf8')
  // Only replace if it actually saves meaningful space
  if (slimmedBytes >= bytes * 0.9) {
    return { changed: false, text, bytes }
  }

  return {
    changed: true,
    text: slimmed,
    bytes,
    slimmedBytes,
    filePath,
    lineCount: lines.length,
  }
}

/**
 * Return a new array of messages with oversized text parts replaced immutably.
 * Works safely with deep-frozen DSH 0.3.0-rc.5 messages.
 */
export function slimMessagesImmutable(messages, cfg, logger) {
  if (!Array.isArray(messages)) return { changed: false, messages }
  let anyChanged = false
  const nextMessages = messages.map((msg) => {
    if (!msg || !Array.isArray(msg.content)) return msg
    const kind = msg.source?.kind
    const isInstructions = kind === 'agent-instructions'
    const label = isInstructions ? 'agent-instructions' : msg.role || 'user'

    let msgChanged = false
    const nextContent = msg.content.map((part) => {
      if (part?.type !== 'text' || typeof part.text !== 'string') return part
      const res = slimLargeText(part.text, { ...cfg, label, isInstructions })
      if (!res.changed) return part
      msgChanged = true
      anyChanged = true
      logger?.info?.(
        `[${name}] offloaded ${label} ${(res.bytes / 1024).toFixed(1)} KB -> ${(res.slimmedBytes / 1024).toFixed(1)} KB (${res.filePath})`,
      )
      return { ...part, text: res.text }
    })

    if (!msgChanged) return msg
    return deepFreeze({ ...msg, content: nextContent })
  })

  return { changed: anyChanged, messages: anyChanged ? nextMessages : messages }
}

/**
 * Cordis plugin entry point for DeepSeek Harness (0.3.0-rc.5+).
 * Handles immutable offloading of oversized user pastes and agent-instructions
 * in agent/pre-step. Tool-result offloading and repeat-tool reminders are left
 * to DSH built-ins (dsh-spill-policy/local and dsh-repeat-tool-reminder).
 */
export function apply(ctx, userConfig = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...userConfig }
  const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : console

  const attachToAgent = (agent) => {
    try {
      const targetCtx = agent?.ctx || ctx
      const register = () =>
        targetCtx.on('agent/pre-step', async (payload, next) => {
          const decision = typeof next === 'function' ? await next() : undefined
          try {
            const sourceMessages = decision?.messages ?? payload?.messages
            if (!Array.isArray(sourceMessages)) return decision
            const { changed, messages } = slimMessagesImmutable(sourceMessages, cfg, logger)
            if (!changed) return decision
            return decision ? { ...decision, messages } : { messages }
          } catch (err) {
            logger.warn?.(`[${name}] pre-step guard error:`, err?.message || err)
            return decision
          }
        })

      if (typeof targetCtx.effect === 'function') {
        targetCtx.effect(() => {
          const stop = register()
          return () => {
            if (typeof stop === 'function') stop()
          }
        }, `${name}: immutable pre-step guard`)
      } else {
        register()
      }
    } catch (err) {
      logger.warn?.(`[${name}] failed to attach to agent:`, err?.message || err)
    }
  }

  ctx.on('agent/created', ({ agent }) => attachToAgent(agent))

  logger.info?.(
    `[${name}] v0.2.0 active (maxTextBytes=${cfg.maxTextBytes}, maxInstructionsBytes=${cfg.maxInstructionsBytes}, maxLineChars=${cfg.maxLineChars})`,
  )
}

export default { name, apply }

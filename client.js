/**
 * dsh-perf-guard client half (Codex-style long-paste-to-document UX).
 * Pure ESM + DOM, zero build step, zero framework/runtime version coupling.
 */

window.__ModuleLoader__.load({
  id: 'dsh-perf-guard',
  factory: () => {
    const name = 'dsh-perf-guard-client'
    const inject = []

const DEFAULT_MIN_LINES = 20
const DEFAULT_MIN_BYTES = 2 * 1024

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function makeDocName(index, lineCount) {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `pasted-${index}-${stamp}-${lineCount}lines.txt`
}

function insertTextAtCursor(el, text) {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    const next = el.value.slice(0, start) + text + el.value.slice(end)
    const proto = Object.getPrototypeOf(el)
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(el, next)
    else el.value = next
    el.selectionStart = el.selectionEnd = start + text.length
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  if (el.isContentEditable) {
    document.execCommand?.('insertText', false, text)
  }
}

function ensureStyles() {
  if (document.getElementById('dsh-perf-guard-styles')) return
  const style = document.createElement('style')
  style.id = 'dsh-perf-guard-styles'
  style.textContent = `
    .dsh-pg-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin: 6px 0;
      padding: 0 2px;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .dsh-pg-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 8px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: rgba(128, 128, 128, 0.14);
      color: inherit;
      font-size: 12px;
      line-height: 1.4;
      max-width: 100%;
    }
    .dsh-pg-chip-meta {
      opacity: 0.72;
      font-size: 11px;
    }
    .dsh-pg-btn {
      border: none;
      background: transparent;
      color: inherit;
      opacity: 0.75;
      cursor: pointer;
      padding: 0 3px;
      font-size: 12px;
      border-radius: 4px;
    }
    .dsh-pg-btn:hover {
      opacity: 1;
      background: rgba(128, 128, 128, 0.22);
    }
  `
  document.head.appendChild(style)
}

function tryAttachAsFile(targetEl, file) {
  try {
    const dt = new DataTransfer()
    dt.items.add(file)
    // Prefer dispatching a synthetic drop on the composer area if available
    const form = targetEl.closest('form') || targetEl.parentElement
    const fileInput = form?.querySelector?.('input[type="file"]')
    if (fileInput) {
      fileInput.files = dt.files
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }
  } catch {
    // Fall back to inline chip bar
  }
  return false
}

function getOrCreateBar(targetEl) {
  const container = targetEl.closest('form') || targetEl.parentElement
  if (!container) return null
  let bar = container.querySelector('.dsh-pg-bar')
  if (!bar) {
    bar = document.createElement('div')
    bar.className = 'dsh-pg-bar'
    container.insertBefore(bar, container.firstChild)
  }
  return bar
}

    function apply(ctx, userConfig = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  const minLines = userConfig.minLines ?? DEFAULT_MIN_LINES
  const minBytes = userConfig.minBytes ?? DEFAULT_MIN_BYTES
  let pasteIndex = 0

  ensureStyles()

  const onPaste = (event) => {
    const target = event.target
    if (!target || (!(target.tagName === 'TEXTAREA') && !target.isContentEditable)) return
    const text = event.clipboardData?.getData('text/plain')
    if (!text) return

    const bytes = new Blob([text]).size
    const lines = text.split(/\r?\n/)
    if (lines.length < minLines && bytes < minBytes) return

    event.preventDefault()
    event.stopPropagation()

    pasteIndex += 1
    const fileName = makeDocName(pasteIndex, lines.length)
    const file = new File([text], fileName, { type: 'text/plain' })

    // If DSH composer exposes a file input, attach directly as a native document card
    if (tryAttachAsFile(target, file)) return

    // Otherwise render a Codex-style compact chip above the input box
    const bar = getOrCreateBar(target)
    const chip = document.createElement('span')
    chip.className = 'dsh-pg-chip'
    const label = document.createElement('span')
    label.textContent = `📄 ${fileName}`
    const meta = document.createElement('span')
    meta.className = 'dsh-pg-chip-meta'
    meta.textContent = `${lines.length} lines · ${formatBytes(bytes)}`

    const expandBtn = document.createElement('button')
    expandBtn.type = 'button'
    expandBtn.className = 'dsh-pg-btn'
    expandBtn.title = 'Expand full text into input'
    expandBtn.textContent = '展开'
    expandBtn.onclick = () => {
      insertTextAtCursor(target, text)
      chip.remove()
      if (bar && bar.children.length === 0) bar.remove()
    }

    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.className = 'dsh-pg-btn'
    removeBtn.title = 'Remove pasted document'
    removeBtn.textContent = '×'
    removeBtn.onclick = () => {
      chip.remove()
      if (bar && bar.children.length === 0) bar.remove()
    }

    chip.append(label, meta, expandBtn, removeBtn)
    bar?.appendChild(chip)

    insertTextAtCursor(target, `[Pasted document #${pasteIndex}: ${fileName} (${lines.length} lines, ${formatBytes(bytes)})]`)
  }

  document.addEventListener('paste', onPaste, true)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => document.removeEventListener('paste', onPaste, true), `${name}: paste listener`)
  }
}

    return { name, inject, apply }
  },
})

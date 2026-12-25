/**
 * dsh-perf-guard client half (Codex-style long-paste-to-document UX).
 * Pure DOM, zero build step, wrapped with DSH window.__ModuleLoader__.load.
 */

window.__ModuleLoader__.load({
  id: 'dsh-perf-guard',
  factory: () => {
    const name = 'dsh-perf-guard-client'
    const inject = []

    const DEFAULT_MIN_LINES = 20
    const DEFAULT_MIN_BYTES = 2 * 1024
    const MAX_MODAL_PREVIEW_CHARS = 80 * 1024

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

    function insertPlaceholder(el, text) {
      try {
        el.focus()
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
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
        }
      } catch {
        // Leave input usable even if programmatic insertion fails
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
          padding: 6px 10px 4px;
          position: relative;
          z-index: 20;
          background: transparent;
          font-family: system-ui, -apple-system, sans-serif;
        }
        .dsh-pg-chip {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border-radius: 8px;
          border: 1px solid rgba(160, 160, 175, 0.35);
          background: #2b2c32;
          color: #eceef2;
          font-size: 12px;
          line-height: 1.4;
          max-width: 100%;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
        }
        .dsh-pg-chip-meta {
          opacity: 0.72;
          font-size: 11px;
        }
        .dsh-pg-btn {
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(255, 255, 255, 0.08);
          color: inherit;
          cursor: pointer;
          padding: 1px 7px;
          font-size: 11px;
          border-radius: 5px;
        }
        .dsh-pg-btn:hover {
          background: rgba(255, 255, 255, 0.18);
        }
        .dsh-pg-modal-mask {
          position: fixed;
          inset: 0;
          z-index: 99999;
          background: rgba(0, 0, 0, 0.55);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
        }
        .dsh-pg-modal {
          width: min(880px, 92vw);
          max-height: 82vh;
          display: flex;
          flex-direction: column;
          background: #1f2026;
          color: #eceef2;
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 12px;
          overflow: hidden;
          box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
          font-family: system-ui, -apple-system, sans-serif;
        }
        .dsh-pg-modal-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 10px 14px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1);
          font-size: 13px;
        }
        .dsh-pg-modal-body {
          padding: 12px 14px;
          overflow: auto;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 12px;
          line-height: 1.5;
          white-space: pre-wrap;
          word-break: break-word;
        }
      `
      document.head.appendChild(style)
    }

    function openPreviewModal(fileName, text, lineCount, bytes) {
      const mask = document.createElement('div')
      mask.className = 'dsh-pg-modal-mask'
      const modal = document.createElement('div')
      modal.className = 'dsh-pg-modal'

      const head = document.createElement('div')
      head.className = 'dsh-pg-modal-head'
      const title = document.createElement('span')
      title.textContent = `📄 ${fileName} · ${lineCount} lines · ${formatBytes(bytes)}`

      const actions = document.createElement('div')
      actions.style.display = 'flex'
      actions.style.gap = '6px'

      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'dsh-pg-btn'
      copyBtn.textContent = '复制全文'
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(text)
          copyBtn.textContent = '已复制'
          setTimeout(() => (copyBtn.textContent = '复制全文'), 1200)
        } catch {
          copyBtn.textContent = '复制失败'
        }
      }

      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'dsh-pg-btn'
      closeBtn.textContent = '关闭'
      const close = () => mask.remove()
      closeBtn.onclick = close
      mask.onclick = (e) => {
        if (e.target === mask) close()
      }

      actions.append(copyBtn, closeBtn)
      head.append(title, actions)

      const body = document.createElement('div')
      body.className = 'dsh-pg-modal-body'
      body.textContent =
        text.length > MAX_MODAL_PREVIEW_CHARS
          ? `${text.slice(0, MAX_MODAL_PREVIEW_CHARS)}\n\n… [Preview capped at ${formatBytes(MAX_MODAL_PREVIEW_CHARS)} to keep UI smooth. Click "复制全文" for full content.]`
          : text

      modal.append(head, body)
      mask.appendChild(modal)
      document.body.appendChild(mask)
    }

    function tryAttachAsFile(targetEl, file) {
      try {
        const dt = new DataTransfer()
        dt.items.add(file)
        const form = targetEl.closest('form') || targetEl.parentElement?.parentElement || targetEl.parentElement
        const fileInput = form?.querySelector?.('input[type="file"]')
        if (fileInput) {
          fileInput.files = dt.files
          fileInput.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        }
      } catch {
        // Fall back to chip bar
      }
      return false
    }

    function getOrCreateBar(targetEl) {
      // Place bar ABOVE the composer wrapper so it never overlaps the input placeholder
      const form = targetEl.closest('form')
      const outer = form || targetEl.parentElement?.parentElement || targetEl.parentElement
      if (!outer || !outer.parentElement) return null
      let bar = outer.parentElement.querySelector(':scope > .dsh-pg-bar')
      if (!bar) {
        bar = document.createElement('div')
        bar.className = 'dsh-pg-bar'
        outer.parentElement.insertBefore(bar, outer)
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

        if (tryAttachAsFile(target, file)) return

        const bar = getOrCreateBar(target)
        const chip = document.createElement('span')
        chip.className = 'dsh-pg-chip'

        const label = document.createElement('span')
        label.textContent = `📄 ${fileName}`
        const meta = document.createElement('span')
        meta.className = 'dsh-pg-chip-meta'
        meta.textContent = `${lines.length} lines · ${formatBytes(bytes)}`

        const previewBtn = document.createElement('button')
        previewBtn.type = 'button'
        previewBtn.className = 'dsh-pg-btn'
        previewBtn.textContent = '预览'
        previewBtn.onclick = () => openPreviewModal(fileName, text, lines.length, bytes)

        const removeBtn = document.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'dsh-pg-btn'
        removeBtn.textContent = '×'
        removeBtn.onclick = () => {
          chip.remove()
          if (bar && bar.children.length === 0) bar.remove()
        }

        chip.append(label, meta, previewBtn, removeBtn)
        bar?.appendChild(chip)

        insertPlaceholder(target, `[Pasted document #${pasteIndex}: ${fileName} (${lines.length} lines, ${formatBytes(bytes)})]`)
      }

      document.addEventListener('paste', onPaste, true)
      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => () => document.removeEventListener('paste', onPaste, true), `${name}: paste listener`)
      }
    }

    return { name, inject, apply }
  },
})

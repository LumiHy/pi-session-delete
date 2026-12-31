/**
 * Renderer extension: injects "删除会话并清理脚本…" and a lock toggle
 * ("锁定会话（禁止删除）" / "解锁会话（已锁定）") into PI's native sidebar session
 * context menu by cloning an existing menuitem (same look/geometry).
 */
let cleanup = null

export async function onLoad(api) {
  const sessionIdOf = (target) => {
    try {
      const row = target && typeof target.closest === 'function' ? target.closest('[data-sidebar-session-row]') : null
      return row ? row.getAttribute('data-sidebar-session-row') || null : null
    } catch (error) { return null }
  }
  const visibleMenus = () => Array.from(document.querySelectorAll('[role="menu"]')).filter((menu) => {
    const rect = menu.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && !menu.querySelector('[data-pi-sd-clean]')
  })
  const textOf = (el) => (el.textContent || '').trim()
  const isChinese = () => {
    try {
      const lang = (document.documentElement && document.documentElement.lang) || navigator.language || ''
      return /^zh/i.test(String(lang))
    } catch (error) { return true }
  }
  const showToast = (text) => {
    try {
      const el = document.createElement('div')
      el.textContent = text
      el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:10px;background:rgba(31,35,41,.94);color:#fff;font-size:13px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.25);pointer-events:none;transition:opacity .3s ease;'
      document.body.appendChild(el)
      setTimeout(() => { el.style.opacity = '0' }, 1800)
      setTimeout(() => { try { el.remove() } catch (error) {} }, 2200)
    } catch (error) {}
  }
  const lockLabel = (locked) => {
    if (isChinese()) return locked ? '解锁会话（已锁定）' : '锁定会话（禁止删除）'
    return locked ? 'Unlock session (locked)' : 'Lock session (block deletion)'
  }
  const openLabel = () => (isChinese() ? '删除会话并清理脚本…' : 'Delete session and clean its files…')

  /** Clone a native menu item, strip submenu/state attrs, return { clone, setLabel }. */
  const cloneFrom = (template) => {
    const clone = template.cloneNode(true)
    // strip submenu/state attributes that belonged to the template (the first item is plain; keep safe)
    for (const attr of ['aria-haspopup', 'aria-expanded', 'aria-controls', 'data-submenu-trigger', 'data-state', 'data-highlighted']) clone.removeAttribute(attr)
    clone.removeAttribute('id')
    // remove any trailing chevron/submenu arrow (last svg inside the clone when there are >=2 svgs)
    const svgs = clone.querySelectorAll('svg')
    if (svgs.length >= 2) {
      const arrow = svgs[svgs.length - 1]
      if (arrow.parentElement && arrow.parentElement !== clone) arrow.parentElement.remove()
      else arrow.remove()
    }
    const spans = Array.from(clone.querySelectorAll('span')).filter((s) => textOf(s) !== '' && !s.querySelector('svg'))
    const labelEl = spans.length > 0 ? spans[spans.length - 1] : null
    const setLabel = (text) => {
      if (labelEl) labelEl.textContent = text
      else clone.textContent = text
    }
    return { clone, setLabel }
  }

  const inject = (sessionId) => {
    const menus = visibleMenus()
    const menu = menus[menus.length - 1]
    if (!menu) return false
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).filter((el) => {
      // top-level items only (not inside a submenu)
      const owner = el.closest('[role="menu"]')
      return owner === menu
    })
    if (items.length === 0) return false
    const dangerItem = items.find((el) => textOf(el).indexOf('危险操作') >= 0 || textOf(el).indexOf('Danger') >= 0)
    const template = items.find((el) => textOf(el).indexOf('重命名') >= 0 || textOf(el).indexOf('Rename') >= 0) || items[0]
    if (!template) return false

    // ---- item 1: open the cleanup panel ----
    const clean = cloneFrom(template)
    const clone = clean.clone
    clone.setAttribute('data-pi-sd-clean', sessionId)
    clean.setLabel(openLabel())
    clone.style.color = '#d9483b'
    // hover: clear the native item that was highlighted before the pointer entered our clone
    let lastNative = null
    const onMenuOver = (event) => {
      const item = event.target && event.target.closest ? event.target.closest('[role="menuitem"]') : null
      if (item && item !== clone) lastNative = item
    }
    menu.addEventListener('mouseover', onMenuOver, true)
    clone.addEventListener('mouseenter', () => {
      if (lastNative && lastNative.isConnected) {
        const rect = lastNative.getBoundingClientRect()
        lastNative.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, cancelable: true, clientX: -1, clientY: -1, relatedTarget: clone }))
        lastNative.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, cancelable: true, clientX: -1, clientY: -1, relatedTarget: clone, view: window }))
        // also nudge react state by pointermove on a spot outside any item
        menu.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: rect.left - 4, clientY: rect.top - 4 }))
      }
    })
    const activate = async (event) => {
      if (event) { event.preventDefault(); event.stopPropagation() }
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) } catch (error) {}
      try { await api.dispatch('plugin.call', { method: 'open-panel', args: { sessionId: sessionId } }) } catch (error) {
        console.warn('[session-delete-clean] open panel failed', error)
      }
    }
    clone.addEventListener('click', activate)
    clone.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') activate(event) })
    clone.addEventListener('mousedown', (event) => { event.stopPropagation() })

    // ---- item 2: lock / unlock the session ----
    const lock = cloneFrom(template)
    const lockClone = lock.clone
    lockClone.setAttribute('data-pi-sd-lock', sessionId)
    lock.setLabel(lockLabel(false))
    lockClone.addEventListener('click', async (event) => {
      if (event) { event.preventDefault(); event.stopPropagation() }
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) } catch (error) {}
      try {
        const res = await api.dispatch('plugin.call', { method: 'toggle-lock', args: { sessionId: sessionId } })
        const data = res && res.data ? res.data : res
        if (data && data.ok === true) showToast(lockLabel(data.locked === true))
      } catch (error) {
        console.warn('[session-delete-clean] toggle lock failed', error)
      }
    })
    lockClone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') lockClone.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    lockClone.addEventListener('mousedown', (event) => { event.stopPropagation() })
    // resolve the label asynchronously (locked sessions read "解锁会话（已锁定）")
    Promise.resolve()
      .then(() => api.dispatch('plugin.call', { method: 'lock-state', args: { sessionId: sessionId } }))
      .then((res) => {
        const data = res && res.data ? res.data : res
        lock.setLabel(lockLabel(!!(data && data.locked === true)))
      })
      .catch(() => {})

    const anchor = dangerItem || items[items.length - 1]
    if (anchor && anchor.parentElement) {
      anchor.insertAdjacentElement('afterend', lockClone)
      lockClone.insertAdjacentElement('afterend', clone)
    } else {
      menu.appendChild(lockClone)
      menu.appendChild(clone)
    }
    return true
  }

  const onContextMenu = (event) => {
    const sessionId = sessionIdOf(event.target)
    if (!sessionId) return
    let tries = 0
    const timer = setInterval(() => {
      tries++
      if (inject(sessionId) || tries > 24) clearInterval(timer)
    }, 25)
  }
  window.addEventListener('contextmenu', onContextMenu, true)
  cleanup = () => window.removeEventListener('contextmenu', onContextMenu, true)
}

export function onUnload() {
  try { if (cleanup) cleanup() } catch (error) {}
  cleanup = null
}

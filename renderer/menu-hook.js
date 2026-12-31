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

  // ---- red padlock next to every locked session in the sidebar --------------------
  const LOCK_MARK = 'data-pi-sd-lockmark'
  const PADLOCK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>'
  let lockedIds = new Set()
  let markTimer = null
  let markObserver = null
  let markInterval = null
  let marking = false
  const markLabel = () => (isChinese() ? '已锁定（禁止删除）' : 'Locked (deletion blocked)')
  const makeLockMark = () => {
    const mark = document.createElement('span')
    mark.setAttribute(LOCK_MARK, '1')
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', markLabel())
    mark.title = markLabel()
    mark.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:14px;height:14px;margin-right:4px;color:#dc2626;pointer-events:none;'
    mark.innerHTML = PADLOCK_SVG
    return mark
  }
  const applyLockMarks = () => {
    marking = true
    try {
      for (const row of document.querySelectorAll('[data-sidebar-session-row]')) {
        const id = row.getAttribute('data-sidebar-session-row') || ''
        const locked = id !== '' && lockedIds.has(id)
        const existing = row.querySelector('[' + LOCK_MARK + ']')
        if (!locked) { if (existing) existing.remove(); continue }
        if (existing) {
          if (existing.title !== markLabel()) { existing.title = markLabel(); existing.setAttribute('aria-label', markLabel()) }
          continue
        }
        const mark = makeLockMark()
        const title = row.querySelector('.thread-item-title')
        if (title && title.parentElement) title.parentElement.insertBefore(mark, title)
        else row.insertBefore(mark, row.firstElementChild || null)
      }
    } catch (error) {}
    marking = false
  }
  const adoptLockIds = (data) => {
    if (!data) return
    if (Array.isArray(data.ids)) {
      lockedIds = new Set(data.ids.map(String))
      applyLockMarks()
      return
    }
    const sid = typeof data.sessionId === 'string' ? data.sessionId : ''
    if (sid !== '' && typeof data.locked === 'boolean') {
      if (data.locked) lockedIds.add(sid)
      else lockedIds.delete(sid)
      applyLockMarks()
    }
  }
  const refreshLockIds = async () => {
    try {
      const res = await api.dispatch('plugin.call', { method: 'lock-state', args: { sessionId: '' } })
      const data = res && res.data ? res.data : res
      if (data && data.ok === true) adoptLockIds(data)
    } catch (error) {}
  }
  const scheduleMarks = () => {
    if (markTimer) return
    markTimer = setTimeout(() => { markTimer = null; if (!marking) applyLockMarks() }, 150)
  }
  const startMarkers = () => {
    if (markObserver) return
    try {
      markObserver = new MutationObserver((records) => {
        if (marking) return
        for (const rec of records) {
          const target = rec.target
          const el = target && target.nodeType === 1 ? target : target && target.parentElement
          if (el && typeof el.closest === 'function' && el.closest('.sidebar')) { scheduleMarks(); return }
        }
      })
      markObserver.observe(document.body, { childList: true, subtree: true })
    } catch (error) { markObserver = null }
    refreshLockIds()
    if (!markInterval) markInterval = setInterval(() => { if (document.visibilityState !== 'hidden') refreshLockIds() }, 4000)
    window.addEventListener('focus', refreshLockIds)
  }
  const stopMarkers = () => {
    if (markObserver) { try { markObserver.disconnect() } catch (error) {} markObserver = null }
    if (markInterval) { clearInterval(markInterval); markInterval = null }
    if (markTimer) { clearTimeout(markTimer); markTimer = null }
    window.removeEventListener('focus', refreshLockIds)
  }

  /**
   * Clone a native menu item. Everything the native menu component uses to track
   * its own rows (submenu trigger, keyboard navigation registry, ids) is removed so
   * the clone behaves like a plain row that only our listeners control.
   */
  const cloneFrom = (template) => {
    const clone = template.cloneNode(true)
    for (const attr of ['aria-haspopup', 'aria-expanded', 'aria-controls', 'aria-checked', 'data-state', 'data-highlighted', 'data-active', 'data-selected', 'data-context-menu-root-item', 'data-context-menu-submenu-item', 'data-context-menu-item', 'id']) {
      clone.removeAttribute(attr)
    }
    // drop submenu chevrons (a cloned trigger keeps its own arrow span)
    for (const arrow of clone.querySelectorAll('.context-menu-submenu-chevron')) arrow.remove()
    clone.classList.remove('has-submenu', 'active', 'open', 'is-open', 'danger')
    clone.removeAttribute('style')
    const labelEl = clone.querySelector('.context-menu-label') || Array.from(clone.querySelectorAll('span')).filter((s) => textOf(s) !== '' && !s.querySelector('svg')).pop() || null
    const setLabel = (text) => {
      if (labelEl) labelEl.textContent = text
      else clone.textContent = text
    }
    const setIconFrom = (source) => {
      try {
        const box = clone.querySelector('.context-menu-icon')
        const sourceBox = source ? source.querySelector('.context-menu-icon') : null
        if (!box || !sourceBox || !sourceBox.firstElementChild) return
        box.textContent = ''
        box.appendChild(sourceBox.firstElementChild.cloneNode(true))
      } catch (error) {}
    }
    return { clone, setLabel, setIconFrom }
  }

  const inject = (sessionId) => {
    const menus = visibleMenus()
    const menu = menus[menus.length - 1]
    if (!menu) return false
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).filter((el) => el.closest('[role="menu"]') === menu)
    if (items.length === 0) return false
    const dangerItem = items.find((el) => textOf(el).indexOf('危险操作') >= 0 || textOf(el).indexOf('Danger') >= 0)
    const renameItem = items.find((el) => textOf(el).indexOf('重命名') >= 0 || textOf(el).indexOf('Rename') >= 0)
    const pinItem = items.find((el) => textOf(el).indexOf('置顶') >= 0 || textOf(el).indexOf('Pin') >= 0)
    const template = renameItem || items[0]
    if (!template) return false

    // ---- item 1: open the cleanup panel ----
    const clean = cloneFrom(template)
    const clone = clean.clone
    clone.setAttribute('data-pi-sd-clean', sessionId)
    clean.setLabel(openLabel())
    clean.setIconFrom(dangerItem || template)
    clone.style.color = '#d9483b'

    // ---- item 2: lock / unlock the session ----
    const lock = cloneFrom(template)
    const lockClone = lock.clone
    lockClone.setAttribute('data-pi-sd-lock', sessionId)
    const LOCKED_COLOR = '#2563eb'
    const applyLockLook = (locked) => {
      lock.setLabel(lockLabel(locked))
      if (locked) lockClone.style.color = LOCKED_COLOR
      else lockClone.style.removeProperty('color')
    }
    applyLockLook(false)
    if (pinItem) lock.setIconFrom(pinItem)

    // ---- native menu state ---------------------------------------------------------
    // The native menu keeps its open-submenu id in React state and only updates it
    // from its own rows' onMouseEnter. Our cloned rows never fire that, so after the
    // pointer passes over "危险操作" its submenu (and its hover look) would stay behind
    // while the pointer sits on our rows. Two complementary measures:
    //   1. re-send a mouseover for a plain native row so the component resets its own
    //      open-submenu state (this really closes the submenu);
    //   2. while one of our rows is hovered, neutralize any native highlight that is
    //      still painted, and restore it as soon as the pointer leaves.
    const isOurs = (el) => !!(el && typeof el.closest === 'function' && el.closest('[data-pi-sd-clean], [data-pi-sd-lock]'))
    const MUTED_ATTRS = ['data-highlighted', 'data-active', 'data-selected', 'data-open', 'data-state']
    const observedAttrs = ['data-highlighted', 'data-active', 'data-selected', 'data-open', 'data-state', 'aria-expanded', 'class', 'style']
    const HIGHLIGHT_CLASS = /^(active|is-active|is-current|open|is-open|opened|hover|hovered|selected|highlighted|focus|focused)$/
    let muted = []
    let active = false
    let applying = false
    let observer = null

    const muteEl = (el, isPanel) => {
      let record = muted.find((entry) => entry.el === el)
      if (!record) {
        const attrs = {}
        for (const name of MUTED_ATTRS) attrs[name] = el.getAttribute(name)
        record = { el, attrs, style: el.getAttribute('style'), className: el.getAttribute('class') }
        muted.push(record)
      }
      el.removeAttribute('data-highlighted')
      el.removeAttribute('data-active')
      el.removeAttribute('data-selected')
      el.removeAttribute('data-open')
      if (el.getAttribute('data-state') === 'open') el.setAttribute('data-state', 'closed')
      const classes = el.getAttribute('class')
      if (classes) {
        const tokens = classes.split(/\s+/).filter(Boolean)
        const kept = tokens.filter((token) => !HIGHLIGHT_CLASS.test(token))
        if (kept.length !== tokens.length) el.setAttribute('class', kept.join(' '))
      }
      if (isPanel) {
        el.style.setProperty('display', 'none', 'important')
      } else {
        el.style.setProperty('background-color', 'transparent', 'important')
        el.style.setProperty('background-image', 'none', 'important')
        el.style.setProperty('box-shadow', 'none', 'important')
      }
    }

    const enforce = () => {
      if (!active || applying) return
      if (!menu.isConnected) { stopMute(); return }
      applying = true
      if (observer) observer.disconnect()
      try {
        for (const el of menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')) {
          if (isOurs(el)) continue
          muteEl(el, false)
        }
        const panels = new Set(document.querySelectorAll('[role="menu"], [role="submenu"]'))
        for (const item of document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')) {
          if (menu.contains(item) || item.closest('[role="menu"], [role="submenu"]')) continue
          let node = item
          while (node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement) {
            const parent = node.parentElement
            if (parent.contains(menu) || parent.contains(clone)) break
            node = parent
          }
          panels.add(node)
        }
        for (const panel of panels) {
          if (panel === menu || panel === document.body || panel === document.documentElement) continue
          if (panel.contains(menu) || panel.contains(clone) || panel.contains(lockClone)) continue
          if (isOurs(panel)) continue
          const rect = panel.getBoundingClientRect()
          if (!(rect.width > 0 && rect.height > 0)) continue
          if (rect.width > window.innerWidth * 0.9 && rect.height > window.innerHeight * 0.9) continue
          muteEl(panel, true)
        }
      } finally {
        applying = false
        observe()
      }
    }

    const observe = () => {
      if (observer) return
      try {
        observer = new MutationObserver(() => { if (active) enforce() })
        observer.observe(document.body, { attributes: true, subtree: true, childList: true, attributeFilter: observedAttrs })
      } catch (error) { observer = null }
    }

    const restoreNative = () => {
      if (observer) { try { observer.disconnect() } catch (error) {} observer = null }
      for (const record of muted) {
        const el = record.el
        if (!el || !el.isConnected) continue
        for (const name of MUTED_ATTRS) {
          const value = record.attrs[name]
          if (value === null || value === undefined) el.removeAttribute(name)
          else el.setAttribute(name, value)
        }
        if (record.style === null) el.removeAttribute('style')
        else el.setAttribute('style', record.style)
        if (record.className !== null && record.className !== undefined) el.setAttribute('class', record.className)
      }
      muted = []
    }

    const stopMute = () => {
      active = false
      restoreNative()
    }

    const resetNativeSubmenu = () => {
      const openTrigger = items.find((el) => !isOurs(el) && el.getAttribute('aria-expanded') === 'true')
      if (!openTrigger) return
      const plain = items.find((el) => !isOurs(el) && el !== openTrigger && el.getAttribute('aria-haspopup') !== 'menu')
      if (!plain) return
      try {
        plain.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window, relatedTarget: clone }))
      } catch (error) {}
    }

    const startMute = () => {
      active = true
      resetNativeSubmenu()
      enforce()
      observe()
    }

    const onOursLeave = (event) => {
      const to = event && event.relatedTarget
      if (to && (isOurs(to) || clone.contains(to) || lockClone.contains(to))) return
      stopMute()
    }

    const onOursMove = () => {
      if (!active) return
      resetNativeSubmenu()
      enforce()
    }

    // ---- actions -------------------------------------------------------------------
    // PI closes its sidebar menu through a window pointerdown listener that skips the
    // focus restore (Ie(false)); Escape would hand focus back to the "…" button, which
    // keeps the row's tooltip ("会话操作") and hover card on screen. So close with a
    // pointerdown first, fall back to Escape, and always drop sidebar focus afterwards.
    const blurSidebarFocus = () => {
      const el = document.activeElement
      if (!el || typeof el.blur !== 'function' || !el.closest) return
      if (el.closest('.sidebar') || el.closest('.sidebar-body') || el.closest('[data-sidebar-session-row]')) el.blur()
    }
    const closeNativeMenu = () => {
      let closed = false
      try {
        window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 0, isPrimary: true, pointerType: 'mouse' }))
        closed = true
      } catch (error) {}
      if (!closed) {
        try { window.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })) } catch (error) {}
      }
      setTimeout(() => {
        if (document.querySelector('.context-menu, [role="menu"]')) {
          try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) } catch (error) {}
        }
        setTimeout(blurSidebarFocus, 80)
      }, 60)
    }

    const activate = async (event) => {
      if (event) { event.preventDefault(); event.stopPropagation() }
      stopMute()
      closeNativeMenu()
      try { await api.dispatch('plugin.call', { method: 'open-panel', args: { sessionId: sessionId } }) } catch (error) {
        console.warn('[session-delete-clean] open panel failed', error)
      }
    }
    clone.addEventListener('click', activate)
    clone.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') activate(event) })
    clone.addEventListener('mousedown', (event) => { event.stopPropagation() })

    lockClone.addEventListener('click', async (event) => {
      if (event) { event.preventDefault(); event.stopPropagation() }
      stopMute()
      closeNativeMenu()
      try {
        const res = await api.dispatch('plugin.call', { method: 'toggle-lock', args: { sessionId: sessionId } })
        const data = res && res.data ? res.data : res
        if (data && data.ok === true) {
          const locked = data.locked === true
          applyLockLook(locked)
          adoptLockIds(data)
          showToast(lockLabel(locked))
        }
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
        applyLockLook(!!(data && data.locked === true))
      })
      .catch(() => {})

    for (const item of [lockClone, clone]) {
      item.addEventListener('pointerenter', startMute)
      item.addEventListener('mouseenter', startMute)
      item.addEventListener('pointermove', onOursMove)
      item.addEventListener('mousemove', onOursMove)
      item.addEventListener('pointerleave', onOursLeave)
      item.addEventListener('mouseleave', onOursLeave)
    }
    menu.addEventListener('mouseleave', () => stopMute())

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
  startMarkers()
  cleanup = () => {
    window.removeEventListener('contextmenu', onContextMenu, true)
    stopMarkers()
  }
}

export function onUnload() {
  try { if (cleanup) cleanup() } catch (error) {}
  cleanup = null
}

/* Delete session and clean its files — panel script (no build step). */
(function () {
  'use strict'
  var bridge = window.pluginBridge
  var IMAGE_EXT = { '.png': 1, '.jpg': 1, '.jpeg': 1, '.gif': 1, '.webp': 1, '.bmp': 1, '.svg': 1 }
  var state = { lang: 'zh-CN', sessions: [], sessionId: null, plan: null, checked: new Set(), checkedDelivered: new Set(), previews: new Map(), busy: false, banner: null, gone: new Set() }
  // Every visible string lives here, in both locales.
  var TEXT = {
    en: {
      title: 'Delete session and clean its files',
      refresh: 'Refresh',
      pickHint: 'Pick the session to delete (the active one by default)',
      noSessions: 'No sessions available',
      loading: 'Loading…',
      planEmpty: 'No files were created by this session inside its workspace.',
      planFound: '{n} file(s) in {m} format group(s) from this session, all ticked:',
      live: 'This session is still running: the host may refuse the deletion; stop its work first.',
      lockedNote: 'This session is locked (deletion blocked). Unlock it before deleting.',
      lockOn: 'Lock session (block deletion)',
      lockOff: 'Unlock session (locked)',
      lockedOn: 'Session locked (deletion blocked).',
      lockedOff: 'Session unlocked.',
      lockedRefused: 'This session is locked, so the deletion was refused; unlock it first.',
      onlySession: 'Delete session only',
      withFiles: 'Delete session and clean checked files ({n})',
      selectAll: 'Select all',
      selectNone: 'Select none',
      files: 'file(s)',
      preview: 'Preview',
      previewFail: 'Preview failed',
      locate: 'Locate',
      deliveredHead: 'Delivered files (unticked by default; tick here to select all)',
      deliveredPresent: 'delivered file',
      deliveredEmbedded: 'embedded in deliverable',
      deliveredMentioned: 'mentioned in reply',
      mentionedTag: 'mentioned',
      msgIndex: 'msg #{n}',
      active: 'active',
      workspace: 'Workspace',
      untitled: '(untitled)',
      noExt: '(no ext)',
      deletedOk: 'Session deleted.{files}',
      filesRecycled: ' {n} file(s) moved to the Recycle Bin.',
      filesFailed: ' {n} file(s) failed to move to the Recycle Bin:',
      sessionFailed: 'Session deletion failed: {msg}{files}',
      planFailed: 'Could not read the cleanup plan: {msg}',
      sessionGone: 'That session has been deleted and was removed from the list.',
      listFailed: 'Could not list the sessions: {msg}',
      lockFailed: 'Locking failed: {msg}',
      unknown: 'unknown error',
    },
    'zh-CN': {
      title: '删除会话并清理脚本',
      refresh: '刷新',
      pickHint: '选择要删除的会话（默认当前会话）',
      noSessions: '没有可用的会话',
      loading: '正在读取…',
      planEmpty: '没有发现该会话在工作区里新建的文件。',
      planFound: '本次会话产出或涉及 {n} 个文件（{m} 类格式），默认全选：',
      live: '该会话当前仍在运行：宿主可能会拒绝删除，请先停止它的任务。',
      lockedNote: '该会话已锁定（禁止删除），先解锁才能删除。',
      lockOn: '锁定会话（禁止删除）',
      lockOff: '解锁会话（已锁定）',
      lockedOn: '已锁定该会话（禁止删除）。',
      lockedOff: '已解锁该会话。',
      lockedRefused: '该会话已锁定，删除被拒绝；请先解锁再删除。',
      onlySession: '仅删除会话',
      withFiles: '删除会话并清理选中文件（{n}）',
      selectAll: '全选',
      selectNone: '全不选',
      files: '个文件',
      preview: '预览',
      previewFail: '预览失败',
      locate: '定位',
      deliveredHead: '交付文件（默认不勾；点这个框 = 全选）',
      deliveredPresent: '交付文件',
      deliveredEmbedded: '嵌在交付文档里',
      deliveredMentioned: '对话回复提及',
      mentionedTag: '对话提及',
      msgIndex: '第 {n} 条消息',
      active: '当前',
      workspace: '工作区',
      untitled: '（未命名）',
      noExt: '（无扩展名）',
      deletedOk: '已删除会话。{files}',
      filesRecycled: ' {n} 个文件已移入回收站。',
      filesFailed: ' {n} 个文件移入回收站失败：',
      sessionFailed: '会话删除失败：{msg}{files}',
      planFailed: '读取清理计划失败：{msg}',
      sessionGone: '该会话已删除，已从列表移除。',
      listFailed: '读取会话列表失败：{msg}',
      lockFailed: '锁定失败：{msg}',
      unknown: '未知错误',
    },
  }
  function t(key) {
    var table = TEXT[state.lang] || TEXT['zh-CN']
    var value = table[key]
    if (typeof value !== 'string') return ''
    return value
  }
  function tf(key, values) {
    var text = t(key)
    if (!values) return text
    Object.keys(values).forEach(function (name) {
      text = text.split('{' + name + '}').join(String(values[name]))
    })
    return text
  }
  function applyAppearance(appearance) {
    var base = appearance && appearance.base
    document.documentElement.dataset.base = base === 'light' || base === 'dark' ? base : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    var locale = appearance && typeof appearance.locale === 'string' && appearance.locale ? appearance.locale : ''
    if (locale) document.documentElement.lang = locale
    state.lang = /^zh/i.test(locale || document.documentElement.lang || navigator.language || '') ? 'zh-CN' : 'en'
    applyCopy()
  }
  function applyCopy() {
    document.title = t('title')
    var pairs = [['title', 'title'], ['refresh', 'refresh'], ['pickHint', 'pickHint'], ['selectAll', 'selectAll'], ['selectNone', 'selectNone']]
    pairs.forEach(function (pair) {
      var el = $(pair[0])
      if (el) el.textContent = t(pair[1])
    })
  }
  function invoke(channel, payload) {
    if (!bridge || typeof bridge.invoke !== 'function') return Promise.resolve({ ok: false, error: 'pluginBridge unavailable' })
    return Promise.resolve(bridge.invoke(channel, payload)).catch(function (error) { return { ok: false, error: String(error && error.message || error) } })
  }
  function fmtSize(bytes) { var n = Number(bytes) || 0; if (n < 1024) return n + ' B'; if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'; return (n / 1024 / 1024).toFixed(1) + ' MB' }
  function fmtTime(iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleString(state.lang === 'zh-CN' ? 'zh-CN' : 'en-US') }
  function extOf(rel) { var i = rel.lastIndexOf('.'); return i < 0 ? t('noExt') : rel.slice(i).toLowerCase() }
  var $ = function (id) { return document.getElementById(id) }
  function locateButton(sessionId, filePath) {
    var b = document.createElement('button')
    b.type = 'button'
    b.className = 'mini'
    b.textContent = t('locate')
    b.addEventListener('click', function () { invoke('sdc.reveal', { sessionId: sessionId, path: filePath }).catch(function () {}) })
    return b
  }
  function previewButton(key, filePath) {
    var pv = document.createElement('button')
    pv.type = 'button'; pv.className = 'mini'; pv.textContent = t('preview')
    pv.addEventListener('click', function () {
      if (state.previews.has(key)) { state.previews.delete(key); renderPlan(); return }
      pv.textContent = '…'
      invoke('sdc.preview', { sessionId: state.sessionId, path: filePath }).then(function (res) {
        state.previews.set(key, res && res.ok && res.dataUrl ? res.dataUrl : null)
        renderPlan()
      })
    })
    return pv
  }
  function previewImage(url) {
    var img = document.createElement('img')
    img.src = url
    img.className = 'thumb'
    return img
  }

  function renderBanner() {
    var banner = $('banner'); var b = state.banner
    if (!b) { banner.style.display = 'none'; banner.textContent = ''; return }
    banner.style.display = ''; banner.className = 'banner ' + (b.kind === 'ok' ? 'ok' : 'error'); banner.textContent = b.text
    if (b.details && b.details.length) { var ul = document.createElement('ul'); b.details.forEach(function (line) { var li = document.createElement('li'); li.textContent = line; ul.appendChild(li) }); banner.appendChild(ul) }
  }

  function groupsOf(candidates) {
    var map = new Map()
    candidates.forEach(function (c) { var e = extOf(c.rel); if (!map.has(e)) map.set(e, []); map.get(e).push(c) })
    return Array.from(map.entries()).sort(function (a, b) { return a[0].localeCompare(b[0]) })
  }

  function deliveredWhy(d) {
    if (d.via === 'present') return t('deliveredPresent')
    if (d.via === 'embedded') return t('deliveredEmbedded')
    return t('deliveredMentioned')
  }
  function deliveredWhere(d) {
    if (!d.where || (!d.where.time && !d.where.index)) return ''
    var parts = []
    if (d.where.index) parts.push(tf('msgIndex', { n: d.where.index }))
    if (d.where.time) parts.push(fmtTime(d.where.time))
    return ' · ' + parts.filter(function (p) { return p }).join(' ')
  }
  function isImage(rel) {
    var lower = String(rel).toLowerCase()
    return Object.keys(IMAGE_EXT).some(function (e) { return lower.endsWith(e) })
  }

  function renderDelivered(filesEl, delivered) {
    if (!delivered.length) return
    var dhead = document.createElement('li')
    dhead.className = 'group'
    var dall = document.createElement('input'); dall.type = 'checkbox'
    var on = delivered.filter(function (d) { return state.checkedDelivered.has(d.path) }).length
    dall.checked = on === delivered.length
    dall.indeterminate = on > 0 && on < delivered.length
    dall.addEventListener('change', function () {
      delivered.forEach(function (d) { if (dall.checked) state.checkedDelivered.add(d.path); else state.checkedDelivered.delete(d.path) })
      renderPlan()
    })
    var dl = document.createElement('span'); dl.className = 'path'; dl.textContent = t('deliveredHead')
    dhead.appendChild(dall); dhead.appendChild(dl)
    filesEl.appendChild(dhead)
    delivered.forEach(function (d) {
      var li = document.createElement('li'); li.className = 'file sub'
      var dbox = document.createElement('input'); dbox.type = 'checkbox'; dbox.checked = state.checkedDelivered.has(d.path)
      dbox.addEventListener('change', function () { if (dbox.checked) state.checkedDelivered.add(d.path); else state.checkedDelivered.delete(d.path); renderPlan() })
      li.appendChild(dbox)
      var pathEl = document.createElement('span'); pathEl.className = 'path'; pathEl.textContent = d.rel
      var sizeEl = document.createElement('span'); sizeEl.className = 'size'; sizeEl.textContent = fmtSize(d.size)
      li.appendChild(pathEl); li.appendChild(sizeEl)
      var tag = document.createElement('span'); tag.className = 'tag'
      tag.textContent = '[' + deliveredWhy(d) + deliveredWhere(d) + ']'
      li.appendChild(tag)
      li.appendChild(locateButton(state.sessionId, d.path))
      if (isImage(d.rel)) {
        li.appendChild(previewButton('D:' + d.path, d.path))
        if (state.previews.has('D:' + d.path)) {
          var url = state.previews.get('D:' + d.path)
          if (url) li.appendChild(previewImage(url))
        }
      }
      filesEl.appendChild(li)
    })
  }

  function renderGroup(filesEl, ext, items) {
    var head = document.createElement('li'); head.className = 'group'
    var gbox = document.createElement('input'); gbox.type = 'checkbox'
    var total = items.reduce(function (s, c) { return s + (Number(c.size) || 0) }, 0)
    var on = items.filter(function (c) { return state.checked.has(c.path) }).length
    gbox.checked = on === items.length; gbox.indeterminate = on > 0 && on < items.length
    gbox.addEventListener('change', function () { items.forEach(function (c) { if (gbox.checked) state.checked.add(c.path); else state.checked.delete(c.path) }); renderPlan() })
    var gl = document.createElement('span'); gl.className = 'path'; gl.textContent = ext + '  × ' + items.length + '  ·  ' + fmtSize(total)
    head.appendChild(gbox); head.appendChild(gl); filesEl.appendChild(head)
    items.forEach(function (c) {
      var li = document.createElement('li'); li.className = 'file sub'
      var box = document.createElement('input'); box.type = 'checkbox'; box.checked = state.checked.has(c.path)
      box.addEventListener('change', function () { if (box.checked) state.checked.add(c.path); else state.checked.delete(c.path); renderPlan() })
      var pathEl = document.createElement('span'); pathEl.className = 'path'; pathEl.textContent = c.rel
      var sizeEl = document.createElement('span'); sizeEl.className = 'size'; sizeEl.textContent = fmtSize(c.size)
      li.appendChild(box); li.appendChild(pathEl); li.appendChild(sizeEl)
      li.appendChild(locateButton(state.sessionId, c.path))
      if (c.mentioned) {
        var tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = t('mentionedTag')
        li.appendChild(tag)
      }
      if (isImage(String(c.rel).split(/[\\/]/).pop())) {
        li.appendChild(previewButton(c.path, c.path))
        if (state.previews.has(c.path)) {
          var url = state.previews.get(c.path)
          if (url) li.appendChild(previewImage(url))
          else { var bad = document.createElement('span'); bad.className = 'size'; bad.textContent = t('previewFail'); li.appendChild(bad) }
        }
      }
      filesEl.appendChild(li)
    })
  }

  function renderPlan() {
    var plan = state.plan; var filesEl = $('files'); filesEl.textContent = ''
    $('notes').textContent = ''
    $('liveNote').style.display = 'none'
    $('lockNote').style.display = 'none'; $('lockNote').textContent = ''
    if (!plan) { $('planSummary').textContent = ''; filesEl.style.display = 'none'; renderButtons(); return }
    if (plan.locked === true) { $('lockNote').style.display = ''; $('lockNote').textContent = t('lockedNote') }
    var candidates = Array.isArray(plan.candidates) ? plan.candidates : []
    var delivered = Array.isArray(plan.delivered) ? plan.delivered : []
    if (candidates.length === 0 && delivered.length === 0) { $('planSummary').textContent = t('planEmpty'); filesEl.style.display = 'none'; renderButtons(); return }
    var groups = groupsOf(candidates)
    $('planSummary').textContent = candidates.length > 0 ? tf('planFound', { n: candidates.length, m: groups.length }) : ''
    filesEl.style.display = ''
    renderDelivered(filesEl, delivered)
    groups.forEach(function (entry) { renderGroup(filesEl, entry[0], entry[1]) })
    if (plan.live) { $('liveNote').style.display = ''; $('liveNote').textContent = t('live') }
    var notes = Array.isArray(plan.notes) ? plan.notes.filter(function (n) { return /skipped|stopped|no workspace/.test(String(n)) }) : []
    $('notes').textContent = notes.join(' · ')
    renderButtons()
  }

  function renderButtons() {
    var onlyBtn = $('sessionOnly'); var withBtn = $('withFiles'); var busy = state.busy
    var locked = !!(state.plan && state.plan.locked === true)
    onlyBtn.disabled = busy || !state.sessionId || locked; withBtn.disabled = busy || !state.sessionId || locked
    onlyBtn.textContent = t('onlySession')
    withBtn.textContent = tf('withFiles', { n: (state.checked ? state.checked.size : 0) + (state.checkedDelivered ? state.checkedDelivered.size : 0) })
    var lockBtn = $('lockToggle')
    if (lockBtn) { lockBtn.disabled = busy || !state.sessionId; lockBtn.textContent = locked ? t('lockOff') : t('lockOn') }
    $('selectAll').textContent = t('selectAll'); $('selectNone').textContent = t('selectNone')
  }
  function renderSessions() {
    var select = $('session'); select.textContent = ''
    if (state.sessions.length === 0) { var opt = document.createElement('option'); opt.value = ''; opt.textContent = t('noSessions'); select.appendChild(opt); $('meta').textContent = ''; return }
    state.sessions.forEach(function (s) {
      var opt = document.createElement('option'); opt.value = s.sessionId
      opt.textContent = (s.locked ? '🔒 ' : '') + (s.title || t('untitled')) + (s.active ? '  ·  ' + t('active') : '') + (s.updatedAt ? '  ·  ' + fmtTime(s.updatedAt) : '')
      if (s.sessionId === state.sessionId) opt.selected = true
      select.appendChild(opt)
    })
    var plan = state.plan
    $('meta').textContent = t('workspace') + ': ' + ((plan && plan.cwd) || '—') + (plan && plan.createdAt ? '  ·  ' + fmtTime(new Date(plan.createdAt).toISOString()) : '')
  }
  function refreshSessions() {
    return invoke('sdc.list').then(function (res) {
      if (!res || res.ok !== true) {
        state.sessions = []
        state.banner = { kind: 'error', text: tf('listFailed', { msg: String(res && res.error || t('unknown')) }) }
        renderSessions(); renderBanner(); return
      }
      // A session we deleted (or that the host reported as gone) never comes back.
      state.sessions = (Array.isArray(res.sessions) ? res.sessions : []).filter(function (s) { return !state.gone.has(s.sessionId) })
      if (res.preselectSessionId && !state.gone.has(res.preselectSessionId) && state.sessions.some(function (s) { return s.sessionId === res.preselectSessionId })) state.sessionId = res.preselectSessionId
      if (!state.sessionId || !state.sessions.some(function (s) { return s.sessionId === state.sessionId })) {
        var activeAlive = res.activeSessionId && state.sessions.some(function (s) { return s.sessionId === res.activeSessionId }) ? res.activeSessionId : null
        state.sessionId = activeAlive || (state.sessions[0] && state.sessions[0].sessionId) || null
      }
      renderSessions()
    })
  }
  function isMissingSessionError(message) {
    var text = String(message || '')
    return /NOT_FOUND/i.test(text) || /session not found/i.test(text)
  }
  // Forget a session the host no longer has: drop it from the list and the selection.
  function dropGoneSession(sessionId) {
    if (!sessionId) return
    state.gone.add(sessionId)
    state.sessions = state.sessions.filter(function (s) { return s.sessionId !== sessionId })
    if (state.sessionId === sessionId) state.sessionId = null
    renderSessions()
  }
  function loadPlan() {
    state.plan = null; state.checked = new Set(); state.checkedDelivered = new Set(); state.previews = new Map(); renderPlan()
    if (!state.sessionId) return Promise.resolve()
    $('planSummary').textContent = t('loading')
    return invoke('sdc.plan', { sessionId: state.sessionId }).then(function (res) {
      if (!res || res.ok !== true) {
        var msg = String(res && res.error || t('unknown'))
        if (state.sessionId && isMissingSessionError(msg)) {
          dropGoneSession(state.sessionId)
          state.plan = null
          state.banner = { kind: 'ok', text: t('sessionGone') }
          renderPlan(); renderBanner()
          return refreshSessions().then(loadPlan)
        }
        state.plan = null
        state.banner = { kind: 'error', text: tf('planFailed', { msg: msg }) }
        $('planSummary').textContent = ''
        renderBanner(); return
      }
      state.plan = res
      state.checked = new Set((res.candidates || []).filter(function (c) { return c.preselect !== false }).map(function (c) { return c.path }))
      renderSessions(); renderPlan()
    })
  }
  // Show the result for a moment, then let the host close the panel window.
  function closePanel() {
    state.busy = true
    renderButtons()
    setTimeout(function () {
      invoke('sdc.close').then(function () { try { window.close() } catch (error) {} })
    }, 550)
  }
  function doDelete(files) {
    if (state.busy || !state.sessionId) return
    if (state.plan && state.plan.locked === true) { state.banner = { kind: 'error', text: t('lockedRefused') }; renderBanner(); return }
    var sessionId = state.sessionId; state.busy = true; state.banner = null; renderBanner(); renderButtons()
    invoke('sdc.delete', { sessionId: sessionId, files: files }).then(function (res) {
      state.busy = false
      var removed = res && Array.isArray(res.removed) ? res.removed : []
      var failed = res && Array.isArray(res.failed) ? res.failed : []
      var detail = removed.length > 0 ? tf('filesRecycled', { n: removed.length }) : ''
      if (res && res.sessionDeleted) {
        dropGoneSession(sessionId)
        state.plan = null
        state.banner = { kind: 'ok', text: tf('deletedOk', { files: detail }) }
      } else if (res && res.sessionError === 'session-locked') {
        state.banner = { kind: 'error', text: t('lockedRefused') }
      } else {
        state.banner = { kind: 'error', text: tf('sessionFailed', { msg: String(res && res.sessionError || res && res.error || t('unknown')), files: detail }), details: failed.map(function (f) { return f.rel + ' — ' + f.error }) }
      }
      if (removed.length > 0 && res && res.sessionDeleted && failed.length > 0) {
        state.banner.details = failed.map(function (f) { return f.rel + ' — ' + f.error })
        state.banner.text += ' ' + tf('filesFailed', { n: failed.length }).trim()
      }
      renderBanner()
      // One-shot flow: the panel was opened to delete this session, so close it when done.
      if (res && res.sessionDeleted && failed.length === 0) { closePanel(); return }
      return refreshSessions().then(loadPlan)
    })
  }
  function toggleLock() {
    if (state.busy || !state.sessionId) return
    var sessionId = state.sessionId
    var wanted = !(state.plan && state.plan.locked === true)
    var title = ''
    state.sessions.forEach(function (s) { if (s.sessionId === sessionId && s.title) title = s.title })
    state.busy = true; state.banner = null; renderBanner(); renderButtons()
    invoke('sdc.lock', { sessionId: sessionId, locked: wanted, title: title }).then(function (res) {
      state.busy = false
      if (!res || res.ok !== true) {
        state.banner = { kind: 'error', text: tf('lockFailed', { msg: String(res && res.error || t('unknown')) }) }
        renderBanner(); renderButtons(); return
      }
      state.banner = { kind: 'ok', text: res.locked ? t('lockedOn') : t('lockedOff') }
      renderBanner()
      return refreshSessions().then(loadPlan)
    })
  }
  function bind() {
    $('refresh').addEventListener('click', function () { state.banner = null; renderBanner(); refreshSessions().then(loadPlan) })
    $('lockToggle').addEventListener('click', function () { toggleLock() })
    $('session').addEventListener('change', function (event) { state.sessionId = event.target.value || null; state.banner = null; renderBanner(); loadPlan() })
    $('sessionOnly').addEventListener('click', function () { doDelete([]) })
    $('withFiles').addEventListener('click', function () { var files = []; state.checked.forEach(function (p) { files.push(p) }); state.checkedDelivered.forEach(function (p) { files.push(p) }); doDelete(files) })
    $('selectAll').addEventListener('click', function () { (state.plan && state.plan.candidates || []).forEach(function (c) { state.checked.add(c.path) }); renderPlan() })
    $('selectNone').addEventListener('click', function () { state.checked = new Set(); state.checkedDelivered = new Set(); renderPlan() })
    // Coming back to the panel: pick up sessions deleted in the sidebar meanwhile.
    window.addEventListener('focus', function () {
      var before = state.sessionId
      refreshSessions().then(function () { if (state.sessionId !== before) return loadPlan() })
    })
  }
  function init() {
    applyAppearance(null)
    if (bridge && typeof bridge.on === 'function') bridge.on('appearance:changed', applyAppearance)
    invoke('app.getAppearance').then(function (appearance) { applyAppearance(appearance || null); applyCopy(); renderButtons() })
    bind(); refreshSessions().then(loadPlan)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()

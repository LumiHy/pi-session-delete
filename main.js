'use strict'
/**
 * io.github.lumihy.session-delete — PI client plugin entry.
 *
 * Command: 删除会话并清理脚本 / Delete session and clean its files → opens the panel. The panel talks to this file
 * through window.pluginBridge.invoke(channel, payload) → onPanelInvoke:
 *   sdc.list    → sessions plus the active session id
 *   sdc.plan    → conservative cleanup plan for one session
 *   sdc.delete  → recycle the chosen scripts (plan ∩ request), then delete the session
 *
 * Scripts go to the Windows Recycle Bin (recoverable). The session itself is
 * deleted through pi.session.delete (transcript and session data).
 */
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const path = require('node:path')
const { computePlan, resolveInside } = require('./plan.js')
const { recycleFiles } = require('./recycle.js')

const os = require('node:os')
const LOG_DIR = path.join(os.homedir(), '.pi-desktop', 'logs')
try { fs.mkdirSync(LOG_DIR, { recursive: true }) } catch (error) {}
const LOG = path.join(LOG_DIR, 'session-delete-clean.log')

function log(line) {
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + line + '\n', 'utf8') } catch {}
}

// Locked sessions (sessionId -> { lockedAt, title }). A locked session cannot be
// deleted — deleteFor refuses it, so the panel and the menu item both respect it.
const DATA_DIR = path.join(path.dirname(LOG_DIR), 'plugin-data', 'io.github.lumihy.session-delete')
const LOCK_FILE = path.join(DATA_DIR, 'locks.json')
function readLocks() {
  try {
    if (!fs.existsSync(LOCK_FILE)) return {}
    const parsed = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    log('readLocks failed ' + String(error && error.message || error))
    return {}
  }
}
function writeLocks(map) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(LOCK_FILE, JSON.stringify(map, null, 2) + '\n', 'utf8')
  } catch (error) {
    log('writeLocks failed ' + String(error && error.message || error))
  }
}
function isLocked(sessionId) { return !!readLocks()[sessionId] }
function lockIds() { return Object.keys(readLocks()) }
function setLock(sessionId, locked, title) {
  const map = readLocks()
  if (locked) map[sessionId] = { lockedAt: new Date().toISOString(), title: title || '' }
  else delete map[sessionId]
  writeLocks(map)
  log('lock session=' + sessionId + ' locked=' + locked + ' total=' + Object.keys(map).length)
  return map
}

// Sessions deleted through this plugin. The host list can keep reporting a session
// for a while after it was deleted, so those ids stay hidden until the host list
// finally drops them (or the tombstone ages out).
const GONE_FILE = path.join(DATA_DIR, 'gone.json')
const GONE_TTL_MS = 7 * 24 * 60 * 60 * 1000
function readGone() {
  try {
    if (!fs.existsSync(GONE_FILE)) return {}
    const parsed = JSON.parse(fs.readFileSync(GONE_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    log('readGone failed ' + String(error && error.message || error))
    return {}
  }
}
function writeGone(map) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(GONE_FILE, JSON.stringify(map, null, 2) + '\n', 'utf8')
  } catch (error) {
    log('writeGone failed ' + String(error && error.message || error))
  }
}
function markGone(sessionId) {
  if (!sessionId) return
  const map = readGone()
  map[sessionId] = new Date().toISOString()
  writeGone(map)
  log('gone marked session=' + sessionId + ' total=' + Object.keys(map).length)
}

async function collectMessages(sessionId) {
  const items = []
  let cursor
  for (let page = 0; page < 400; page++) {
    const request = cursor === undefined ? { sessionId } : { sessionId, cursor }
    const response = await pi.session.listMessages(request)
    const list = response && Array.isArray(response.items) ? response.items : []
    items.push(...list)
    if (!response || !response.nextCursor || list.length === 0) break
    cursor = response.nextCursor
  }
  return items
}

// The plan is computed as soon as a session is picked (or the panel starts opening)
// and handed out from this short cache, so the panel does not wait on the workspace
// scan every time it refreshes, previews or locates a file.
const PLAN_WARM_MS = 45000
const planWarm = new Map()
const planInFlight = new Map()
function rememberPlan(sessionId, plan) {
  planWarm.set(sessionId, { at: Date.now(), plan })
  while (planWarm.size > 12) planWarm.delete(planWarm.keys().next().value)
}
function decoratePlan(sessionId, plan) {
  return { ...plan, locked: isLocked(sessionId) }
}
async function computePlanFor(sessionId) {
  const started = Date.now()
  const meta = await pi.session.get({ sessionId })
  const messages = await collectMessages(sessionId)
  const plan = computePlan({ meta, messages, sessionId })
  let live = false
  try {
    const active = await pi.session.getActive()
    live = !!active && active.sessionId === sessionId && !!active.activeTurn
  } catch (error) { /* liveness is a UI hint only */ }
  const result = { ok: true, sessionId, title: plan.title, cwd: plan.cwd, createdAt: plan.createdAt, live, locked: false, candidates: plan.candidates, delivered: plan.delivered || [], notes: plan.notes }
  rememberPlan(sessionId, result)
  log('plan session=' + sessionId + ' cwd=' + plan.cwd + ' candidates=' + plan.candidates.length + ' ms=' + (Date.now() - started) + ' notes=' + JSON.stringify(plan.notes))
  return result
}
async function planFor(sessionId, options) {
  const started = Date.now()
  const allowWarm = !!(options && options.allowWarm)
  if (allowWarm) {
    const warm = planWarm.get(sessionId)
    if (warm && Date.now() - warm.at < PLAN_WARM_MS) {
      log('plan session=' + sessionId + ' warm ms=' + (Date.now() - started))
      return decoratePlan(sessionId, warm.plan)
    }
    const pending = planInFlight.get(sessionId)
    if (pending) {
      const shared = await pending
      log('plan session=' + sessionId + ' shared ms=' + (Date.now() - started))
      return decoratePlan(sessionId, shared)
    }
  }
  const promise = computePlanFor(sessionId)
  planInFlight.set(sessionId, promise)
  try { return decoratePlan(sessionId, await promise) } finally { planInFlight.delete(sessionId) }
}
// Start the plan before the panel finishes opening, so it shows up already filled in.
function warmPlan(sessionId) {
  if (!sessionId || planInFlight.has(sessionId)) return
  planFor(sessionId, { allowWarm: false }).catch(error => log('warm failed ' + String(error && error.message || error)))
}
function warmActivePlan() {
  ;(async () => {
    try {
      const active = await pi.session.getActive()
      if (active && active.sessionId) warmPlan(active.sessionId)
    } catch (error) {}
  })()
}

async function deleteFor(sessionId, requestedFiles) {
  if (isLocked(sessionId)) {
    log('delete refused: session is locked session=' + sessionId)
    return { ok: false, sessionId, sessionDeleted: false, sessionError: 'session-locked', locked: true, removed: [], failed: [] }
  }
  let plan = null
  try { plan = await planFor(sessionId, { allowWarm: true }) } catch (error) { log('delete: plan failed ' + String(error && error.stack || error)) }
  const allowed = new Map((plan ? [...plan.candidates, ...(plan.delivered || [])] : []).map(c => [c.path.toLowerCase(), c]))
  const relOf = p => { const hit = (plan ? [...plan.candidates, ...(plan.delivered || [])] : []).find(c => c.path === p); return hit ? hit.rel : path.basename(p) }
  const targets = []
  if (Array.isArray(requestedFiles)) {
    for (const p of requestedFiles) {
      if (typeof p !== 'string' || p === '') continue
      const candidate = allowed.get(path.resolve(p).toLowerCase())
      if (candidate && !targets.includes(candidate)) targets.push(candidate)
    }
  }
  // Re-validate right before touching the disk: the path must still resolve to the
  // same regular file inside the workspace with no symbolic link or junction on the
  // way. Anything else is dropped instead of being sent to the Recycle Bin.
  const safeTargets = []
  for (const candidate of targets) {
    const safe = plan && plan.cwd ? resolveInside(plan.cwd, candidate.path) : { ok: false, reason: 'no-plan' }
    if (!safe.ok || path.resolve(safe.real).toLowerCase() !== path.resolve(candidate.path).toLowerCase()) {
      log('delete: skipped unsafe path ' + String(candidate.path) + ' (' + (safe.ok ? 'resolves elsewhere' : safe.reason) + ')')
      continue
    }
    safeTargets.push({ ...candidate, path: safe.real })
  }
  const recycled = recycleFiles(safeTargets.map(c => c.path))
  const removed = recycled.removed.map(relOf)
  const failed = recycled.failed.map(f => ({ rel: relOf(f.path), error: f.error }))
  log('delete: files chosen=' + targets.length + ' safe=' + safeTargets.length + ' removed=' + removed.length + ' failed=' + failed.length + ' ' + JSON.stringify(removed))
  let sessionDeleted = false
  let sessionError = null
  try {
    const result = await pi.session.delete({ sessionId })
    sessionDeleted = !result || result.deleted !== false
    if (!sessionDeleted) sessionError = 'host reported the session was not deleted'
  } catch (error) {
    sessionError = String(error && error.message || error)
  }
  log('delete: session=' + sessionId + ' deleted=' + sessionDeleted + (sessionError ? ' error=' + sessionError : ''))
  if (sessionDeleted) { markGone(sessionId); planWarm.delete(sessionId) }
  return { ok: sessionDeleted, sessionId, sessionDeleted, sessionError, removed, failed }
}

let pendingSessionId = null
async function listSessions() {
  const started = Date.now()
  const listed = await pi.session.list({})
  const items = listed && Array.isArray(listed.items) ? listed.items : []
  const gone = readGone()
  const now = Date.now()
  let pruned = false
  for (const [id, at] of Object.entries(gone)) {
    const stamp = Date.parse(at || '')
    const stillListed = items.some(s => s && s.sessionId === id)
    if (!stillListed || !Number.isFinite(stamp) || now - stamp > GONE_TTL_MS) { delete gone[id]; pruned = true }
  }
  if (pruned) writeGone(gone)
  const alive = items.filter(s => s && s.sessionId && !Object.prototype.hasOwnProperty.call(gone, s.sessionId))
  if (alive.length !== items.length) log('list: host listed=' + items.length + ' after tombstones=' + alive.length)
  let activeSessionId = null
  try { const active = await pi.session.getActive(); activeSessionId = active && active.sessionId || null } catch (error) {}
  if (activeSessionId && !alive.some(s => s.sessionId === activeSessionId)) activeSessionId = null
  const sessions = alive.map(s => ({
    sessionId: s.sessionId,
    title: s.title || '(untitled)',
    createdAt: s.createdAt || null,
    updatedAt: s.updatedAt || null,
    messageCount: typeof s.messageCount === 'number' ? s.messageCount : null,
    active: s.sessionId === activeSessionId,
    locked: isLocked(s.sessionId),
  }))
  const preselect = pendingSessionId
  pendingSessionId = null
  log('list sessions=' + sessions.length + ' ms=' + (Date.now() - started))
  return { ok: true, sessions, activeSessionId, preselectSessionId: preselect }
}

async function onPanelInvoke(channel, payload) {
  try {
    switch (channel) {
      case 'sdc.list':
        return await listSessions()
      case 'sdc.plan': {
        const sessionId = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
        if (!sessionId) return { ok: false, error: 'missing sessionId' }
        return await planFor(sessionId, { allowWarm: true })
      }
      case 'sdc.preview': {
        const sid = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
        const wanted = payload && typeof payload.path === 'string' ? path.resolve(payload.path).toLowerCase() : ''
        if (!sid || !wanted) return { ok: false, error: 'missing sessionId or path' }
        const plan = await planFor(sid, { allowWarm: true })
        const hit = plan.candidates.find(c => c.path.toLowerCase() === wanted) || (plan.delivered || []).find(c => c.path.toLowerCase() === wanted)
        if (!hit) return { ok: false, error: 'not in plan' }
        const ext = path.extname(hit.path).toLowerCase()
        const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }[ext]
        if (!mime) return { ok: false, error: 'not an image' }
        const stat = fs.statSync(hit.path)
        if (stat.size > 8 * 1024 * 1024) return { ok: false, error: 'image larger than 8 MB' }
        const data = fs.readFileSync(hit.path).toString('base64')
        return { ok: true, mime, size: stat.size, dataUrl: 'data:' + mime + ';base64,' + data }
      }
      case 'sdc.reveal': {
        const sid = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
        const wanted = payload && typeof payload.path === 'string' ? path.resolve(payload.path).toLowerCase() : ''
        if (!sid || !wanted) return { ok: false, error: 'missing sessionId or path' }
        const plan = await planFor(sid, { allowWarm: true })
        const hit = plan.candidates.find(c => c.path.toLowerCase() === wanted) || (plan.delivered || []).find(c => c.path.toLowerCase() === wanted)
        if (!hit) return { ok: false, error: 'not in plan' }
        if (!fs.existsSync(hit.path)) return { ok: false, error: 'missing' }
        if (process.platform === 'win32') spawn('explorer.exe', ['/select,', hit.path], { detached: true, stdio: 'ignore' }).unref()
        else if (process.platform === 'darwin') spawn('open', ['-R', hit.path], { detached: true, stdio: 'ignore' }).unref()
        else spawn('xdg-open', [path.dirname(hit.path)], { detached: true, stdio: 'ignore' }).unref()
        return { ok: true }
      }
      case 'sdc.locks':
        return { ok: true, ids: lockIds(), locks: readLocks() }
      case 'sdc.lock': {
        const sessionId = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
        if (!sessionId) return { ok: false, error: 'missing sessionId' }
        const was = isLocked(sessionId)
        const wanted = payload && typeof payload.locked === 'boolean' ? payload.locked : !was
        const title = payload && typeof payload.title === 'string' ? payload.title : ''
        const map = setLock(sessionId, wanted, title)
        return { ok: true, sessionId, locked: wanted, ids: Object.keys(map) }
      }
      case 'sdc.delete': {
        const sessionId = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
        if (!sessionId) return { ok: false, error: 'missing sessionId' }
        return await deleteFor(sessionId, payload && payload.files)
      }
      case 'sdc.close': {
        // The panel closes itself once the delete is done, so the flow is
        // right-click a session -> tick files -> delete -> panel gone.
        setTimeout(() => {
          try { Promise.resolve(pi.ui.closePanel()).catch(error => log('closePanel failed ' + String(error && error.message || error))) } catch (error) {}
        }, 0)
        return { ok: true }
      }
      default:
        return { ok: false, error: 'unknown channel: ' + String(channel) }
    }
  } catch (error) {
    log('panel channel ' + String(channel) + ' failed ' + String(error && error.stack || error))
    return { ok: false, error: String(error && error.message || error) }
  }
}

async function selfTest() {
  try {
    const list = await listSessions()
    const rows = []
    for (const s of list.sessions) {
      try {
        const plan = await planFor(s.sessionId)
        if (plan.candidates.length > 0) rows.push({ sessionId: s.sessionId, title: s.title, cwd: plan.cwd, count: plan.candidates.length, rels: plan.candidates.slice(0, 8).map(c => c.rel) })
      } catch (error) { rows.push({ sessionId: s.sessionId, error: String(error && error.message || error) }) }
    }
    rows.sort((a, b) => (b.count || 0) - (a.count || 0))
    log('selftest rows=' + JSON.stringify(rows))
  } catch (error) { log('selftest failed ' + String(error && error.stack || error)) }
}

const COMMAND_ID = 'io.github.lumihy.session-delete.open'
function panelTitle() {
  try {
    const locale = (pi.appearance && typeof pi.appearance.locale === 'string' && pi.appearance.locale) ||
      (pi.ui && typeof pi.ui.locale === 'string' && pi.ui.locale) || ''
    if (locale && /^zh/i.test(locale)) return '删除会话并清理脚本'
    if (locale) return 'Delete session and clean its files'
  } catch (error) {}
  return '删除会话并清理脚本'
}

async function onLoad() {
  log('loaded ' + new Date().toISOString())
  try {
    await pi.commands.register({
      id: COMMAND_ID,
      title: '删除会话并清理脚本 · Delete session and clean its files',
      keywords: ['delete', 'session', 'cleanup', '脚本', '删除', '会话', '清理'],
      category: '会话 Session',
      run: async () => { warmActivePlan(); await pi.ui.openPanel({ title: panelTitle() }) },
    })
  } catch (error) { log('command register failed ' + String(error && error.message || error)) }
  if (fs.existsSync(path.join(__dirname, 'selftest.flag'))) await selfTest()
}

async function onUnload() {
  try { await pi.commands.unregister(COMMAND_ID) } catch (error) {}
}

/** Renderer extension bridge: opens the panel from the injected context-menu item. */
async function onRendererCall(method, args) {
  if (method === 'open-panel') {
    pendingSessionId = args && typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : null
    warmPlan(pendingSessionId)
    if (!pendingSessionId) warmActivePlan()
    await pi.ui.openPanel({ title: panelTitle() })
    return { ok: true, sessionId: pendingSessionId }
  }
  if (method === 'lock-state') {
    const sessionId = args && typeof args.sessionId === 'string' ? args.sessionId : ''
    return { ok: true, sessionId, locked: sessionId !== '' && isLocked(sessionId), ids: lockIds() }
  }
  if (method === 'toggle-lock') {
    const sessionId = args && typeof args.sessionId === 'string' ? args.sessionId : ''
    if (!sessionId) return { ok: false, error: 'missing sessionId' }
    const was = isLocked(sessionId)
    const wanted = args && typeof args.locked === 'boolean' ? args.locked : !was
    const title = args && typeof args.title === 'string' ? args.title : ''
    const map = setLock(sessionId, wanted, title)
    return { ok: true, sessionId, locked: wanted, ids: Object.keys(map) }
  }
  return { ok: false, error: 'unknown method: ' + String(method) }
}
module.exports = { onLoad, onUnload, onPanelInvoke, onRendererCall }






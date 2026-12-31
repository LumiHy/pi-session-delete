'use strict'
/**
 * Conversation-scoped cleanup planning for PI-client sessions.
 *
 * Candidates = files this conversation produced/touched: path tokens in its tool
 * arguments + files born inside its activity bursts (gaps > 30 min split).
 * Delivered files are NEVER deleted and are listed separately:
 *   - via 'present' (files the session named as deliverables)
 *   - via 'embedded': workspace files whose content hash matches a resource
 *     embedded in a presented office document (pptx/docx/xlsx/epub)
 *   - via 'mentioned': files whose name appears in the assistant's replies
 *     (rendered/discussed results), with the position of that message
 * Everything else in the candidate set stays ticked by default.
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const DEFAULT_POLICY = {
  protectNames: [
    'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'tsconfig.json', 'pyproject.toml',
    'requirements.txt', 'Cargo.toml', 'go.mod', 'AGENTS.md', 'CLAUDE.md',
  ],
  officeArchives: ['.pptx', '.docx', '.xlsx', '.epub', '.odt', '.ods', '.odp'],
  maxCandidates: 300,
  idleGapMs: 30 * 60 * 1000,
}
const NEW_FILE_SLACK_MS = 90_000
const IMAGE_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }

function lowerSet(list, fallback) {
  if (!Array.isArray(list)) return new Set((fallback || []).map(x => String(x).toLowerCase()))
  return new Set(list.filter(x => typeof x === 'string' && x !== '').map(x => x.toLowerCase()))
}
function loadPolicy() {
  let raw = {}
  try {
    const file = path.join(__dirname, 'config.json')
    if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}
  } catch { raw = {} }
  const num = (v, d) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : d)
  return {
    protectNames: lowerSet(raw.protectNames, DEFAULT_POLICY.protectNames),
    officeArchives: lowerSet(raw.officeArchives, DEFAULT_POLICY.officeArchives),
    maxCandidates: num(raw.maxCandidates, DEFAULT_POLICY.maxCandidates),
    idleGapMs: num(raw.idleGapMs, DEFAULT_POLICY.idleGapMs),
  }
}
function cmp(p) { return process.platform === 'win32' ? p.toLowerCase() : p }
function realOrResolved(p) { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
function insideDirectory(cwd, abs) {
  const base = cmp(cwd); const target = cmp(abs)
  if (target === base) return false
  const prefix = base.endsWith(path.sep) ? base : base + path.sep
  return target.startsWith(prefix)
}
/**
 * True when any segment of `abs` below `cwd` is a symbolic link or a Windows
 * junction. Such a path only *looks* like it lives inside the workspace.
 */
function hasLinkedSegment(cwd, abs) {
  let current = abs
  for (let hop = 0; hop < 512; hop++) {
    if (cmp(current) === cmp(cwd)) return false
    let stat
    try { stat = fs.lstatSync(current) } catch { return true }
    if (stat.isSymbolicLink()) return true
    const parent = path.dirname(current)
    if (parent === current) return true
    current = parent
  }
  return true
}
/**
 * Validate a path against the workspace and return its real location.
 * ok:false reasons — 'outsideWorkspace': not lexically inside cwd, reachable
 * only through a link/junction, or its real path escapes cwd; 'missing': gone
 * or not a regular file. Callers must act on `real`, never on the raw path.
 */
function resolveInside(cwd, input) {
  const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(cwd, input)
  if (!insideDirectory(cwd, abs)) return { ok: false, reason: 'outsideWorkspace', abs }
  if (hasLinkedSegment(cwd, abs)) return { ok: false, reason: 'outsideWorkspace', abs }
  let real
  try { real = fs.realpathSync(abs) } catch { return { ok: false, reason: 'missing', abs } }
  if (!insideDirectory(cwd, real)) return { ok: false, reason: 'outsideWorkspace', abs }
  let stat
  try { stat = fs.lstatSync(real) } catch { return { ok: false, reason: 'missing', abs } }
  if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, reason: 'missing', abs }
  return { ok: true, abs, real, stat }
}
function sha256File(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } catch { return null }
}
// git ls-files and archive extraction are the slowest steps of a plan; both are
// cached briefly so refreshing, previewing or locating a file stays instant.
const GIT_CACHE_MS = 20_000
const gitCache = new Map()
function gitTrackedPaths(cwd) {
  const cacheKey = cmp(realOrResolved(cwd))
  const hit = gitCache.get(cacheKey)
  if (hit && Date.now() - hit.at < GIT_CACHE_MS) return hit.value
  let dir = realOrResolved(cwd)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  try {
    const out = execFileSync('git', ['-C', cwd, 'ls-files', '-z'], { timeout: 8000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const tracked = new Set()
    for (const rel of String(out).split('\0')) { if (rel !== '') tracked.add(cmp(path.resolve(cwd, rel))) }
    if (gitCache.size > 16) gitCache.clear()
    gitCache.set(cacheKey, { at: Date.now(), value: tracked })
    return tracked
  } catch { return 'unavailable' }
}
const archiveCache = new Map()
function archiveMemberHashes(archive) {
  let stat
  try { stat = fs.statSync(archive) } catch { return new Set() }
  const cacheKey = cmp(realOrResolved(archive)) + '|' + stat.mtimeMs + '|' + stat.size
  const cached = archiveCache.get(cacheKey)
  if (cached) return cached
  const out = new Set()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-embed-'))
  try {
    execFileSync('tar.exe', ['-xf', archive, '-C', tmp], { timeout: 30000, stdio: 'ignore', windowsHide: true })
    let budget = 200 * 1024 * 1024
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!entry.isFile()) continue
        let stat; try { stat = fs.statSync(full) } catch { continue }
        if (stat.size <= 0 || stat.size > 80 * 1024 * 1024 || stat.size > budget) continue
        budget -= stat.size
        const digest = sha256File(full)
        if (digest) out.add(digest)
      }
    }
    walk(tmp)
  } catch { /* unreadable archive */ } finally { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} }
  if (archiveCache.size > 24) archiveCache.clear()
  archiveCache.set(cacheKey, out)
  return out
}
function collectStrings(value, out, depth) {
  if (value === null || value === undefined || depth > 8) return
  if (typeof value === 'string') { out.push(value); return }
  if (Array.isArray(value)) { for (const item of value) collectStrings(item, out, depth + 1); return }
  if (typeof value === 'object') { for (const item of Object.values(value)) collectStrings(item, out, depth + 1) }
}
function extractEvidence(messages) {
  const presented = new Set()
  const argTexts = []
  const replies = []
  let index = 0
  for (const message of messages || []) {
    index++
    if (!message || typeof message !== 'object') continue
    if (message.role === 'tool' && message.tool && typeof message.tool === 'object') {
      const tool = message.tool
      const args = tool.args && typeof tool.args === 'object' ? tool.args : {}
      if (tool.name === 'present' && Array.isArray(args.files)) {
        for (const file of args.files) if (file && typeof file.path === 'string') presented.add(file.path)
      }
      collectStrings(args, argTexts, 0)
    } else if (message.role === 'assistant' && typeof message.content === 'string' && message.content) {
      replies.push({ index, seq: index, time: message.createdAt || null, text: message.content })
    }
  }
  let argText = argTexts.join('\n')
  if (argText.length > 16 * 1024 * 1024) argText = argText.slice(0, 16 * 1024 * 1024)
  return { presented, argText, replies }
}
const TOKEN_RE = /[^\s"'`()\[\]{},;:|<>]+?\.[A-Za-z][A-Za-z0-9]{0,7}/g
function tokensOf(text) {
  const set = new Set()
  if (typeof text !== 'string' || text === '') return set
  let match
  TOKEN_RE.lastIndex = 0
  while ((match = TOKEN_RE.exec(text)) !== null) {
    const token = match[0].replace(/[),.;:'"`]+$/, '')
    if (token.length > 3 && token.length < 400) set.add(token)
  }
  return set
}

function computePlan(input) {
  const policy = input.policy || loadPolicy()
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const sessionId = input.sessionId || meta.sessionId || ''
  const notes = []
  const title = typeof meta.title === 'string' ? meta.title : ''
  const cwdRaw = typeof meta.projectPath === 'string' && meta.projectPath
    ? meta.projectPath
    : (meta.history && typeof meta.history.projectPath === 'string' ? meta.history.projectPath : null)
  const createdAt = meta.createdAt ? (Date.parse(meta.createdAt) || 0) : 0
  if (!cwdRaw) {
    notes.push('session has no workspace path')
    return { sessionId, title, cwd: null, createdAt, candidates: [], delivered: [], notes }
  }
  const cwd = realOrResolved(cwdRaw)
  const { presented, argText, replies } = extractEvidence(input.messages)

  // activity bursts
  const stamps = []
  if (createdAt > 0) stamps.push(createdAt)
  for (const message of input.messages || []) {
    const stamp = message && message.createdAt ? Date.parse(message.createdAt) : NaN
    if (Number.isFinite(stamp) && stamp > 0) stamps.push(stamp)
  }
  stamps.sort((a, b) => a - b)
  const windows = []
  for (const stamp of stamps) {
    const last = windows[windows.length - 1]
    if (last && stamp - last[1] <= policy.idleGapMs) last[1] = stamp
    else windows.push([stamp, stamp])
  }
  for (const w of windows) { w[0] -= 60_000; w[1] += 120_000 }
  const inWindow = (born) => windows.some(w => born >= w[0] && born <= w[1])

  const deliveredMap = new Map()
  function addDelivered(abs, via, where) {
    const key = cmp(abs)
    if (deliveredMap.has(key)) {
      const existing = deliveredMap.get(key)
      if (via === 'present') existing.via = 'present'
      if (where && !existing.where) existing.where = where
      return
    }
    let size = 0
    try { size = fs.statSync(abs).size } catch {}
    deliveredMap.set(key, { path: abs, rel: path.relative(cwd, abs), size, via, ...(where ? { where } : {}) })
  }
  for (const p of presented) {
    const safe = resolveInside(cwd, p)
    if (safe.ok) addDelivered(safe.real, 'present')
  }
  const embeddedHashes = new Set()
  for (const p of presented) {
    const safe = resolveInside(cwd, p)
    if (!safe.ok) continue
    if (!policy.officeArchives.has(path.extname(safe.real).toLowerCase())) continue
    for (const h of archiveMemberHashes(safe.real)) embeddedHashes.add(h)
  }

  const gitTracked = gitTrackedPaths(cwd)
  const rejected = { outsideWorkspace: 0, hidden: 0, protectedName: 0, missing: 0, notNew: 0, gitTracked: 0, gitUnknown: 0, duplicate: 0 }
  const seen = new Set()
  const candidates = []

  function consider(rawPath, via) {
    const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd, rawPath)
    const key = cmp(abs)
    if (seen.has(key)) { rejected.duplicate++; return }
    seen.add(key)
    if (!insideDirectory(cwd, abs)) { rejected.outsideWorkspace++; return }
    const rel = path.relative(cwd, abs)
    if (rel.split(path.sep).slice(0, -1).some(s => s.startsWith('.'))) { rejected.hidden++; return }
    const base = path.basename(abs)
    if (base.startsWith('.')) { rejected.hidden++; return }
    if (policy.protectNames.has(base.toLowerCase())) { rejected.protectedName++; return }
    if (deliveredMap.has(key)) return
    // Everything below works on the verified real path: a link or junction between
    // cwd and the file (or a link leaf) must never be read, listed or recycled.
    const safe = resolveInside(cwd, abs)
    if (!safe.ok) { rejected[safe.reason]++; return }
    const real = safe.real
    const realKey = cmp(real)
    if (realKey !== key) {
      if (seen.has(realKey)) { rejected.duplicate++; return }
      seen.add(realKey)
    }
    const realRel = path.relative(cwd, real)
    const realBase = path.basename(real)
    if (realRel.split(path.sep).slice(0, -1).some(s => s.startsWith('.')) || realBase.startsWith('.')) { rejected.hidden++; return }
    if (policy.protectNames.has(realBase.toLowerCase())) { rejected.protectedName++; return }
    if (deliveredMap.has(realKey)) return
    const stat = safe.stat
    const born = Number(stat.birthtimeMs) || 0
    if (!(born > 0) || (createdAt > 0 && born + NEW_FILE_SLACK_MS < createdAt)) { rejected.notNew++; return }
    if (embeddedHashes.size > 0 && stat.size <= 80 * 1024 * 1024) {
      const digest = sha256File(real)
      if (digest && embeddedHashes.has(digest)) { addDelivered(real, 'embedded'); return }
    }
    if (gitTracked === 'unavailable') { rejected.gitUnknown++; return }
    if (gitTracked !== null && gitTracked.has(realKey)) { rejected.gitTracked++; return }
    candidates.push({ path: real, rel: realRel, size: stat.size, mtimeMs: Math.round(stat.mtimeMs), via, preselect: true })
    if (candidates.length >= policy.maxCandidates) notes.push('stopped after ' + policy.maxCandidates + ' candidates')
  }

  for (const token of tokensOf(argText)) {
    if (candidates.length >= policy.maxCandidates) break
    consider(token, 'arg')
  }
  if (candidates.length < policy.maxCandidates && createdAt > 0) {
    let walked = 0
    const walkTree = (dir, depth) => {
      if (candidates.length >= policy.maxCandidates || walked > 20000) return
      let entries
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (candidates.length >= policy.maxCandidates || walked > 20000) return
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const full = path.join(dir, entry.name)
        let stat
        try { stat = fs.lstatSync(full) } catch { continue }
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) { if (depth < 8) walkTree(full, depth + 1); continue }
        if (!stat.isFile()) continue
        walked++
        const born = Number(stat.birthtimeMs) || 0
        if (!inWindow(born)) continue
        consider(full, 'window')
      }
    }
    walkTree(cwd, 0)
  }

  // files whose name appears in the assistant's replies are deliverables: move them out of the junk list
  const mentioned = []
  for (const c of candidates) {
    const base = path.basename(c.path)
    const reply = replies.find(r => r.text.includes(base))
    if (reply) mentioned.push({ c, reply })
  }
  for (const { c, reply } of mentioned) {
    const at = candidates.indexOf(c)
    if (at >= 0) candidates.splice(at, 1)
    addDelivered(c.path, 'mentioned', { index: reply.index, time: reply.time })
  }
  if (deliveredMap.size > 0) notes.push('kept ' + deliveredMap.size + ' delivered file(s)')
  for (const [reason, count] of Object.entries(rejected)) if (count > 0) notes.push('skipped ' + count + ' (' + reason + ')')
  candidates.sort((a, b) => a.rel.localeCompare(b.rel))
  const delivered = Array.from(deliveredMap.values()).sort((a, b) => a.rel.localeCompare(b.rel))
  return { sessionId, title, cwd, createdAt, candidates, delivered, notes }
}

module.exports = { computePlan, loadPolicy, DEFAULT_POLICY, NEW_FILE_SLACK_MS, sha256File, IMAGE_EXT, tokensOf, resolveInside }
// Regression test for the AG004 finding: a symbolic link / NTFS junction inside the
// workspace that points outside the workspace must never produce a candidate, a
// delivered file, or a deletion target.
//
// Run with: node tests/ag004-symlink.test.mjs
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const { computePlan, resolveInside } = require(join(pluginDir, 'plan.js'))

const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : ' :: ' + detail))
}

const base = mkdtempSync(join(tmpdir(), 'session-delete-ag004-'))
const ws = join(base, 'ws')
const out = join(base, 'out')
mkdirSync(ws, { recursive: true })
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'secret.txt'), 'outside the workspace\n')
writeFileSync(join(ws, 'inside.txt'), 'inside the workspace\n')
const link = join(ws, 'outlink')
let junction = true
try { symlinkSync(out, link, 'junction') } catch { junction = false }
const leaf = join(ws, 'leaflink.txt')
try { symlinkSync(join(out, 'secret.txt'), leaf) } catch { /* needs admin on Windows; the junction case still proves the fix */ }

const createdAt = Date.now() - 5000
const tool = (name, args) => ({ role: 'tool', tool: { name, args } })
const plan = computePlan({
  sessionId: 'ag004',
  meta: { projectPath: ws, createdAt: new Date(createdAt).toISOString(), title: 'ag004' },
  messages: [
    tool('write', { path: 'outlink/secret.txt', content: 'x' }),
    tool('write', { path: join(ws, 'outlink', 'secret.txt').replace(/\\/g, '/'), content: 'x' }),
    tool('write', { path: 'leaflink.txt', content: 'x' }),
    tool('write', { path: 'inside.txt', content: 'x' }),
    tool('present', { files: [{ path: 'outlink/secret.txt' }, { path: 'leaflink.txt' }] }),
  ],
})
const outside = out.toLowerCase()
const paths = plan.candidates.map(c => c.path.toLowerCase())
check('no candidate resolves outside the workspace', paths.every(p => !p.startsWith(outside)), JSON.stringify(plan.candidates.map(c => c.rel)))
check('junction child is not a candidate', !paths.some(p => p.includes('outlink')), JSON.stringify(paths))
check('symlink leaf is not a candidate', !paths.some(p => p.endsWith('leaflink.txt')), JSON.stringify(paths))
check('a real workspace file is still a candidate', !junction || paths.some(p => p.endsWith('inside.txt')), JSON.stringify(plan.candidates.map(c => c.rel)))
check('linked files are not listed as delivered', (plan.delivered || []).every(d => !d.path.toLowerCase().startsWith(outside) && !d.path.toLowerCase().includes('outlink') && !d.path.toLowerCase().endsWith('leaflink.txt')), JSON.stringify((plan.delivered || []).map(d => d.rel)))
check('skipped links are counted as outsideWorkspace', !junction || plan.notes.some(n => /skipped \d+ \(outsideWorkspace\)/.test(n)), JSON.stringify(plan.notes))
check('resolveInside rejects a linked path', junction ? resolveInside(ws, join(ws, 'outlink', 'secret.txt')).ok === false : true)
check('resolveInside accepts a real workspace file', resolveInside(ws, join(ws, 'inside.txt')).ok === true)
const main = readFileSync(join(pluginDir, 'main.js'), 'utf8')
check('deleteFor re-validates each path with resolveInside before recycling', /resolveInside\(plan\.cwd, candidate\.path\)/.test(main) && /recycleFiles\(safeTargets/.test(main))
check('the outside file is untouched', existsSync(join(out, 'secret.txt')))

try { rmSync(base, { recursive: true, force: true }) } catch {}
const failed = results.filter(ok => !ok).length
console.log('\n' + results.length + ' checks, ' + failed + ' failed' + (junction ? '' : ' (junction creation not permitted on this machine)'))
if (failed > 0) process.exit(1)

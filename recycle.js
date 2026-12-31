'use strict'
/**
 * Move files to the Windows Recycle Bin (recoverable) through
 * Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile, one PowerShell call for
 * the whole batch. Non-Windows falls back to the platform trash command.
 */
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

function quotePowerShell(s) {
  return "'" + String(s).replace(/'/g, "''") + "'"
}

function recycleBatchWindows(files) {
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    '$files = @(' + files.map(quotePowerShell).join(',') + ')',
    'foreach ($f in $files) {',
    '  try {',
    "    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin, [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)",
    "    Write-Output ('OK' + [char]9 + $f)",
    '  } catch {',
    "    Write-Output ('ERR' + [char]9 + $f + [char]9 + $_.Exception.Message)",
    '  }',
    '}',
  ].join('\n')
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 90_000, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  })
}

/**
 * Recycle the given regular files.
 * @param {string[]} files absolute paths inside the validated plan
 * @returns {{ removed: string[], failed: { path: string, error: string }[] }}
 */
function recycleFiles(files) {
  const removed = []
  const failed = []
  const list = Array.from(new Set(files.filter(f => typeof f === 'string' && f !== '')))
  if (list.length === 0) return { removed, failed }
  let output = ''
  if (process.platform === 'win32') {
    try { output = recycleBatchWindows(list) } catch (error) {
      output = String((error && error.stdout) || '') + '\n' + String((error && error.stderr) || (error && error.message) || error)
    }
  } else {
    for (const f of list) {
      try { execFileSync('trash', [f], { timeout: 15_000 }) } catch (error) {
        failed.push({ path: f, error: String(error && error.message || error) })
      }
    }
    for (const f of list) if (!failed.some(x => x.path === f)) removed.push(f)
    return { removed, failed }
  }
  const reported = new Map()
  for (const line of String(output).split(/\r?\n/)) {
    const parts = line.split('\t')
    if (parts[0] === 'OK' && parts[1]) reported.set(parts[1], { ok: true })
    else if (parts[0] === 'ERR' && parts[1]) reported.set(parts[1], { ok: false, error: (parts[2] || 'recycle failed').trim() })
  }
  for (const f of list) {
    const info = reported.get(f)
    const exists = fs.existsSync(f)
    if (info && info.ok && !exists) removed.push(f)
    else failed.push({ path: f, error: !info ? (output.trim().slice(-200) || 'no recycle result') : (info.ok ? 'file still exists after recycle' : info.error) })
  }
  return { removed, failed }
}

module.exports = { recycleFiles }
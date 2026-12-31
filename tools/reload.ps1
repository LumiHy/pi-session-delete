# Hot-reload the PI dev plugin without touching the app: appending a byte to
# main.js makes the plugin watcher reload it (unchanged permissions never
# prompt). Prints the tail of delete.log to confirm.
$pluginDir = Split-Path -Parent $PSScriptRoot
$main = Join-Path $pluginDir 'main.js'
[System.IO.File]::AppendAllText($main, "`n", (New-Object System.Text.UTF8Encoding($false)))
Start-Sleep -Seconds 5
$log = Join-Path (Join-Path $env:USERPROFILE '.pi-desktop\logs') 'session-delete-clean.log'
if (Test-Path $log) {
  Write-Output '--- delete.log tail ---'
  Get-Content -Path $log -Tail 8
} else { Write-Output 'session-delete-clean.log not found yet (plugin may still be loading)' }
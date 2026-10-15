# dbx desktop dev launcher (Windows)
# One-shot: vite dev server (:1420) + desktop client (cargo run -p dbx)
# Usage: powershell -ExecutionPolicy Bypass -File .\start-dbx.ps1
$ErrorActionPreference = "Stop"
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectDir

# 0) Stop any running desktop client (tray leftovers conflict with single-instance)
Get-Process dbx -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1

# 1) vite dev server (tauri mode, fixed port 1420)
function Test-Vite {
  try { $null = Invoke-WebRequest -Uri "http://localhost:1420/" -UseBasicParsing -TimeoutSec 2; return $true } catch { return $false }
}
if (-not (Test-Vite)) {
  Write-Host "[start-dbx] starting vite dev server on :1420 ..."
  $env:TAURI_ENV_ARCH = "x86_64"   # vite.config.ts only checks existence -> tauri mode uses 1420
  $outLog = Join-Path $env:TEMP "dbx-vite.log"
  $errLog = Join-Path $env:TEMP "dbx-vite.err.log"
  # Any executable form is fine: pnpm.exe (winget standalone), pnpm.cmd (npm shim), etc.
  $pnpm = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue
  if ($pnpm) {
    $null = Start-Process -FilePath $pnpm.Source -ArgumentList "dev" -WorkingDirectory $ProjectDir `
      -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  } else {
    # Fallback: WorkBuddy-managed node + pnpm (when pnpm is not on PATH)
    $node = "C:\Users\zyf\.workbuddy\binaries\node\versions\22.22.2-3\node.exe"
    $pnpmCjs = "C:\Users\zyf\.workbuddy\binaries\node\workspace\node_modules\pnpm\bin\pnpm.cjs"
    if (-not (Test-Path $node) -or -not (Test-Path $pnpmCjs)) {
      Write-Error "pnpm not found: install pnpm or edit the node/pnpm paths in this script"; exit 1
    }
    $null = Start-Process -FilePath $node -ArgumentList "`"$pnpmCjs`" dev" -WorkingDirectory $ProjectDir `
      -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  }
  $up = $false
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Seconds 1; if (Test-Vite) { $up = $true; break } }
  if (-not $up) { Write-Error "vite failed to start, see logs: $outLog / $errLog"; exit 1 }
}
Write-Host "[start-dbx] vite ready on http://localhost:1420"

# 2) Desktop client. This machine has no MSVC/Windows SDK, so build with the
#    windows-gnu toolchain; the full env below is required or cargo rebuilds
#    everything and fails on dlltool.
$env:PATH = "C:\Users\zyf\.workbuddy\binaries\msys2-core\usr\bin;C:\Users\zyf\.workbuddy\binaries\msys2-ucrt\ucrt64\bin;C:\Users\zyf\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained;$env:PATH"
$env:LC_ALL = "C"
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
$env:AWS_LC_SYS_PREBUILT_NASM = "1"
$env:OPENSSL_NO_VENDOR = "1"
$env:OPENSSL_DIR = "C:/Users/zyf/.workbuddy/binaries/msys2-ucrt/ucrt64"
$env:RUSTFLAGS = "-Cdlltool=C:/Users/zyf/.rustup/toolchains/stable-x86_64-pc-windows-gnu/lib/rustlib/x86_64-pc-windows-gnu/bin/self-contained/dlltool.exe"

# Incremental build in the foreground (fast no-op when unchanged), then launch
# the exe DETACHED so closing this PowerShell window does not kill dbx.
Write-Host "[start-dbx] building desktop client (cargo build -p dbx, incremental) ..."
cargo build -p dbx
if ($LASTEXITCODE -ne 0) { Write-Error "cargo build failed (exit $LASTEXITCODE)"; exit $LASTEXITCODE }

$exe = Join-Path $ProjectDir "target\debug\dbx.exe"
Write-Host "[start-dbx] launching $exe (detached, no console) ..."
# Debug builds are console-subsystem (windows_subsystem only applies to release).
# Windows auto-allocates a NEW console for a console-subsystem exe whenever the
# parent has none — so both Start-Process and WMI Win32_Process leave dbx with a
# visible terminal that kills the app when closed. The only reliable fix is the
# CREATE_NO_WINDOW process flag: no console window is created at all, and unlike
# STARTF_USESHOWWINDOW/SW_HIDE it does NOT hide the Tauri GUI window.
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $exe
$psi.WorkingDirectory = $ProjectDir
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true   # maps to the CREATE_NO_WINDOW creation flag
$null = [System.Diagnostics.Process]::Start($psi)
Write-Host "[start-dbx] done. dbx is now independent of this window; you can close it."

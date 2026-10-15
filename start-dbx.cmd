@echo off
rem dbx desktop dev launcher (windows-gnu toolchain).
rem Double-click or run in PowerShell/cmd: .\start-dbx.cmd
rem Requires the vite dev server on http://localhost:1420
rem (start it separately with TAURI_ENV_ARCH=x86_64 + pnpm dev if not running).

setlocal
set "PATH=C:\Users\zyf\.workbuddy\binaries\msys2-core\usr\bin;C:\Users\zyf\.workbuddy\binaries\msys2-ucrt\ucrt64\bin;C:\Users\zyf\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained;%PATH%"
set "LC_ALL=C"
set "RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu"
set "AWS_LC_SYS_PREBUILT_NASM=1"
set "OPENSSL_NO_VENDOR=1"
set "OPENSSL_DIR=C:/Users/zyf/.workbuddy/binaries/msys2-ucrt/ucrt64"
set "RUSTFLAGS=-Cdlltool=C:/Users/zyf/.rustup/toolchains/stable-x86_64-pc-windows-gnu/lib/rustlib/x86_64-pc-windows-gnu/bin/self-contained/dlltool.exe"

cd /d D:\leon\openSource\dbx
cargo run -p dbx

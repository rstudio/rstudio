@echo off
setlocal EnableDelayedExpansion

REM check-boost.cmd <x64|arm64>: links a small program against every object in the installed
REM Boost libraries. A Boost built with a newer compiler than the one installed fails here.

set "BOOST_ARCH_DIR=boost64"
set "VCVARS=amd64"
if /I "%~1" == "arm64" (
  set "BOOST_ARCH_DIR=boostarm64"
  REM the native compiler on an ARM64 machine, else the x64-hosted cross compiler (as install-openssl.R)
  set "VCVARS=x64_arm64"
  if not "%RSTUDIO_ARM64_CROSS%" == "1" (
    if /I "%PROCESSOR_ARCHITECTURE%" == "ARM64" set "VCVARS=arm64"
    if /I "%PROCESSOR_ARCHITEW6432%" == "ARM64" set "VCVARS=arm64"
  )
)

call vcvarsall.bat %VCVARS% >nul 2>&1
where /q cl.exe
if errorlevel 1 (
  echo ^^!^^! ERROR: Could not set up the compiler [vcvarsall.bat %VCVARS%].
  exit /b 1
)

set "WORK_DIR=%TEMP%\rstudio-check-boost-%RANDOM%"
mkdir "%WORK_DIR%" || exit /b 1
pushd "%WORK_DIR%"

set FAILED=0
for %%V in (debug release) do (
  set "LIB_DIR=%WINDOWS_INSTALL_DIR%\boost-%BOOST_VERSION%-win-msvc%MSVC_TOOLSET_VERSION%-%%V-static\%BOOST_ARCH_DIR%\lib"
  set "RUNTIME=/MD"
  if "%%V" == "debug" set "RUNTIME=/MDd"
  set "LIBS="
  for %%L in ("!LIB_DIR!\libboost_*.lib") do set "LIBS=!LIBS! /WHOLEARCHIVE:%%~nxL"
  if not defined LIBS (
    echo ^^!^^! ERROR: No Boost libraries in !LIB_DIR!.
    set FAILED=1
  ) else (
    cl /nologo !RUNTIME! /c "%~dp0check-boost.cpp" /Fo%%V.obj >%%V.log 2>&1 && link /nologo /OUT:%%V.exe %%V.obj "/LIBPATH:!LIB_DIR!" !LIBS! >>%%V.log 2>&1
    if errorlevel 1 (
      type %%V.log
      echo ^^!^^! ERROR: The %%V Boost in !LIB_DIR! does not link with this compiler.
      set FAILED=1
    )
  )
)

popd
rmdir /s /q "%WORK_DIR%"
if "%FAILED%" == "1" exit /b 1
echo -- Boost [%BOOST_ARCH_DIR%] links with this compiler.
exit /b 0

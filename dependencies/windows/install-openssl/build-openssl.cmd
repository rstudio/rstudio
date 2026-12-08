@echo off
setlocal

rem Configure, build, test and stage one OpenSSL configuration:
rem
rem    build-openssl.cmd <vcvarsall arch> <test|notest> <Configure target> [Configure flag]
rem
rem Run it from that configuration's own copy of the source tree, with
rem vcvarsall.bat and perl on the PATH. install-openssl.R starts one of these
rem per configuration, side by side, and waits for each to write its exit code
rem to build-status.txt.

rem OpenSSL compiles its install paths into libcrypto, and at runtime reads
rem openssl.cnf and loads engines and modules from them. Keep its admin-protected
rem Program Files defaults (no --prefix/--openssldir) and stage the install
rem under the build tree with DESTDIR instead. RStudio ships no openssl.cnf,
rem so no-autoload-config also stops OpenSSL from loading one implicitly; only
rem an explicit config-load call in code would still read one.
set OPTS=no-asm no-shared no-autoload-config -DUNICODE -D_UNICODE

set TEST=nmake test
if /i "%2" == "notest" set TEST=echo Skipping the tests

call vcvarsall.bat %1 ^
   && perl Configure %3 %4 %OPTS% ^
   && nmake ^
   && %TEST% ^
   && nmake install_sw DESTDIR=%CD%\build

set STATUS=%ERRORLEVEL%
> build-status.txt echo %STATUS%
exit /b %STATUS%

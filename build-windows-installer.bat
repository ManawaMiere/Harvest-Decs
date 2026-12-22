@echo off
REM Builds the Manawa Honey Harvest Decs Windows installer (Setup .exe) and
REM portable .exe, using the build config already in package.json.
REM Just double-click this file (or run it from a terminal in this folder).
REM
REM Needs Node.js installed (you already have this, since you've built the
REM app before -- if "node" isn't recognized, install Node.js from
REM https://nodejs.org first, then run this again).
REM
REM Since 2026-12-20 each build also:
REM   1. asks "small fix or big change" and bumps the version in
REM      package.json + package-lock.json (+0.1, or up to the next whole
REM      number) -- build-assets\bump-version.js. A failed build puts both
REM      files back, so it doesn't use up a version number.
REM   2. puts the version and today's date in both exe names, e.g.
REM      "Manawa Honey Harvest Decs Portable_v1.1_2026-12-20.exe", matching
REM      the owner's Name_vX.Y_YYYY-MM-DD rule. Only this .bat does that:
REM      package.json's own artifactName (used by the GitHub build) is
REM      unchanged.
REM   3. moves older exes in the app folder into its _old\ subfolder, then
REM      copies the new Portable exe in. Nothing is ever deleted.

cd /d "%~dp0"
setlocal EnableExtensions

REM The app must be closed: an open exe can't be moved, and a running app
REM could save to its database mid-build. Checked by process name (the
REM portable launcher and the app itself both start with the product name).
REM CSV format so tasklist doesn't cut the long name short.
tasklist /fo csv /nh | find /i "Manawa Honey Harvest Decs" >nul
if not errorlevel 1 (
  echo.
  echo Harvest Decs is still open. Close it first, then run this again.
  echo Nothing was changed.
  pause
  exit /b 1
)

REM Today's date in a fixed YYYY-MM-DD form, whatever the PC's date
REM settings are (%DATE% changes format with the region setting).
set "BUILD_DATE="
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"`) do set "BUILD_DATE=%%D"
if not defined BUILD_DATE (
  echo.
  echo Couldn't read today's date from Windows. Nothing was changed.
  pause
  exit /b 1
)

echo.
echo What kind of update is this build?
echo   S = small fix   (version goes up by 0.1, e.g. 1.1 to 1.2)
echo   B = big change  (version goes up to the next whole number, e.g. 1.4 to 2.0)
choice /c SB /t 10 /d S /n /m "Press S or B [S is picked after 10 seconds]: "
if errorlevel 2 (set "BUMP=major") else (set "BUMP=minor")

REM Keep copies so a failed build can put the version back.
copy /Y "package.json" "package.json.prebump" >nul
copy /Y "package-lock.json" "package-lock.json.prebump" >nul

set "SHORTVER="
for /f "usebackq delims=" %%V in (`node "build-assets\bump-version.js" %BUMP%`) do set "SHORTVER=%%V"
if not defined SHORTVER (
  echo.
  echo Couldn't update the version number -- see the error above.
  goto restore_and_fail
)
echo.
echo Building version %SHORTVER%, dated %BUILD_DATE%.

echo.
echo Installing dependencies (only needed the first time, or after an update)...
call npm install
if errorlevel 1 (
  echo.
  echo npm install failed -- see the error above.
  goto restore_and_fail
)

echo.
echo Building the Windows installer and portable exe...
REM Calling node on electron-builder's own cli.js with a RELATIVE path (not
REM an absolute one, and not through the node_modules\.bin\electron-builder.cmd
REM shim or npx). Both of those go wrong here because this folder's name
REM contains an "&" (in "Na & Jim") -- "&" is a special character to the
REM Windows command line that normally means "run another command next".
REM A shim or npx has to rebuild the full folder path internally to find
REM electron-builder, and if that rebuilt path isn't quoted just right, the
REM "&" splits it into two broken commands instead of one real path -- which
REM is exactly what caused the "Cannot find module 'D:\electron-builder\cli.js'"
REM error. A relative path never contains the folder name at all, so the "&"
REM problem can't happen.
if not exist "node_modules\electron-builder\out\cli\cli.js" (
  echo.
  echo Can't find node_modules\electron-builder\out\cli\cli.js in this folder.
  echo npm install above may not have finished correctly -- scroll up and check for errors.
  goto restore_and_fail
)
REM The -c. options override the exe names for this build only.
call node "node_modules\electron-builder\out\cli\cli.js" --win nsis portable "-c.nsis.artifactName=${productName} Setup_v%SHORTVER%_%BUILD_DATE%.${ext}" "-c.portable.artifactName=${productName} Portable_v%SHORTVER%_%BUILD_DATE%.${ext}"
if errorlevel 1 (
  echo.
  echo Build failed -- see the error above.
  goto restore_and_fail
)
del "package.json.prebump" "package-lock.json.prebump" >nul 2>&1

REM Copy the new Portable exe into the folder Jim actually runs the app
REM from (20 Dec 2026), so he never opens an old copy by mistake. Only
REM the exe is copied: the portable app keeps its database in a
REM ManawaHoneyData folder beside the exe (main/data-dir.js), and that
REM folder is never touched here. Relative path for the same "&" reason
REM as the electron-builder call above. dist\ still gets every file.
set "APP_DIR=..\Harvest Decs App"
set "PORTABLE_EXE=Manawa Honey Harvest Decs Portable_v%SHORTVER%_%BUILD_DATE%.exe"
if not exist "%APP_DIR%\" (
  echo.
  echo Build worked, but the app folder wasn't found:
  echo   %APP_DIR%
  echo The new Portable exe is still in the "dist" folder. Copy it across by hand.
  pause
  exit /b 1
)
if not exist "dist\%PORTABLE_EXE%" (
  echo.
  echo Build worked, but "%PORTABLE_EXE%" wasn't found in the "dist" folder to copy.
  pause
  exit /b 1
)

REM Older exes in the app folder go into _old\ (created if needed), so
REM only the newest one is left to open. Moved, never deleted. One with
REM the same name already in _old\ is left where it is rather than
REM overwritten.
if not exist "%APP_DIR%\_old\" mkdir "%APP_DIR%\_old"
for %%F in ("%APP_DIR%\Manawa Honey Harvest Decs*.exe") do (
  if /i not "%%~nxF"=="%PORTABLE_EXE%" if not exist "%APP_DIR%\_old\%%~nxF" move "%%~fF" "%APP_DIR%\_old\" >nul
)

copy /Y "dist\%PORTABLE_EXE%" "%APP_DIR%\" >nul
if errorlevel 1 (
  echo.
  echo Build worked, but copying the Portable exe to the app folder failed.
  echo Copy it by hand from the "dist" folder:
  echo   dist\%PORTABLE_EXE%
  pause
  exit /b 1
)
echo.
echo Copied "%PORTABLE_EXE%" to the app folder:
echo   %APP_DIR%
echo Older copies are in its _old folder. Your data (ManawaHoneyData) was not touched.

echo.
echo Done! Version %SHORTVER%. Look in the "dist" folder for:
echo   Manawa Honey Harvest Decs Setup_v%SHORTVER%_%BUILD_DATE%.exe   (installer)
echo   Manawa Honey Harvest Decs Portable_v%SHORTVER%_%BUILD_DATE%.exe (portable)
echo Remember to commit package.json and package-lock.json (new version number).
pause
exit /b 0

:restore_and_fail
REM Put the version back as it was before this run.
if exist "package.json.prebump" move /Y "package.json.prebump" "package.json" >nul
if exist "package-lock.json.prebump" move /Y "package-lock.json.prebump" "package-lock.json" >nul
echo The version number was put back as it was. Nothing was copied to the app folder.
pause
exit /b 1

@echo off
title Build WLauncher Android APK
cd /d "%~dp0"
echo ====================================================================
echo   [1/2] Building Web UI & Syncing Capacitor Android Project...
echo ====================================================================
call npm.cmd run sync:mobile
if %ERRORLEVEL% NEQ 0 (
  echo Failed to build web bundle or sync Capacitor!
  pause
  exit /b 1
)

echo.
echo ====================================================================
echo   [2/2] Compiling Android APK via Gradle...
echo ====================================================================
cd apps\mobile\android
call gradlew.bat assembleDebug
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Gradle build needs Android Studio / JDK installed.
  echo Run setup-phase4-android.bat or open apps\mobile\android in Android Studio!
  pause
  exit /b 1
)

echo.
echo ====================================================================
echo   SUCCESS! Your Android APK is ready at:
echo     apps\mobile\android\app\build\outputs\apk\debug\app-debug.apk
echo ====================================================================
pause

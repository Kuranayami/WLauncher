@echo off
title WLauncher Phase 4 - Install Android Studio (for APK Builds)
echo ====================================================================
echo   Installing Android Studio (includes Android SDK + Java/JDK)
echo ====================================================================
echo.
winget install --id Google.AndroidStudio --exact --accept-source-agreements --accept-package-agreements
echo.
echo ====================================================================
echo   Done! Open Android Studio once to complete SDK setup, then run:
echo     build-android-apk.bat
echo   (Or open apps\mobile\android directly in Android Studio and click
echo    Build ^> Build Bundle(s) / APK(s) ^> Build APK(s)!)
echo ====================================================================
pause

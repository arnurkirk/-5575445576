@echo off
chcp 65001 >nul
title Portfolio server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode
goto checkver

:nonode
echo Node.js не найден. Пробую установить автоматически...
where winget >nul 2>nul
if errorlevel 1 goto manual
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
echo.
echo Установка завершена. ЗАКРОЙ это окно и запусти START_SITE.bat ещё раз.
pause
exit /b 0

:manual
echo Автоматическая установка недоступна. Открываю страницу загрузки Node.js.
echo Скачай версию LTS, установи, затем запусти START_SITE.bat ещё раз.
start "" https://nodejs.org/en/download
pause
exit /b 1

:checkver
node -e "const v=process.versions.node.split('.').map(Number); process.exit((v[0]>22||(v[0]===22&&v[1]>=5))?0:1)"
if errorlevel 1 (
  echo Версия Node.js слишком старая. Нужна 22.5 или новее.
  echo Установи новую версию LTS с https://nodejs.org и запусти файл ещё раз.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)

echo Запускаю сайт... Не закрывай это окно, пока пользуешься сайтом.
start "" cmd /c "timeout /t 2 >nul & start "" http://127.0.0.1:3000"
node server.js
echo.
echo Сервер остановлен.
pause

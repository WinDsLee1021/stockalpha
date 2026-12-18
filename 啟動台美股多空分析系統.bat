@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   StockAlpha 台美股大盤多空分析與波段策略智囊 啟動中...
echo ============================================================
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:8765"
python server.py
pause

@echo off
setlocal
set "W=44McFUJocjreg3AzbgX6eM7Nxo6qFXQfSU3m8Wjn73SSZX6qwFELwPARNcEAKiBZ8SbytbR8PLtJFSY3ruSXPRKnQWpRk9p"

echo Opening pool dashboards for your wallet...
start "" "https://web.xmrpool.eu/#/dashboard?address=%W%"
start "" "https://www.supportxmr.com/"
start "" "https://monero.hashvault.pro/en/dashboard/%W%"
start "" "https://moneroocean.stream/"
start "" "https://xmr.2miners.com/account/%W%"

echo.
echo SupportXMR / MoneroOcean: site khulne ke baad wallet paste karo (agar auto-fill na ho).
echo Wallet:
echo %W%
echo.
pause

# Irrigation Legacy (Windows 7 / 8 / 8.1)

Separate host build for **Windows 7, 8, and 8.1** on **Electron 22.3.27**.

- **Installer releases only (no source):** [fyp6188/Irrigation](https://github.com/fyp6188/Irrigation)
- **Win10+ product (do not mix):** [fyp6188/FIR](https://github.com/fyp6188/FIR) + Firestore `config/desktopRelease`
- Legacy **source** stays in this Irrigation folder (`desktop/WindowsLegacy`) — not on the Irrigation GitHub code tab

## Behaviour (same as Windows 10+)

- Miner settings match Windows10Plus (`mining-manager` defaults ~45–55% CPU, idle resume 60s, pause on client connect)
- First launch: **Auto mode ON** → Start with Windows + auto-start host after login
- Presence for FIR Search+: `http://127.0.0.1:17991/presence` · `service: "irrigation-host"`
- Auto-update (packaged only): Firestore **`config/desktopReleaseLegacy`** → GitHub **Irrigation** feed

## Dev / test

```bash
cd desktop/WindowsLegacy
npm install
npm run smoke
npm start
```

## Build + publish

```bash
cd desktop/WindowsLegacy
npm run dist:win:installer
```

Upload to [Irrigation Releases](https://github.com/fyp6188/Irrigation/releases) tag `vX.Y.Z`:

- `Irrigation-Legacy-Setup-X.Y.Z-x64.exe` (+ blockmap)
- `Irrigation-Legacy-Setup-X.Y.Z-ia32.exe` (+ blockmap) when built
- `latest.yml`

Then Chrome extension → **Desktop release** → **Windows Legacy** tab → Save (`desktopReleaseLegacy`).

## Firestore

See repo root [`firestore.rules`](../../firestore.rules) — `match /config/{docId}` already allows both `desktopRelease` and `desktopReleaseLegacy`.

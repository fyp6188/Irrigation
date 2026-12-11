# Irrigation — Windows 10 / 11

Primary desktop host (Electron 44+).

```bash
cd desktop/Windows10Plus
npm install
npm start
```

Installer:

```bash
npm run dist:win:installer
```

Output: `dist/Irrigation-Setup-*.exe` + `latest.yml` → publish to [fyp6188/FIR Releases](https://github.com/fyp6188/FIR/releases), then Save Firestore `config/desktopRelease` from the Chrome extension.

For Windows 7 / 8 / 8.1 see [`../WindowsLegacy`](../WindowsLegacy).
Parent overview: [`../README.md`](../README.md).

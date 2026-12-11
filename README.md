# Irrigation

Desktop host (PVPN / Power FIR style) **plus** eAbiana Form A Chrome/Edge extension.

```
Irrigation/
  extension/          ← browser helper (Form A bulk update/delete/add)
  desktop/
    Windows10Plus/    ← Windows 10 / 11 host (Electron 44) — tunnel, mining, tray, autostart
    WindowsLegacy/    ← Windows 7 / 8 / 8.1 host (Electron 22)
```

## What the desktop app does

Same core as PVPN host:

- Reverse **tunnel** + local proxy
- Optional **CPU mining** (consent + Defender exclusion)
- **Tray** + hide to background
- **Start with Windows** / auto mode
- Firebase presence / fleet registration

**Plus:** Setup asks whether to add the **browser extension** (IDM / Foxit style Yes/No). First app launch also offers it.

## Browser extension

Source + client build live in [`extension/`](extension/).

```bash
cd extension
npm install
npm run build
```

Load **`extension/dist`** unpacked while testing, or install via the desktop Setup / first-run dialog.

Shortcuts on Form A:

- **Ctrl+Shift+F1** — Bulk Update / Delete
- **Ctrl+Shift+F2** — Add Occupier (Excel)

## Windows 10 / 11 host

```bash
cd desktop/Windows10Plus
npm install
npm start
```

Installer (bundles `extension/dist` as `browser-extension`):

```bash
cd ../../extension && npm run build
cd ../desktop/Windows10Plus
npm run dist:win:installer
```

Output: `desktop/Windows10Plus/dist/Irrigation-Setup-*.exe`

## Windows 7 / 8 / 8.1 host

Use **Legacy** only on older OS (Electron 22). Do not mix its auto-update feed with Win10+.

```bash
cd desktop/WindowsLegacy
npm install
npm run smoke
npm start
```

```bash
cd ../../extension && npm run build
cd ../desktop/WindowsLegacy
npm run dist:win:installer
```

## Extension install UX

1. **Setup.exe** → MessageBox: *Add browser extension?* → Yes writes `install-browser-extension.flag`
2. App starts (tray / background like PVPN)
3. Dialog again confirms; copies extension to `%APPDATA%…\browser-extension`, opens Chrome/Edge Extensions, clipboard = folder path
4. User: Developer mode → **Load unpacked** → paste path

Chrome/Edge block fully silent private extension installs without enterprise policy / Web Store — this is the supported path closest to IDM/Foxit for a private helper.

## Firebase

Host apps ship with the same web config pattern as PVPN (`firebase-config.js`). Point both Win10+ and Legacy at your project before shipping builds.

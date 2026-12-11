# Irrigation desktop hosts

| Folder | OS | Electron | Notes |
|--------|----|----------|--------|
| [`Windows10Plus/`](Windows10Plus/) | Windows 10 / 11 | 44.x | Primary — tunnel, mining, tray, autostart, extension offer |
| [`WindowsLegacy/`](WindowsLegacy/) | Windows 7 / 8 / 8.1 | 22.3.27 | Separate `appId` + installer; do not share Win10+ update feed |

Build extension first (`../extension` → `npm run build`) so installers embed `browser-extension`.

See [../README.md](../README.md) for product overview.

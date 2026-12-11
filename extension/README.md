# Irrigation — Browser extension

Chrome/Edge MV3 helper for eAbiana Form A (bulk Update / Delete Khata + Add Occupier).

> Moved from repo-root `IrrigationExtension/` → `Irrigation/extension/`.

## Develop

Load this folder unpacked, or build client package:

```bash
cd Irrigation/extension
npm install
npm run build
```

Send / bundle only **`dist/`**. Desktop installers pull `extension/dist` into `resources/browser-extension`.

## Shortcuts

| Hotkey | Panel |
|--------|--------|
| Ctrl+Shift+F1 | Bulk Update / Delete |
| Ctrl+Shift+F2 | Add Occupier (Excel paste) |

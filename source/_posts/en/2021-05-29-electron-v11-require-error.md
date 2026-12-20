---
title: 'Electron v11+: "require is not defined" Error Even with nodeIntegration Enabled'
tags: [JavaScript]
date: 2021-05-29 00:00:00
---

Since `electron` v11, `contextIsolation` is set to `true` by default, so it must be configured accordingly:

```javascript
function createWindow() {
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  win.loadFile('index.html');
}
```

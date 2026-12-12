const { contextBridge, ipcRenderer, webUtils } = require("electron");

const macPermBridge = {
  getMacPermissions: () => ipcRenderer.invoke("threePace:getMacPermissions"),
  promptMacPermission: (permissionId) => ipcRenderer.invoke("threePace:promptMacPermission", permissionId),
};

const pdfBridge = {
  printToPdf: (payload) => ipcRenderer.invoke("threePace:printToPdf", payload),
};

const clipboardBridge = {
  copyFilesToClipboard: (filePaths) => ipcRenderer.invoke("desktop:copy-files-to-clipboard", filePaths),
  sendTrustedWebContentsClick: (webContentsId, x, y) =>
    ipcRenderer.invoke("desktop:webcontents-trusted-click", { webContentsId, x, y }),
};

const browserBridge = {
  browserDetach: (roomId) => ipcRenderer.invoke("threePace:browserDetach", roomId),
  browserDock: (roomId) => ipcRenderer.invoke("threePace:browserDock", roomId),
  browserAttachSplit: (payload) => ipcRenderer.invoke("threePace:browserAttachSplit", payload),
  browserUpdateSplitBounds: (payload) => ipcRenderer.invoke("threePace:browserUpdateSplitBounds", payload),
  browserDetachSplit: (payload) => ipcRenderer.invoke("threePace:browserDetachSplit", payload),
  browserPopoutWindow: (roomId) => ipcRenderer.invoke("threePace:browserPopoutWindow", roomId),
  syncBrowserCookies: (partition, cookies) =>
    ipcRenderer.invoke("threePace:syncBrowserCookies", partition, cookies),
  registerBrowserWebview: (roomId, webContentsId) =>
    ipcRenderer.invoke("threePace:registerBrowserWebview", { roomId, webContentsId }),
  unregisterBrowserWebview: (roomId, webContentsId) =>
    ipcRenderer.invoke("threePace:unregisterBrowserWebview", { roomId, webContentsId }),
  onBrowserAiNavigate: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_e, payload) => {
      if (!payload || (payload.reveal !== true && payload.revealScreen !== true)) return;
      cb({ ...payload, reveal: true });
    };
    ipcRenderer.on("browser:ai-navigate", handler);
    return () => ipcRenderer.removeListener("browser:ai-navigate", handler);
  },
};

const incomingShareBridge = {
  onIncomingShare: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("threePace:incomingShare", handler);
    return () => ipcRenderer.removeListener("threePace:incomingShare", handler);
  },
  consumePendingShares: () => ipcRenderer.invoke("threePace:consumePendingShares"),
};

const menuBarBridge = {
  startFileDrag: (filePath) => ipcRenderer.send("files:startDrag", { filePath }),
  openMainWindow: () => ipcRenderer.invoke("menubar:openMainWindow"),
  hideMenuBarPopover: () => ipcRenderer.invoke("menubar:hide"),
  pinToFinderSidebar: (dirPath) => ipcRenderer.invoke("files:pinToFinderSidebar", dirPath),
  onMenuBarDroppedFiles: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_e, files) => cb(files);
    ipcRenderer.on("menubar:dropped-files", handler);
    return () => ipcRenderer.removeListener("menubar:dropped-files", handler);
  },
};

const remoteScreenBridge = {
  getRemoteScreenSource: (displayIndex) => ipcRenderer.invoke("threePace:getRemoteScreenSource", displayIndex),
};

contextBridge.exposeInMainWorld("threePace", {
  isElectron: true,
  pickFolder: () => ipcRenderer.invoke("threePace:pickFolder"),
  openExternal: (url) => ipcRenderer.invoke("3pace:open-external", url),
  setLoginItem: (enabled) => ipcRenderer.invoke("3pace:set-login-item", Boolean(enabled)),
  revealInFinder: (absPath) => ipcRenderer.invoke("threePace:revealInFinder", absPath),
  copyFileToClipboard: (absPath) => ipcRenderer.invoke("threePace:copyFileToClipboard", absPath),
  copyAttachmentToClipboard: (payload) => ipcRenderer.invoke("threePace:copyAttachmentToClipboard", payload),
  openExternalPath: (absPath) => ipcRenderer.invoke("threePace:openExternalPath", absPath),
  openWithApp: (absPath, appName) => ipcRenderer.invoke("threePace:openWithApp", absPath, appName),
  showNativeShareMenu: (payload) => ipcRenderer.invoke("threePace:showNativeShareMenu", payload),
  showNotification: (payload) => ipcRenderer.invoke("threePace:showNotification", payload),
  setDockBadge: (count) => ipcRenderer.invoke("threePace:setDockBadge", Number(count) || 0),
  ...macPermBridge,
  ...pdfBridge,
  ...clipboardBridge,
  ...browserBridge,
  ...incomingShareBridge,
  ...menuBarBridge,
  ...remoteScreenBridge,
  getPathForFile: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === "function" ? webUtils.getPathForFile(file) : "";
    } catch {
      return "";
    }
  },
});

contextBridge.exposeInMainWorld("threePaceDesktop", {
  isElectron: true,
  ...macPermBridge,
  ...pdfBridge,
  ...clipboardBridge,
  ...browserBridge,
  ...incomingShareBridge,
  ...menuBarBridge,
  ...remoteScreenBridge,
});

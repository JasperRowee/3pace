/// <reference types="vite/client" />
declare module "*.css";

export interface PrintToPdfPayload {
  html: string;
  landscape?: boolean;
  filename?: string;
  /** template HTML: print window runs with JavaScript off and a network fence */
  isolated?: boolean;
}

export interface PrintToPdfResult {
  ok: boolean;
  savedPath?: string;
  canceled?: boolean;
  error?: string;
}

export interface BrowserSyncCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
  expirationDate?: number;
  url?: string;
}

export interface SyncBrowserCookiesResult {
  ok: boolean;
  imported: number;
  failed: number;
  total?: number;
  error?: string;
}

export interface BrowserSplitBoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserSplitBoundsPayload {
  roomId?: string;
  bounds: BrowserSplitBoundsRect;
  url?: string;
  profileId?: string;
}

export interface IncomingSharePayload {
  id?: string;
  filePaths?: string[];
  files?: string[];
  url?: string;
  text?: string;
  source?: string;
  receivedAt?: number;
  /** File-center capsules (in-app share only); structured references, never pasted into `text`. */
  contextCapsules?: import("@3pace/shared").EditorSelectionCapsule[];
}

export interface CopyFilesToClipboardResult {
  ok: boolean;
  count?: number;
  error?: string;
}

export interface ThreePaceElectronBridge {
  isElectron: true;
  pickFolder: () => Promise<string | null>;
  openExternal: (url: string) => Promise<boolean>;
  setLoginItem: (enabled: boolean) => Promise<boolean>;
  revealInFinder: (absPath: string) => Promise<boolean>;
  copyFileToClipboard?: (absPath: string) => Promise<boolean>;
  copyFilesToClipboard?: (filePaths: string[]) => Promise<CopyFilesToClipboardResult>;
  sendTrustedWebContentsClick?: (
    webContentsId: number,
    x: number,
    y: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  copyAttachmentToClipboard?: (payload: { localPath?: string; url?: string; name?: string }) => Promise<boolean>;
  openExternalPath?: (absPath: string) => Promise<boolean>;
  openWithApp?: (absPath: string, appName: string) => Promise<boolean>;
  showNativeShareMenu?: (
    payload: Record<string, unknown>,
  ) => Promise<{ ok?: boolean; error?: string }>;
  showNotification?: (payload: {
    title: string;
    body: string;
    threadId?: string;
    tag?: string;
    dedupeKey?: string;
    silent?: boolean;
  }) => Promise<{ ok: boolean; deduplicated?: boolean; error?: string }>;
  setDockBadge?: (count: number) => Promise<boolean>;
  getPathForFile?: (file: File) => string;
  printToPdf?: (payload: PrintToPdfPayload) => Promise<PrintToPdfResult>;
  browserDetach?: (roomId?: string) => Promise<{ ok?: boolean; error?: string }>;
  browserDock?: (roomId?: string) => Promise<{ ok?: boolean; error?: string }>;
  browserAttachSplit?: (
    payload: BrowserSplitBoundsPayload,
  ) => Promise<{ ok?: boolean; error?: string; url?: string; title?: string }>;
  browserUpdateSplitBounds?: (
    payload: BrowserSplitBoundsPayload,
  ) => Promise<{ ok?: boolean; error?: string }>;
  browserDetachSplit?: (payload: { roomId?: string }) => Promise<{ ok?: boolean; error?: string }>;
  browserPopoutWindow?: (payload: { roomId?: string }) => Promise<{ ok?: boolean; error?: string }>;
  syncBrowserCookies?: (
    partition: string,
    cookies: BrowserSyncCookie[],
  ) => Promise<SyncBrowserCookiesResult>;
  registerBrowserWebview?: (
    roomId: string | undefined,
    webContentsId: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  unregisterBrowserWebview?: (
    roomId: string | undefined,
    webContentsId?: number,
  ) => Promise<{ ok: boolean }>;
  onBrowserAiNavigate?: (
    listener: (payload: { roomId?: string; url: string; botName?: string }) => void,
  ) => () => void;
  onIncomingShare?: (listener: (payload: IncomingSharePayload) => void) => () => void;
  consumePendingShares?: () => Promise<IncomingSharePayload[]>;
}

export interface ThreePaceDesktopBridge {
  isElectron: true;
  printToPdf?: (payload: PrintToPdfPayload) => Promise<PrintToPdfResult>;
  copyFilesToClipboard?: (filePaths: string[]) => Promise<CopyFilesToClipboardResult>;
  sendTrustedWebContentsClick?: (
    webContentsId: number,
    x: number,
    y: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  getMacPermissions?: () => Promise<Record<string, unknown>>;
  promptMacPermission?: (permissionId: string) => Promise<Record<string, unknown>>;
  syncBrowserCookies?: (
    partition: string,
    cookies: BrowserSyncCookie[],
  ) => Promise<SyncBrowserCookiesResult>;
  registerBrowserWebview?: (
    roomId: string | undefined,
    webContentsId: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  unregisterBrowserWebview?: (
    roomId: string | undefined,
    webContentsId?: number,
  ) => Promise<{ ok: boolean }>;
  onBrowserAiNavigate?: (
    listener: (payload: { roomId?: string; url: string; botName?: string }) => void,
  ) => () => void;
}

export interface ElectronWebviewElement extends HTMLElement {
  src: string;
  partition: string;
  allowpopups: boolean;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
  getURL: () => string;
  getWebContentsId?: () => number;
  loadURL: (url: string) => Promise<void> | void;
  setZoomFactor?: (factor: number) => void;
  executeJavaScript: <T = unknown>(code: string, userGesture?: boolean) => Promise<T>;
}

declare global {
  interface Window {
    threePace?: ThreePaceElectronBridge;
    threePaceDesktop?: ThreePaceDesktopBridge;
  }
}

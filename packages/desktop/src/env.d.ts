/// <reference types="vite/client" />
declare module "*.css";

export interface ThreePaceElectronBridge {
  isElectron: true;
  pickFolder: () => Promise<string | null>;
  openExternal: (url: string) => Promise<boolean>;
  setLoginItem: (enabled: boolean) => Promise<boolean>;
  revealInFinder: (absPath: string) => Promise<boolean>;
  copyFileToClipboard?: (absPath: string) => Promise<boolean>;
  getPathForFile?: (file: File) => string;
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
  loadURL: (url: string) => Promise<void> | void;
  executeJavaScript: <T = unknown>(code: string, userGesture?: boolean) => Promise<T>;
}

declare global {
  interface Window {
    threePace?: ThreePaceElectronBridge;
  }
}

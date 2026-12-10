/**
 * Swiss monochrome skin for the Excalidraw kernel: every primary / selection / surface colour points at the app
 * design tokens (light and dark follow automatically), and Excalidraw's own chrome that would duplicate the shell
 * (undo / redo, main menu, library, help, its shape toolbar, welcome screen) is hidden — the 44px EditorShell bar is
 * the only toolbar.
 */
export const BOARD_THEME_STYLE_ID = "tp-board-excalidraw-style";

const COLOR_VARS = `
  --color-primary: var(--accent);
  --color-primary-darker: var(--ink-secondary);
  --color-primary-darkest: var(--ink-primary);
  --color-primary-hover: var(--ink-secondary);
  --color-primary-light: var(--bg-raised);
  --color-primary-light-darker: var(--bg-active);
  --color-brand-hover: var(--ink-secondary);
  --color-brand-active: var(--ink-primary);
  --color-selection: var(--ink-primary);
  --color-surface-primary-container: var(--bg-raised);
  --color-on-primary-container: var(--ink-primary);
  --color-surface-high: var(--bg-raised);
  --color-surface-mid: var(--bg-subtle);
  --color-surface-low: var(--bg-panel);
  --color-surface-lowest: var(--bg-elevated);
  --color-on-surface: var(--ink-primary);
  --color-logo-icon: var(--ink-primary);
  --color-promo: var(--ink-primary);
  --color-slider-track: var(--bg-raised);
  --color-border-outline: var(--edge-strong);
  --color-border-outline-variant: var(--edge-hairline);
  --island-bg-color: var(--bg-elevated);
  --popup-bg-color: var(--bg-elevated);
  --default-bg-color: var(--bg-canvas);
  --input-bg-color: var(--bg-subtle);
  --input-border-color: var(--edge-hairline);
  --button-hover-bg: var(--bg-hover);
  --button-active-bg: var(--bg-active);
  --button-active-border: var(--edge-strong);
  --select-highlight-color: var(--ink-primary);
  --link-color: var(--ink-primary);
  --focus-highlight-color: var(--focus-ring);
  --shadow-island: var(--shadow-popover);
  --ui-font: var(--font-sans);
`;

export const BOARD_EXCALIDRAW_CSS = `
.tp-board .excalidraw, .tp-board .excalidraw.theme--dark {${COLOR_VARS}}
.tp-board .excalidraw .App-toolbar,
.tp-board .excalidraw .App-toolbar-container,
.tp-board .excalidraw .undo-redo-buttons,
.tp-board .excalidraw .main-menu-trigger,
.tp-board .excalidraw .sidebar-trigger,
.tp-board .excalidraw .default-sidebar-trigger,
.tp-board .excalidraw .help-icon,
.tp-board .excalidraw .welcome-screen-center,
.tp-board .excalidraw .welcome-screen-decor,
.tp-board .excalidraw .layer-ui__wrapper__top-right,
.tp-board .excalidraw .HintViewer { display: none !important; }
.tp-board .excalidraw .Island { border-radius: 12px; box-shadow: var(--shadow-popover); }
.tp-board .excalidraw .ToolIcon__icon { border-radius: 8px; }
`;

/**
 * The kernel stylesheet without its `@font-face` rules: the board uses the system font, so the third-party font
 * files those rules reference are never bundled or fetched.
 */
export function stripFontFaces(css: string): string {
  return css.replace(/@font-face\s*\{[^}]*\}/g, "");
}

/** Inject the kernel stylesheet (fonts stripped) followed by the monochrome skin, once per document. */
export function ensureBoardTheme(kernelCss: string, doc: Document | undefined = typeof document === "undefined" ? undefined : document): void {
  if (!doc || doc.getElementById(BOARD_THEME_STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = BOARD_THEME_STYLE_ID;
  style.textContent = `${stripFontFaces(kernelCss)}\n${BOARD_EXCALIDRAW_CSS}`;
  doc.head.appendChild(style);
}

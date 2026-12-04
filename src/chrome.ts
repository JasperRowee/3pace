/** The header and footer every page shares, rendered into #site-header / #site-footer before anything else runs. */

const GITHUB_ICON = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;
export const STAR_ICON = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25z"/></svg>`;
export const APPLE_ICON = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.18 8.5c-.02-1.66 1.36-2.46 1.42-2.5-.78-1.13-1.98-1.29-2.41-1.3-1.02-.1-2 .6-2.52.6-.52 0-1.32-.59-2.17-.57-1.11.02-2.14.65-2.72 1.65-1.17 2.02-.3 5 .83 6.64.56.8 1.21 1.7 2.07 1.67.84-.03 1.15-.54 2.16-.54 1 0 1.29.54 2.17.52.9-.01 1.46-.81 2-1.62.64-.93.9-1.84.91-1.88-.02-.01-1.74-.67-1.76-2.67zM9.55 3.6c.45-.55.76-1.3.67-2.06-.65.03-1.46.44-1.93.98-.42.48-.79 1.26-.69 2 .73.06 1.48-.37 1.95-.92z"/></svg>`;

function base(): string {
  return import.meta.env.BASE_URL;
}

export function renderChrome(): void {
  const b = base();
  const header = document.getElementById("site-header");
  if (header) {
    header.outerHTML = `
<header class="header" role="banner">
  <a class="skip" href="#main" data-i18n="a11y.skip">跳到正文</a>
  <div class="wrap">
    <a class="brand" href="${b}" aria-label="3pace"><span class="brand-mark">3</span>3pace</a>
    <nav class="nav" aria-label="Primary">
      <a href="${b}#features" data-i18n="nav.features">功能</a>
      <a href="${b}#open-source" data-i18n="nav.oss">开源</a>
      <a href="${b}privacy.html" data-i18n="nav.privacy">隐私</a>
      <a href="${b}support.html" data-i18n="nav.support">支持</a>
    </nav>
    <div class="header-right">
      <button class="lang" type="button" aria-label="Switch language">EN</button>
      <a class="btn btn-ghost btn-sm hide-sm" data-repo href="https://github.com/JasperRowee/3pace" target="_blank" rel="noopener">
        ${GITHUB_ICON}<span class="star-count"><span data-stars>—</span></span>
      </a>
      <a class="btn btn-primary btn-sm" data-download href="https://github.com/JasperRowee/3pace/releases/latest" data-i18n="nav.download">下载</a>
    </div>
  </div>
</header>`;
  }
  const footer = document.getElementById("site-footer");
  if (footer) {
    footer.outerHTML = `
<footer class="footer" role="contentinfo">
  <div class="wrap">
    <a class="brand" href="${b}"><span class="brand-mark">3</span>3pace</a>
    <nav aria-label="Footer">
      <a href="${b}privacy.html" data-i18n="foot.privacy">隐私政策</a>
      <a href="${b}terms.html" data-i18n="foot.terms">使用条款</a>
      <a href="${b}support.html" data-i18n="foot.support">支持</a>
      <a data-repo href="https://github.com/JasperRowee/3pace" target="_blank" rel="noopener">GitHub</a>
      <a href="https://github.com/JasperRowee/3pace/releases" target="_blank" rel="noopener" data-i18n="foot.releases">更新日志</a>
    </nav>
    <span class="copy">© <span data-year>2026</span> Jasper</span>
  </div>
</footer>`;
  }
}

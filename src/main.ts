import "./styles.css";
import { renderChrome } from "./chrome.ts";
import { mountHorizon } from "./horizon.ts";
import { DICT, type Lang } from "./i18n.ts";

renderChrome();

const REPO = "JasperRowee/3pace";
const REPO_URL = `https://github.com/${REPO}`;

/* ── Language ─────────────────────────────────────────────── */
function initialLang(): Lang {
  const saved = localStorage.getItem("3pace-lang");
  if (saved === "zh" || saved === "en") return saved;
  const q = new URLSearchParams(location.search).get("lang");
  if (q === "zh" || q === "en") return q;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

let lang: Lang = initialLang();

function applyLang(next: Lang) {
  lang = next;
  localStorage.setItem("3pace-lang", next);
  document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
  const dict = DICT[next];
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const v = dict[el.dataset.i18n!];
    if (v !== undefined) el.innerHTML = v;
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-attr]").forEach((el) => {
    // data-i18n-attr="aria-label:key;title:key"
    for (const pair of el.dataset.i18nAttr!.split(";")) {
      const [attr, key] = pair.split(":");
      const v = key ? dict[key] : undefined;
      if (attr && v !== undefined) el.setAttribute(attr, v);
    }
  });
  // Legal pages carry both languages in full; show one.
  document.querySelectorAll<HTMLElement>("[data-lang]").forEach((el) => {
    el.hidden = el.dataset.lang !== next;
  });
  document.querySelectorAll<HTMLElement>(".lang").forEach((b) => (b.textContent = next === "zh" ? "EN" : "中文"));
  const title = document.querySelector<HTMLMetaElement>('meta[name="page-key"]')?.content;
  if (title && dict[`title.${title}`]) document.title = dict[`title.${title}`]!;
  renderDownload();
}

document.querySelectorAll<HTMLButtonElement>(".lang").forEach((b) =>
  b.addEventListener("click", () => applyLang(lang === "zh" ? "en" : "zh")),
);

/* ── GitHub: live star count and the latest release ───────── */
let stars: number | null = null;
type Release = { tag: string; arm64?: string; x64?: string };
let release: Release | null = null;

function renderStars() {
  const text = stars === null ? "—" : stars.toLocaleString();
  document.querySelectorAll<HTMLElement>("[data-stars]").forEach((el) => (el.textContent = text));
}

async function loadStars() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}`, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const data = (await res.json()) as { stargazers_count?: number };
    if (typeof data.stargazers_count === "number") {
      stars = data.stargazers_count;
      sessionStorage.setItem("3pace-stars", String(stars));
      renderStars();
    }
  } catch {
    /* offline: keep the last number */
  }
}

async function loadRelease() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const data = (await res.json()) as { tag_name: string; assets: Array<{ name: string; browser_download_url: string }> };
    const pick = (re: RegExp) => data.assets.find((a) => re.test(a.name))?.browser_download_url;
    release = { tag: data.tag_name, arm64: pick(/arm64\.dmg$/i), x64: pick(/x64\.dmg$/i) };
    renderDownload();
  } catch {
    /* fall back to the releases page */
  }
}

function renderDownload() {
  const dict = DICT[lang];
  const href = release?.arm64 ?? release?.x64 ?? `${REPO_URL}/releases/latest`;
  document.querySelectorAll<HTMLAnchorElement>("[data-download]").forEach((a) => (a.href = href));
  const note = release
    ? `${release.tag.replace(/^v/, "v")} · ${release.arm64 && !release.x64 ? dict["dl.appleSilicon"] : dict["dl.mac"]} · ${dict["dl.free"]}`
    : dict["dl.fallback"];
  document.querySelectorAll<HTMLElement>("[data-dl-note]").forEach((el) => (el.textContent = note ?? ""));
}

const cachedStars = sessionStorage.getItem("3pace-stars");
if (cachedStars) stars = Number(cachedStars);
renderStars();
void loadStars();
void loadRelease();
// Keep the count live while the page is open (GitHub allows 60 anonymous requests an hour).
window.setInterval(() => {
  if (document.visibilityState === "visible") void loadStars();
}, 120_000);

/* ── Header turns to frosted glass once you scroll ────────── */
const header = document.querySelector<HTMLElement>(".header");
const onScroll = () => header?.classList.toggle("scrolled", window.scrollY > 24);
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

/* ── Reveal on scroll ─────────────────────────────────────── */
const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (e.isIntersecting) {
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    }
  },
  { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
);
document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

/* ── The product window tilts upright as it comes into view ─ */
const mac = document.querySelector<HTMLElement>(".mac");
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (mac && !reduce) {
  const update = () => {
    const r = mac.getBoundingClientRect();
    const vh = window.innerHeight;
    // 0 when the window's top is at the bottom of the screen, 1 when it is a third of the way down.
    const t = Math.min(1, Math.max(0, (vh - r.top) / (vh * 0.72)));
    const e = 1 - Math.pow(1 - t, 3);
    mac.style.setProperty("--tilt", `${(1 - e) * 24}deg`);
    mac.style.setProperty("--scale", `${0.9 + e * 0.1}`);
  };
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
}

/* ── A soft light follows the pointer across feature tiles ─ */
document.querySelectorAll<HTMLElement>(".tile").forEach((tile) => {
  tile.addEventListener("pointermove", (e) => {
    const r = tile.getBoundingClientRect();
    tile.style.setProperty("--mx", `${e.clientX - r.left}px`);
    tile.style.setProperty("--my", `${e.clientY - r.top}px`);
  });
});

/* ── Horizon ──────────────────────────────────────────────── */
const hero = document.querySelector<HTMLElement>(".hero");
if (hero) mountHorizon(hero);

document.querySelectorAll<HTMLElement>("[data-year]").forEach((el) => (el.textContent = String(new Date().getFullYear())));
document.querySelectorAll<HTMLAnchorElement>("[data-repo]").forEach((a) => (a.href = REPO_URL));

applyLang(lang);

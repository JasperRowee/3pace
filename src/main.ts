import "./styles.css";
import { renderChrome } from "./chrome.ts";
import { DICT, type Lang } from "./i18n.ts";
import { mountAll, type Mascot } from "./mascot.ts";

renderChrome();

const REPO = "JasperRowee/3pace";
const REPO_URL = `https://github.com/${REPO}`;
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));

/* ── Language ─────────────────────────────────────────────── */
function initialLang(): Lang {
  const q = new URLSearchParams(location.search).get("lang");
  if (q === "zh" || q === "en") return q;
  const saved = localStorage.getItem("3pace-lang");
  if (saved === "zh" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}
let lang: Lang = initialLang();
const t = (key: string) => DICT[lang][key] ?? DICT.zh[key] ?? key;

function applyLang(next: Lang) {
  lang = next;
  localStorage.setItem("3pace-lang", next);
  document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const v = DICT[next][el.dataset.i18n!];
    if (v !== undefined) el.innerHTML = v;
  });
  document.querySelectorAll<HTMLElement>("[data-lang]").forEach((el) => (el.hidden = el.dataset.lang !== next));
  document.querySelectorAll<HTMLElement>(".lang").forEach((b) => (b.textContent = next === "zh" ? "EN" : "中文"));
  const key = document.querySelector<HTMLMetaElement>('meta[name="page-key"]')?.content;
  if (key && DICT[next][`title.${key}`]) document.title = DICT[next][`title.${key}`]!;
  renderDownload();
  botStatus.forEach((fn) => fn());
}
document.querySelectorAll<HTMLButtonElement>(".lang").forEach((b) => b.addEventListener("click", () => applyLang(lang === "zh" ? "en" : "zh")));

/* ── GitHub: live stars and the latest release ───────────── */
let stars: number | null = sessionStorage.getItem("3pace-stars") ? Number(sessionStorage.getItem("3pace-stars")) : null;
let release: { tag: string; arm64?: string; x64?: string } | null = null;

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
  const href = release?.arm64 ?? release?.x64 ?? `${REPO_URL}/releases/latest`;
  document.querySelectorAll<HTMLAnchorElement>("[data-download]").forEach((a) => (a.href = href));
  const note = release ? `${release.tag} · ${release.arm64 && !release.x64 ? t("dl.appleSilicon") : t("dl.mac")} · ${t("dl.free")}` : t("dl.fallback");
  document.querySelectorAll<HTMLElement>("[data-dl-note]").forEach((el) => (el.textContent = note));
}
renderStars();
void loadStars();
void loadRelease();
window.setInterval(() => document.visibilityState === "visible" && void loadStars(), 120_000);

/* ── Header ───────────────────────────────────────────────── */
const header = document.querySelector<HTMLElement>(".header");
const onScrollHeader = () => header?.classList.toggle("scrolled", window.scrollY > 24);
window.addEventListener("scroll", onScrollHeader, { passive: true });
onScrollHeader();

/* ── Reveal on scroll ─────────────────────────────────────── */
const io = new IntersectionObserver(
  (entries) =>
    entries.forEach((e) => {
      if (e.isIntersecting) {
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    }),
  { rootMargin: "0px 0px -8% 0px", threshold: 0.1 },
);
document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

/* ── Scroll story: copy each scene inline for narrow screens, before mascots mount ── */
document.querySelectorAll<HTMLElement>("[data-inline]").forEach((slot) => {
  const scene = document.querySelector<HTMLElement>(`[data-scene="${slot.dataset.inline}"]`);
  if (scene) {
    const copy = scene.cloneNode(true) as HTMLElement;
    copy.removeAttribute("data-scene");
    copy.classList.add("active");
    copy.querySelectorAll<HTMLElement>("[data-mascot]").forEach((m) => (m.dataset.mascot = m.dataset.mascot!.replace(/^([^,]+)/, "$1i")));
    slot.appendChild(copy);
  }
});

/* ── Live mascots ─────────────────────────────────────────── */
const mascots = mountAll();
const mascotOf = (sel: string) => {
  const el = document.querySelector<HTMLElement>(sel);
  return el ? mascots.get(el) : undefined;
};

/* ── Hero: the exploded window closes as you scroll ───────── */
const hero = document.querySelector<HTMLElement>(".hero");
const copy = document.querySelector<HTMLElement>(".hero-copy");
const stage = document.querySelector<HTMLElement>(".stage");
const rig = document.querySelector<HTMLElement>(".rig");
const side = document.querySelector<HTMLElement>(".pane-side");
const chat = document.querySelector<HTMLElement>(".pane-chat");
const dock = document.querySelector<HTMLElement>(".pane-dock");
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
window.addEventListener("pointermove", (e) => {
  pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
});

function heroFrame(now: number) {
  if (!hero || !rig || !side || !chat || !dock || !copy || !stage) return;
  const vh = window.innerHeight;
  const total = hero.offsetHeight - vh;
  const p = clamp(window.scrollY / Math.max(1, total));
  const close = ease(clamp(p / 0.55)); // 0 exploded → 1 assembled
  pointer.x = lerp(pointer.x, pointer.tx, 0.05);
  pointer.y = lerp(pointer.y, pointer.ty, 0.05);
  const bob = reduce ? 0 : Math.sin(now / 1400) * (1 - close);
  const free = 1 - close;

  rig.style.setProperty("--rx", `${lerp(26, 0, close) - pointer.y * 3 * free}deg`);
  rig.style.setProperty("--ry", `${pointer.x * 7 * free}deg`);
  // The window rises from below the copy to the middle of the screen.
  const stageTop = stage.offsetTop;
  const target = Math.max(84, (vh - stage.offsetHeight) / 2);
  rig.style.setProperty("--ty", `${lerp(0, target - stageTop, close)}px`);
  side.style.setProperty("--sx", `${lerp(-70, 0, close)}px`);
  side.style.setProperty("--sz", `${lerp(-150, 0, close) + bob * 10}px`);
  chat.style.setProperty("--cz", `${lerp(70, 0, close) - bob * 8}px`);
  dock.style.setProperty("--dx", `${lerp(70, 0, close)}px`);
  dock.style.setProperty("--dz", `${lerp(-80, 0, close) + bob * 12}px`);

  const out = clamp(p / 0.32);
  copy.style.opacity = String(1 - out);
  copy.style.transform = `translateY(${-out * 90}px) scale(${1 - out * 0.05})`;
  copy.style.pointerEvents = out > 0.6 ? "none" : "";
  requestAnimationFrame(heroFrame);
}
if (!reduce) requestAnimationFrame(heroFrame);
else {
  rig?.style.setProperty("--rx", "0deg");
  [["--sx", side], ["--sz", side], ["--cz", chat], ["--dx", dock], ["--dz", dock]].forEach(([k, el]) => (el as HTMLElement | null)?.style.setProperty(k as string, "0px"));
}

/* ── The chat inside plays itself out ─────────────────────── */
async function playChat() {
  const feed = document.querySelector<HTMLElement>("[data-feed]");
  if (!feed) return;
  const items = [...feed.children] as HTMLElement[];
  const dots = [0, 1, 2].map((i) => document.querySelector<HTMLElement>(`[data-step="${i}"]`));
  const progress = document.querySelector<HTMLElement>("[data-progress]");
  const progressText = document.querySelector<HTMLElement>("[data-progress-text]");
  const report = document.querySelector<HTMLElement>("[data-report]");
  const ask = document.querySelector<HTMLElement>("[data-ask]");
  const badge = document.querySelector<HTMLElement>(".assist .badge");
  const note = document.querySelector<HTMLElement>("[data-assist-note]");
  const preview = document.querySelector<HTMLElement>("[data-group-preview]");
  const assistant = mascotOf("[data-role='assistant']");
  const say = (i: number) => items[i]?.classList.add("shown");
  const setDone = (n: number) => {
    if (progress) progress.style.width = `${(n / 3) * 100}%`;
    if (progressText) progressText.textContent = `${n} / 3`;
  };

  const reset = () => {
    items.forEach((el) => el.classList.remove("shown"));
    dots.forEach((d) => d?.classList.remove("run", "done"));
    ask?.classList.remove("approved", "pressed");
    setDone(0);
    if (report) report.textContent = "等待中";
    if (preview) preview.textContent = "Atlas：拆好了";
  };
  for (;;) {
  reset();
  await sleep(1300);
  say(0);
  await sleep(1100);
  say(1);
  dots[0]?.classList.add("run");
  if (preview) preview.textContent = "Atlas：拆好了，分给三个人";
  await sleep(1500);
  say(2);
  dots[0]?.classList.replace("run", "done");
  dots[1]?.classList.add("run");
  setDone(1);
  if (preview) preview.textContent = "Nova：更新日志写好了";
  await sleep(1300);
  say(3);
  badge?.classList.add("on");
  if (note) note.textContent = t("assist.ask");
  assistant?.setState("notifying");
  if (preview) preview.textContent = "Pixel：想运行 pnpm test";
  await sleep(1900);
  ask?.classList.add("pressed");
  await sleep(240);
  ask?.classList.remove("pressed");
  ask?.classList.add("approved");
  badge?.classList.remove("on");
  if (note) note.textContent = t("assist.idle");
  assistant?.setState("happy");
  if (report) report.textContent = "测试中…";
  await sleep(1700);
  dots[1]?.classList.replace("run", "done");
  dots[2]?.classList.add("run");
  setDone(2);
  if (report) report.textContent = "全部通过";
  if (preview) preview.textContent = "Pixel：测试全部通过";
  await sleep(1800);
  dots[2]?.classList.replace("run", "done");
  setDone(3);
  if (preview) preview.textContent = "Atlas：v1.0 已打包";
  assistant?.setState("celebrate");
  await sleep(2600);
  assistant?.setState("idle");
  if (reduce) return;
  await sleep(2400);
  }
}
void playChat();

/* ── Scroll story: the step nearest the middle of the screen drives the stage ── */
const steps = [...document.querySelectorAll<HTMLElement>(".step")];
const scenes = [...document.querySelectorAll<HTMLElement>("[data-scene]")];
let activeStep = -1;
function updateStory() {
  const mid = window.innerHeight / 2;
  let best = 0;
  let bestDist = Infinity;
  steps.forEach((s, i) => {
    const r = s.getBoundingClientRect();
    const d = Math.abs(r.top + r.height / 2 - mid);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  if (best === activeStep) return;
  activeStep = best;
  steps.forEach((s, i) => s.classList.toggle("active", i === best));
  scenes.forEach((s) => s.classList.toggle("active", s.dataset.scene === String(best)));
}
window.addEventListener("scroll", updateStory, { passive: true });
window.addEventListener("resize", updateStory);
updateStory();

/* ── Bots: each one goes about its day; hover says hello ──── */
// "writing" is left out: its pencil trail reads an undefined constant (Jh) in the extracted engine after a few seconds.
const MOODS = ["thinking", "working", "coding", "waiting", "searching", "reading", "sleeping", "idle", "happy"] as const;
const botStatus: Array<() => void> = [];
document.querySelectorAll<HTMLElement>(".bot-card").forEach((card, i) => {
  const el = card.querySelector<HTMLElement>("[data-mascot]");
  const m = el ? mascots.get(el) : undefined;
  const label = card.querySelector<HTMLElement>(".s");
  if (!m || !label) return;
  let mood: string = MOODS[(i * 3) % MOODS.length]!;
  let hovering = false;
  const show = () => {
    const key = hovering ? "excited" : mood;
    label.textContent = key === "idle" ? "" : t(`st.${key}`);
  };
  botStatus.push(show);
  const set = (s: string) => {
    m.setState(s);
    show();
  };
  set(mood);
  if (!reduce) {
    const tick = () => {
      if (!hovering) {
        mood = MOODS[Math.floor(Math.random() * MOODS.length)]!;
        set(mood);
      }
      window.setTimeout(tick, 2600 + Math.random() * 3600);
    };
    window.setTimeout(tick, 1800 + i * 420);
  }
  card.addEventListener("pointerenter", () => {
    hovering = true;
    m.setState("excited");
    show();
  });
  card.addEventListener("pointerleave", () => {
    hovering = false;
    set(mood);
  });
});

const closing = document.querySelector<HTMLElement>("[data-closing]");
const closingMascot: Mascot | undefined = closing ? mascots.get(closing) : undefined;
closing?.closest(".closing")?.querySelectorAll<HTMLElement>(".btn").forEach((b) => {
  b.addEventListener("pointerenter", () => closingMascot?.setState("excited"));
  b.addEventListener("pointerleave", () => closingMascot?.setState("happy"));
});

/* ── Light follows the pointer across the privacy cards ───── */
document.querySelectorAll<HTMLElement>(".zero").forEach((tile) =>
  tile.addEventListener("pointermove", (e) => {
    const r = tile.getBoundingClientRect();
    tile.style.setProperty("--mx", `${e.clientX - r.left}px`);
    tile.style.setProperty("--my", `${e.clientY - r.top}px`);
  }),
);

document.querySelectorAll<HTMLElement>("[data-year]").forEach((el) => (el.textContent = String(new Date().getFullYear())));
applyLang(lang);

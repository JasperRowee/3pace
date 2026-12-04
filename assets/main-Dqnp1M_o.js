(function(){const o=document.createElement("link").relList;if(o&&o.supports&&o.supports("modulepreload"))return;for(const a of document.querySelectorAll('link[rel="modulepreload"]'))t(a);new MutationObserver(a=>{for(const r of a)if(r.type==="childList")for(const c of r.addedNodes)c.tagName==="LINK"&&c.rel==="modulepreload"&&t(c)}).observe(document,{childList:!0,subtree:!0});function n(a){const r={};return a.integrity&&(r.integrity=a.integrity),a.referrerPolicy&&(r.referrerPolicy=a.referrerPolicy),a.crossOrigin==="use-credentials"?r.credentials="include":a.crossOrigin==="anonymous"?r.credentials="omit":r.credentials="same-origin",r}function t(a){if(a.ep)return;a.ep=!0;const r=n(a);fetch(a.href,r)}})();const H='<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';function D(){return"/3pace/"}function G(){const e=D(),o=document.getElementById("site-header");o&&(o.outerHTML=`
<header class="header" role="banner">
  <a class="skip" href="#main" data-i18n="a11y.skip">跳到正文</a>
  <div class="wrap">
    <a class="brand" href="${e}" aria-label="3pace"><span class="brand-mark">3</span>3pace</a>
    <nav class="nav" aria-label="Primary">
      <a href="${e}#features" data-i18n="nav.features">功能</a>
      <a href="${e}#open-source" data-i18n="nav.oss">开源</a>
      <a href="${e}privacy.html" data-i18n="nav.privacy">隐私</a>
      <a href="${e}support.html" data-i18n="nav.support">支持</a>
    </nav>
    <div class="header-right">
      <button class="lang" type="button" aria-label="Switch language">EN</button>
      <a class="btn btn-ghost btn-sm hide-sm" data-repo href="https://github.com/JasperRowee/3pace" target="_blank" rel="noopener">
        ${H}<span class="star-count"><span data-stars>—</span></span>
      </a>
      <a class="btn btn-primary btn-sm" data-download href="https://github.com/JasperRowee/3pace/releases/latest" data-i18n="nav.download">下载</a>
    </div>
  </div>
</header>`);const n=document.getElementById("site-footer");n&&(n.outerHTML=`
<footer class="footer" role="contentinfo">
  <div class="wrap">
    <a class="brand" href="${e}"><span class="brand-mark">3</span>3pace</a>
    <nav aria-label="Footer">
      <a href="${e}privacy.html" data-i18n="foot.privacy">隐私政策</a>
      <a href="${e}terms.html" data-i18n="foot.terms">使用条款</a>
      <a href="${e}support.html" data-i18n="foot.support">支持</a>
      <a data-repo href="https://github.com/JasperRowee/3pace" target="_blank" rel="noopener">GitHub</a>
      <a href="https://github.com/JasperRowee/3pace/releases" target="_blank" rel="noopener" data-i18n="foot.releases">更新日志</a>
    </nav>
    <span class="copy">© <span data-year>2026</span> Jasper</span>
  </div>
</footer>`)}const U=`
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }
`,Y=`
precision highp float;
uniform vec2 uRes;      // canvas size in pixels
uniform float uTime;    // seconds since start
uniform float uRise;    // 0 → 1 entrance progress
uniform vec2 uTilt;     // pointer offset, -1..1
uniform float uDpr;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main() {
  vec2 frag = gl_FragCoord.xy;           // origin bottom-left
  float w = uRes.x, h = uRes.y;
  float R = max(w, h) * 2.4;              // planet radius, much larger than the screen
  // How much of the planet shows above the bottom edge: rises from below on entrance.
  float visible = mix(-0.04, 0.2, uRise) * h;
  vec2 c = vec2(w * 0.5 + uTilt.x * 22.0 * uDpr, visible - R + uTilt.y * 10.0 * uDpr);
  vec2 d = frag - c;
  float dist = length(d);
  float edge = dist - R;                  // < 0 inside the planet, > 0 in space
  vec2 n = d / dist;                      // outward normal at this point
  float up = clamp(n.y, 0.0, 1.0);        // 1 at the top of the planet, where the light falls

  // Light comes from behind and above: strongest at the top of the limb, fading toward the sides.
  float sideFade = pow(up, 18.0);

  // The bright limb: a hairline right on the edge.
  float px = uDpr;
  float limb = exp(-abs(edge) / (1.1 * px)) * sideFade;

  // Atmosphere: a soft glow that falls off into space, a little wider than the limb.
  float atmo = edge > 0.0 ? exp(-edge / (46.0 * px)) * sideFade : 0.0;
  float haze = edge > 0.0 ? exp(-edge / (180.0 * px)) * pow(up, 10.0) : 0.0;

  // Night side: just under the edge a faint scattered light, then black.
  float inner = edge < 0.0 ? exp(edge / (26.0 * px)) * sideFade * 0.35 : 0.0;

  vec3 limbCol = vec3(0.96, 0.97, 1.0);
  vec3 atmoCol = vec3(0.55, 0.64, 0.86);
  vec3 col = limbCol * limb * 1.15 + atmoCol * (atmo * 0.55 + haze * 0.16) + vec3(0.36, 0.42, 0.58) * inner;

  // A few faint stars in the sky above the planet, twinkling slowly.
  if (edge > 0.0) {
    vec2 cell = floor(frag / (3.0 * px));
    float s = hash(cell);
    if (s > 0.99935) {
      float tw = 0.55 + 0.45 * sin(uTime * (0.6 + fract(s * 91.0)) + s * 40.0);
      float fadeNearRim = smoothstep(40.0 * px, 260.0 * px, edge);
      col += vec3(0.85) * tw * fadeNearRim * 0.7;
    }
  }

  col *= smoothstep(0.0, 0.35, uRise + 0.05);
  // Film grain, so the black never bands.
  col += (hash(frag + uTime) - 0.5) * 0.018;
  gl_FragColor = vec4(col, 1.0);
}
`;function J(e){const o=window.matchMedia("(prefers-reduced-motion: reduce)").matches,n=document.createElement("canvas"),t=n.getContext("webgl",{antialias:!1,alpha:!1,premultipliedAlpha:!1});if(!t){const s=document.createElement("div");s.className="horizon-fallback",e.prepend(s);return}n.setAttribute("aria-hidden","true"),e.prepend(n);const a=(s,b)=>{const u=t.createShader(s);return t.shaderSource(u,b),t.compileShader(u),u},r=t.createProgram();if(t.attachShader(r,a(t.VERTEX_SHADER,U)),t.attachShader(r,a(t.FRAGMENT_SHADER,Y)),t.linkProgram(r),!t.getProgramParameter(r,t.LINK_STATUS)){n.remove();const s=document.createElement("div");s.className="horizon-fallback",e.prepend(s);return}t.useProgram(r);const c=t.createBuffer();t.bindBuffer(t.ARRAY_BUFFER,c),t.bufferData(t.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),t.STATIC_DRAW);const d=t.getAttribLocation(r,"p");t.enableVertexAttribArray(d),t.vertexAttribPointer(d,2,t.FLOAT,!1,0,0);const f=t.getUniformLocation(r,"uRes"),O=t.getUniformLocation(r,"uTime"),q=t.getUniformLocation(r,"uRise"),z=t.getUniformLocation(r,"uTilt"),B=t.getUniformLocation(r,"uDpr");let h=1;const x=()=>{h=Math.min(window.devicePixelRatio||1,2);const s=e.getBoundingClientRect();n.width=Math.max(1,Math.round(s.width*h)),n.height=Math.max(1,Math.round(s.height*h)),t.viewport(0,0,n.width,n.height)};x(),window.addEventListener("resize",()=>{x(),(o||!g)&&requestAnimationFrame(v)});const m={x:0,y:0},l={x:0,y:0};window.addEventListener("pointermove",s=>{m.x=s.clientX/window.innerWidth*2-1,m.y=-(s.clientY/window.innerHeight*2-1)});const k=performance.now(),_=2200,N=s=>1-Math.pow(1-s,4);let g=!0;new IntersectionObserver(([s])=>{g=(s==null?void 0:s.isIntersecting)??!0,g&&requestAnimationFrame(v)}).observe(e);function v(s){const b=(s-k)/1e3,u=o?1:N(Math.min(1,(s-k)/_));l.x+=(m.x-l.x)*.04,l.y+=(m.y-l.y)*.04,t.uniform2f(f,n.width,n.height),t.uniform1f(O,b),t.uniform1f(q,u),t.uniform2f(z,o?0:l.x,o?0:l.y),t.uniform1f(B,h),t.drawArrays(t.TRIANGLES,0,3),g&&!o&&requestAnimationFrame(v)}requestAnimationFrame(v)}const j={"title.home":"3pace — 你的 AI 团队，在你自己的电脑上","title.privacy":"隐私政策 — 3pace","title.terms":"使用条款 — 3pace","title.support":"支持 — 3pace","title.404":"找不到这个页面 — 3pace","a11y.skip":"跳到正文","nav.features":"功能","nav.oss":"开源","nav.privacy":"隐私","nav.support":"支持","nav.download":"下载","foot.privacy":"隐私政策","foot.terms":"使用条款","foot.support":"支持","foot.releases":"更新日志","dl.appleSilicon":"Apple 芯片 Mac","dl.mac":"macOS","dl.free":"免费、开源","dl.fallback":"免费、开源 · macOS","hero.eyebrow":"开源 · 本地优先 · macOS 与 iPhone","hero.title":'你的 AI 团队，<br><span class="nw">在你自己的电脑上。</span>',"hero.lead":"3pace 让 Claude、Codex、Gemini 在同一个群里分工干活。要紧的事先问你，数据只留在你的 Mac 上。","hero.download":"下载 Mac 版","show.kicker":"一个窗口","show.title":"一个助理，带着一群 Bot。","show.sub":"你的助理固定在最上面，所有要你拍板的事都先交到它那里。群里每个 Bot 各管一摊，谁在做什么一眼就能看到。","feat.kicker":"能做什么","feat.title":"把活交出去，<br>但方向盘还在你手里。","f1.t":"多个 AI，在一个群里分工","f1.p":"把 Claude、Codex、Gemini 拉进同一个群。你说一句，它们拆成步骤各自领走，做完在群里交差。","f2.t":"你拍板，它才动手","f2.p":"改文件、跑命令、动后台之前，Bot 会先递一张确认卡。允许一次、一直允许，或者拒绝。","f3.t":"文档、表格、代码，都在这里","f3.p":"Bot 直接在文档和表格里改，每一处改动都标出来，你看过再收下。也可以挂上电脑里的代码文件夹。","f4.t":"人不在电脑前，也不断线","f4.p":"在 iPhone 上看进度、收提醒、点一下就批准。手机直接连你的电脑，不经过我们的服务器。","f5.t":"数据只在你的 Mac 上","f5.p":"聊天、文档和密钥都存在你自己的电脑里。没有账号，没有统计，也没有广告。","f6.t":"用你已有的 AI 订阅","f6.p":"直接调用你电脑上装好的命令行工具和订阅。对话只发给你自己选的 AI 服务，我们不加价、不经手。","oss.kicker":"开源","oss.title":"代码全部公开。","oss.sub":"MIT 协议。任何人都能看、能改、能自己编译，也欢迎在 GitHub 上提意见。","oss.stars":"GitHub 上的星星，实时更新","oss.cta":"在 GitHub 上查看","end.title":"从你的第一个助理开始。","end.sub":"免费下载，几分钟装好。","nf.title":"这里什么都没有。","nf.sub":"你要找的页面不存在，或者已经搬走了。","nf.home":"回到首页"},V={"title.home":"3pace — Your AI team, on your own Mac","title.privacy":"Privacy Policy — 3pace","title.terms":"Terms of Use — 3pace","title.support":"Support — 3pace","title.404":"Page not found — 3pace","a11y.skip":"Skip to content","nav.features":"Features","nav.oss":"Open source","nav.privacy":"Privacy","nav.support":"Support","nav.download":"Download","foot.privacy":"Privacy Policy","foot.terms":"Terms of Use","foot.support":"Support","foot.releases":"Releases","dl.appleSilicon":"Apple silicon Mac","dl.mac":"macOS","dl.free":"Free and open source","dl.fallback":"Free and open source · macOS","hero.eyebrow":"Open source · Local-first · macOS & iPhone","hero.title":"Your AI team,<br>on your own Mac.","hero.lead":"3pace puts Claude, Codex and Gemini in one group chat and lets them split the work. Anything that matters waits for your call, and your data stays on your Mac.","hero.download":"Download for Mac","show.kicker":"One window","show.title":"One assistant, a whole team of bots.","show.sub":"Your assistant sits at the top and collects everything that needs your decision. Each bot in a group owns a piece of the work, and you can see who is doing what at a glance.","feat.kicker":"What it does","feat.title":"Hand off the work.<br>Keep the wheel.","f1.t":"Many AIs, one group chat","f1.p":"Bring Claude, Codex and Gemini into the same group. Say one thing; they break it into steps, each takes a part, and they report back when it's done.","f2.t":"Nothing happens until you say so","f2.p":"Before a bot edits a file, runs a command or touches a dashboard, it hands you a card. Allow once, always allow, or deny.","f3.t":"Docs, sheets and code in one place","f3.p":"Bots edit your documents and spreadsheets directly, and every change is marked for you to review. You can mount code folders from your Mac too.","f4.t":"Away from your desk, still in the loop","f4.p":"Follow progress, get notified and approve with one tap on iPhone. Your phone talks to your Mac directly, not through our servers.","f5.t":"Your data stays on your Mac","f5.p":"Chats, documents and keys live on your own computer. No account, no analytics, no ads.","f6.t":"Bring the AI subscriptions you already have","f6.p":"3pace uses the command-line tools and subscriptions already on your Mac. Conversations go only to the AI providers you choose — we add no markup and never see them.","oss.kicker":"Open source","oss.title":"Every line is public.","oss.sub":"MIT licensed. Read it, change it, build it yourself — and tell us what you think on GitHub.","oss.stars":"Stars on GitHub, live","oss.cta":"View on GitHub","end.title":"Start with your first assistant.","end.sub":"Free to download. Set up in minutes.","nf.title":"Nothing out here.","nf.sub":"The page you're looking for doesn't exist, or it has moved.","nf.home":"Back to home"},M={zh:j,en:V};G();const A="JasperRowee/3pace",L=`https://github.com/${A}`;function W(){const e=localStorage.getItem("3pace-lang");if(e==="zh"||e==="en")return e;const o=new URLSearchParams(location.search).get("lang");return o==="zh"||o==="en"?o:navigator.language.toLowerCase().startsWith("zh")?"zh":"en"}let w=W();function C(e){var t;w=e,localStorage.setItem("3pace-lang",e),document.documentElement.lang=e==="zh"?"zh-CN":"en";const o=M[e];document.querySelectorAll("[data-i18n]").forEach(a=>{const r=o[a.dataset.i18n];r!==void 0&&(a.innerHTML=r)}),document.querySelectorAll("[data-i18n-attr]").forEach(a=>{for(const r of a.dataset.i18nAttr.split(";")){const[c,d]=r.split(":"),f=d?o[d]:void 0;c&&f!==void 0&&a.setAttribute(c,f)}}),document.querySelectorAll("[data-lang]").forEach(a=>{a.hidden=a.dataset.lang!==e}),document.querySelectorAll(".lang").forEach(a=>a.textContent=e==="zh"?"EN":"中文");const n=(t=document.querySelector('meta[name="page-key"]'))==null?void 0:t.content;n&&o[`title.${n}`]&&(document.title=o[`title.${n}`]),T()}document.querySelectorAll(".lang").forEach(e=>e.addEventListener("click",()=>C(w==="zh"?"en":"zh")));let p=null,i=null;function I(){const e=p===null?"—":p.toLocaleString();document.querySelectorAll("[data-stars]").forEach(o=>o.textContent=e)}async function P(){try{const e=await fetch(`https://api.github.com/repos/${A}`,{headers:{Accept:"application/vnd.github+json"}});if(!e.ok)return;const o=await e.json();typeof o.stargazers_count=="number"&&(p=o.stargazers_count,sessionStorage.setItem("3pace-stars",String(p)),I())}catch{}}async function K(){try{const e=await fetch(`https://api.github.com/repos/${A}/releases/latest`,{headers:{Accept:"application/vnd.github+json"}});if(!e.ok)return;const o=await e.json(),n=t=>{var a;return(a=o.assets.find(r=>t.test(r.name)))==null?void 0:a.browser_download_url};i={tag:o.tag_name,arm64:n(/arm64\.dmg$/i),x64:n(/x64\.dmg$/i)},T()}catch{}}function T(){const e=M[w],o=(i==null?void 0:i.arm64)??(i==null?void 0:i.x64)??`${L}/releases/latest`;document.querySelectorAll("[data-download]").forEach(t=>t.href=o);const n=i?`${i.tag.replace(/^v/,"v")} · ${i.arm64&&!i.x64?e["dl.appleSilicon"]:e["dl.mac"]} · ${e["dl.free"]}`:e["dl.fallback"];document.querySelectorAll("[data-dl-note]").forEach(t=>t.textContent=n??"")}const R=sessionStorage.getItem("3pace-stars");R&&(p=Number(R));I();P();K();window.setInterval(()=>{document.visibilityState==="visible"&&P()},12e4);const S=document.querySelector(".header"),F=()=>S==null?void 0:S.classList.toggle("scrolled",window.scrollY>24);window.addEventListener("scroll",F,{passive:!0});F();const $=new IntersectionObserver(e=>{for(const o of e)o.isIntersecting&&(o.target.classList.add("in"),$.unobserve(o.target))},{rootMargin:"0px 0px -10% 0px",threshold:.12});document.querySelectorAll(".reveal").forEach(e=>$.observe(e));const y=document.querySelector(".mac"),X=window.matchMedia("(prefers-reduced-motion: reduce)").matches;if(y&&!X){const e=()=>{const o=y.getBoundingClientRect(),n=window.innerHeight,t=Math.min(1,Math.max(0,(n-o.top)/(n*.72))),a=1-Math.pow(1-t,3);y.style.setProperty("--tilt",`${(1-a)*24}deg`),y.style.setProperty("--scale",`${.9+a*.1}`)};window.addEventListener("scroll",e,{passive:!0}),window.addEventListener("resize",e),e()}document.querySelectorAll(".tile").forEach(e=>{e.addEventListener("pointermove",o=>{const n=e.getBoundingClientRect();e.style.setProperty("--mx",`${o.clientX-n.left}px`),e.style.setProperty("--my",`${o.clientY-n.top}px`)})});const E=document.querySelector(".hero");E&&J(E);document.querySelectorAll("[data-year]").forEach(e=>e.textContent=String(new Date().getFullYear()));document.querySelectorAll("[data-repo]").forEach(e=>e.href=L);C(w);

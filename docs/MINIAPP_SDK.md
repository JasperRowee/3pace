# 3pace MiniApp OS SDK Specification (`v1`)

Every 3pace Store MiniApp lives in:
```text
/Users/sen/Code/3pace/packages/server/builtin-miniapps/<slug>/
  ├── manifest.json
  └── index.html
```

3pace Server automatically discovers every `<slug>/manifest.json`, lists it in the **3pace MiniApp Store** (`GET /api/store/catalog`), serves its static files at `/api/store/apps/<slug>/index.html`, and injects the **`window.threePaceApp`** OS SDK into the MiniApp runtime (both Desktop `<webview>` and iPhone App).

---

## 1. `manifest.json` Schema

```json
{
  "slug": "expense-tracker",
  "name": "极简记账与消费洞察",
  "shortDesc": "语音/文字极速记账，月底隐身 AI 自动生成消费洞察报告",
  "category": "life",
  "icon": "wallet",
  "accent": "#18181B",
  "version": "1.0.0",
  "permissions": ["ai.run", "storage", "inbox.push", "docs.write"],
  "defaultPinToNav": false
}
```

Valid `category` values:
- `"life"` — 个人生活与日常效率
- `"learning"` — 学习与知识沉淀
- `"work"` — 通用职场与办公
- `"creation"` — 内容创作与设计
- `"business"` — 小微商家与团队协作
- `"dev"` — 开发者与极客工具

---

## 2. `window.threePaceApp` OS SDK API

All methods return Promises. When running inside 3pace, `window.threePaceApp` is pre-injected; apps should also gracefully fall back to `localStorage` if `window.threePaceApp` is absent in standalone preview.

### `threePaceApp.ai.run(options)` — Hidden Background AI Thread
Runs an invisible AI turn (zero chat-list clutter, zero group pollution) and returns `{ ok, text, model }`:
```js
const res = await window.threePaceApp.ai.run({
  prompt: "Analyze these monthly expenses and give 3 actionable insights...",
  system: "You are a concise personal finance analyst. Reply in Chinese.",
  model: "auto",        // optional
  botId: null,          // optional: borrow a specific 3pace bot's persona/memory
  useMemory: false,     // optional: include user profile memory
  hidden: true
});
```

### `threePaceApp.bots.list()` & `threePaceApp.bots.ask(botId, prompt, { silent: true })`
List available 3pace bots or silently consult a specific teammate bot without posting to chat.

### `threePaceApp.storage.get(key)` / `threePaceApp.storage.set(key, value)`
Scoped persistent JSON storage for this MiniApp (synced to 3pace server `~/.3pace/miniapp-storage/<slug>.json` with automatic `localStorage` mirror).

### `threePaceApp.inbox.push({ title, summary, severity?, payload? })`
Push an actionable notification card directly into the user's **3pace Inbox**.

### `threePaceApp.docs.list()` / `docs.read(docId)` / `docs.create({ title, content, category? })`
Read or save structured Markdown documents into the user's **3pace Docs Workspace**.

### `threePaceApp.notify({ target, senderName, text, badge? })`
Send a silent custom-sender notification to a 3pace room (0 AI wakeup).

### `threePaceApp.routines.register({ name, schedule, command?, description? })`
Register a scheduled background routine.

### `threePaceApp.clipboard.copyText(text)`
Copy text cleanly to system clipboard.

---

## 3. UI & Engineering Craft Requirements (Strict)

1. **Single-file self-contained `index.html`** (inline `<style>` + inline `<script>`, NO external CDN links or npm build step required, works 100% offline!).
2. **Design Aesthetic**: Crisp, restrained monochrome gallery aesthetic (Apple Notes / Craft / Linear style):
   - Clean light mode (`#FFFFFF` / `#F7F7F8` surfaces, `#111113` primary text, `rgba(0,0,0,0.08)` hairline borders) + automatic dark mode (`@media (prefers-color-scheme: dark)` & `html[data-theme="dark"]`).
   - Generous whitespace, clear hierarchy, custom styled controls (avoid ugly default browser `<select>` chrome where possible; use crisp custom pills/segmented controls).
   - Fully responsive on both Desktop (1000px+) and iPhone / iPhone Duo (375px–850px).
3. **Real Interactive Utility**:
   - Complete CRUD / workflow with persistent state (`threePaceApp.storage` + `localStorage` fallback).
   - Realistic starter sample data (with a 1-click "清空示例" or normal delete/edit) so the app feels alive immediately on first launch.
   - Real AI button(s) wired to `window.threePaceApp.ai.run(...)` with smooth loading spinner and graceful fallback message if AI is offline.
   - Real "保存到 3pace 文档" or "推送到收件箱" or "复制结果" actions where relevant.

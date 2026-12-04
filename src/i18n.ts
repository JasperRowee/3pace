export type Lang = "zh" | "en";

type Dict = Record<string, string>;

const zh: Dict = {
  "title.home": "3pace — 你的 AI 团队，在你自己的电脑上",
  "title.privacy": "隐私政策 — 3pace",
  "title.terms": "使用条款 — 3pace",
  "title.support": "支持 — 3pace",
  "title.404": "找不到这个页面 — 3pace",
  "a11y.skip": "跳到正文",
  "nav.features": "功能",
  "nav.oss": "开源",
  "nav.privacy": "隐私",
  "nav.support": "支持",
  "nav.download": "下载",
  "foot.privacy": "隐私政策",
  "foot.terms": "使用条款",
  "foot.support": "支持",
  "foot.releases": "更新日志",

  "dl.appleSilicon": "Apple 芯片 Mac",
  "dl.mac": "macOS",
  "dl.free": "免费、开源",
  "dl.fallback": "免费、开源 · macOS",

  "hero.eyebrow": "开源 · 本地优先 · macOS 与 iPhone",
  "hero.title": "你的 AI 团队，<br><span class=\"nw\">在你自己的电脑上。</span>",
  "hero.lead": "3pace 让 Claude、Codex、Gemini 在同一个群里分工干活。要紧的事先问你，数据只留在你的 Mac 上。",
  "hero.download": "下载 Mac 版",

  "show.kicker": "一个窗口",
  "show.title": "一个助理，带着一群 Bot。",
  "show.sub": "你的助理固定在最上面，所有要你拍板的事都先交到它那里。群里每个 Bot 各管一摊，谁在做什么一眼就能看到。",

  "feat.kicker": "能做什么",
  "feat.title": "把活交出去，<br>但方向盘还在你手里。",
  "f1.t": "多个 AI，在一个群里分工",
  "f1.p": "把 Claude、Codex、Gemini 拉进同一个群。你说一句，它们拆成步骤各自领走，做完在群里交差。",
  "f2.t": "你拍板，它才动手",
  "f2.p": "改文件、跑命令、动后台之前，Bot 会先递一张确认卡。允许一次、一直允许，或者拒绝。",
  "f3.t": "文档、表格、代码，都在这里",
  "f3.p": "Bot 直接在文档和表格里改，每一处改动都标出来，你看过再收下。也可以挂上电脑里的代码文件夹。",
  "f4.t": "人不在电脑前，也不断线",
  "f4.p": "在 iPhone 上看进度、收提醒、点一下就批准。手机直接连你的电脑，不经过我们的服务器。",
  "f5.t": "数据只在你的 Mac 上",
  "f5.p": "聊天、文档和密钥都存在你自己的电脑里。没有账号，没有统计，也没有广告。",
  "f6.t": "用你已有的 AI 订阅",
  "f6.p": "直接调用你电脑上装好的命令行工具和订阅。对话只发给你自己选的 AI 服务，我们不加价、不经手。",

  "oss.kicker": "开源",
  "oss.title": "代码全部公开。",
  "oss.sub": "MIT 协议。任何人都能看、能改、能自己编译，也欢迎在 GitHub 上提意见。",
  "oss.stars": "GitHub 上的星星，实时更新",
  "oss.cta": "在 GitHub 上查看",

  "end.title": "从你的第一个助理开始。",
  "end.sub": "免费下载，几分钟装好。",

  "nf.title": "这里什么都没有。",
  "nf.sub": "你要找的页面不存在，或者已经搬走了。",
  "nf.home": "回到首页",
};

const en: Dict = {
  "title.home": "3pace — Your AI team, on your own Mac",
  "title.privacy": "Privacy Policy — 3pace",
  "title.terms": "Terms of Use — 3pace",
  "title.support": "Support — 3pace",
  "title.404": "Page not found — 3pace",
  "a11y.skip": "Skip to content",
  "nav.features": "Features",
  "nav.oss": "Open source",
  "nav.privacy": "Privacy",
  "nav.support": "Support",
  "nav.download": "Download",
  "foot.privacy": "Privacy Policy",
  "foot.terms": "Terms of Use",
  "foot.support": "Support",
  "foot.releases": "Releases",

  "dl.appleSilicon": "Apple silicon Mac",
  "dl.mac": "macOS",
  "dl.free": "Free and open source",
  "dl.fallback": "Free and open source · macOS",

  "hero.eyebrow": "Open source · Local-first · macOS & iPhone",
  "hero.title": "Your AI team,<br>on your own Mac.",
  "hero.lead": "3pace puts Claude, Codex and Gemini in one group chat and lets them split the work. Anything that matters waits for your call, and your data stays on your Mac.",
  "hero.download": "Download for Mac",

  "show.kicker": "One window",
  "show.title": "One assistant, a whole team of bots.",
  "show.sub": "Your assistant sits at the top and collects everything that needs your decision. Each bot in a group owns a piece of the work, and you can see who is doing what at a glance.",

  "feat.kicker": "What it does",
  "feat.title": "Hand off the work.<br>Keep the wheel.",
  "f1.t": "Many AIs, one group chat",
  "f1.p": "Bring Claude, Codex and Gemini into the same group. Say one thing; they break it into steps, each takes a part, and they report back when it's done.",
  "f2.t": "Nothing happens until you say so",
  "f2.p": "Before a bot edits a file, runs a command or touches a dashboard, it hands you a card. Allow once, always allow, or deny.",
  "f3.t": "Docs, sheets and code in one place",
  "f3.p": "Bots edit your documents and spreadsheets directly, and every change is marked for you to review. You can mount code folders from your Mac too.",
  "f4.t": "Away from your desk, still in the loop",
  "f4.p": "Follow progress, get notified and approve with one tap on iPhone. Your phone talks to your Mac directly, not through our servers.",
  "f5.t": "Your data stays on your Mac",
  "f5.p": "Chats, documents and keys live on your own computer. No account, no analytics, no ads.",
  "f6.t": "Bring the AI subscriptions you already have",
  "f6.p": "3pace uses the command-line tools and subscriptions already on your Mac. Conversations go only to the AI providers you choose — we add no markup and never see them.",

  "oss.kicker": "Open source",
  "oss.title": "Every line is public.",
  "oss.sub": "MIT licensed. Read it, change it, build it yourself — and tell us what you think on GitHub.",
  "oss.stars": "Stars on GitHub, live",
  "oss.cta": "View on GitHub",

  "end.title": "Start with your first assistant.",
  "end.sub": "Free to download. Set up in minutes.",

  "nf.title": "Nothing out here.",
  "nf.sub": "The page you're looking for doesn't exist, or it has moved.",
  "nf.home": "Back to home",
};

export const DICT: Record<Lang, Dict> = { zh, en };

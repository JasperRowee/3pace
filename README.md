# 3pace website

The official site of [3pace](https://github.com/JasperRowee/3pace), served at **https://jasperrowee.github.io/3pace/**.

- `index.html` — home page: an exploded 3D view of the app that closes as you scroll and plays a chat, a scroll story, live bot mascots, live GitHub stars and the latest release
- `privacy.html`, `terms.html`, `support.html` — the pages the App Store listing links to (Chinese and English)
- `vendor/grok-avatar-engine/` — the same self-hosted avatar engine 3pace ships (MIT); the mascots on the page are drawn live by it

```bash
npm install
npm run dev     # http://localhost:15400/3pace/
npm run build   # → dist/, published to the gh-pages branch
```

Source lives on the `website` branch; the built site lives on `gh-pages`.

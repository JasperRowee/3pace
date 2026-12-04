# 3pace website

The official site of [3pace](https://github.com/JasperRowee/3pace), served at **https://jasperrowee.github.io/3pace/**.

- `index.html` — home page (WebGL planet horizon, product showcase, live GitHub stars and latest release)
- `privacy.html`, `terms.html`, `support.html` — the pages the App Store listing links to (Chinese and English)
- `public/avatars/` — bot mascots pre-rendered from 3pace's own self-hosted avatar engine (`npm run avatars` with 3pace running on :19300)

```bash
npm install
npm run dev     # http://localhost:15400/3pace/
npm run build   # → dist/, published to the gh-pages branch
```

Source lives on the `website` branch; the built site lives on `gh-pages`.

# 3pace Website

Official website for **3pace** (`https://jasperrowee.github.io/3pace/`).

## Mock ↔ Live Switch
Edit `src/config/site.ts`:
- `mode: "mock"` — preview DMG placeholder, mock TestFlight URL, and mock GitHub star count.
- `mode: "live"` — fetches live GitHub Stars and latest `.dmg` release assets automatically from `JasperRowee/3pace`.

## Pages
- `index.html` — Home page
- `privacy.html` — Bilingual Privacy Policy (App Store / TestFlight ready)
- `terms.html` — Terms of Use
- `support.html` — Support & FAQ

## Commands
```bash
npm install
npm run dev      # http://127.0.0.1:15410/
npm run build    # outputs static multi-page bundle to dist/
```

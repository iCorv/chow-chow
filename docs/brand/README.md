# ChowChow brand

A chow chow's face: a round, tufted mane in the app's accent green (`#336640`), a cream face (`#F8F3E7`, the app's ground) and the breed's blue tongue (`#5560B8`). The wordmark is Fraunces, the app's display font (SIL Open Font License), drawn to outlines so the SVG needs no font.

- `generate.mjs <outDir>` writes `mark.svg`, `mark-simple.svg` (favicon detail), `favicon.svg`, `icon.svg` (app icon, mark inside the maskable safe zone) and `logo.svg` (mark + wordmark).
- `wordmark.py` redraws `wordmark.json` from the font, only needed to change the word, weight or size.

What goes where in `apps/web/public`: `logo.svg` ← logo, `logo-small.svg` ← mark, `brand/favicon.svg` ← favicon; `brand/favicon-96x96.png`, `brand/favicon.ico` (16/32/48) from the favicon; `brand/apple-touch-icon.png` (180), `brand/icon-192.png`, `brand/icon-512.png` from the icon (e.g. `rsvg-convert -w 192 icon.svg`). Then `pnpm --filter @norish/web generate:splash` for the iOS splash screens.

# ChowChow brand

ChowChow is the old American English word for food, from Chinese Pidgin English and likely from *chǎo* (炒), to stir-fry; not the dog. The mark is a steaming bowl with chopsticks resting in it: the bowl in the app's accent green (`#336640`) with a darker rim (`#22452B`), chili-red chopsticks (`#C8402B`) and ginger-orange steam (`#E8862E`), on the app's ground (`#F8F3E7`). The wordmark is Bricolage Grotesque ExtraBold (SIL Open Font License), drawn to outlines so the SVG needs no font.

- `generate.mjs <outDir>` writes `mark.svg`, `mark-simple.svg` (thicker lines, one wisp of steam, for favicon sizes), `favicon.svg`, `icon.svg` (app icon, mark inside the maskable safe zone) and `logo.svg` (mark + wordmark).
- `wordmark.py` redraws `wordmark.json` from the font, only needed to change the word, weight or size.

What goes where in `apps/web/public`: `logo.svg` ← logo, `logo-small.svg` ← mark, `brand/favicon.svg` ← favicon; `brand/favicon-96x96.png`, `brand/favicon.ico` (16/32/48) from the favicon; `brand/apple-touch-icon.png` (180), `brand/icon-192.png`, `brand/icon-512.png` from the icon (e.g. `rsvg-convert -w 192 icon.svg`). Then `pnpm --filter @norish/web generate:splash` for the iOS splash screens.

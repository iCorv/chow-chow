// Generates the ChowChow mark and wordmark as plain SVG (no font needed to show them). See README.md.
import fs from "node:fs";

const OUT = process.argv[2] ?? "brand-out";
fs.mkdirSync(OUT, { recursive: true });

const C = {
  mane: "#336640", // the app's accent
  dark: "#22452B",
  face: "#F8F3E7", // the app's ground
  muzzle: "#FFFDF7",
  nose: "#1D2B21",
  tongue: "#5560B8", // a chow chow's blue tongue
  tongueLine: "#3E4791",
};

const f = (n) => Number(n.toFixed(1));

/** The mane: a disc with a ring of round tufts, and two small ears. */
function mane(cx, cy, r, tufts, tuftR) {
  const parts = [`<circle cx="${cx}" cy="${cy}" r="${r}"/>`];
  for (let i = 0; i < tufts; i++) {
    const a = (i / tufts) * Math.PI * 2 + Math.PI / tufts;
    parts.push(`<circle cx="${f(cx + Math.cos(a) * r)}" cy="${f(cy + Math.sin(a) * r)}" r="${tuftR}"/>`);
  }
  return parts.join("");
}

function mark({ simple = false } = {}) {
  const cx = 256, cy = 292;
  const ears = [
    // small, rounded and set wide, as a chow chow's are
    `<path d="M120 170 Q112 86 140 70 Q162 58 196 84 L236 118 Z"/>`,
    `<path d="M392 170 Q400 86 372 70 Q350 58 316 84 L276 118 Z"/>`,
  ].join("");
  const eyes = simple
    ? `<ellipse cx="198" cy="282" rx="17" ry="13" fill="${C.nose}"/><ellipse cx="314" cy="282" rx="17" ry="13" fill="${C.nose}"/>`
    : `<path d="M180 286 Q198 270 216 286" fill="none" stroke="${C.nose}" stroke-width="13" stroke-linecap="round"/>` +
      `<path d="M296 286 Q314 270 332 286" fill="none" stroke="${C.nose}" stroke-width="13" stroke-linecap="round"/>`;
  return [
    `<g fill="${C.mane}">${ears}${mane(cx, cy, 176, 18, 40)}</g>`,
    `<ellipse cx="${cx}" cy="306" rx="142" ry="128" fill="${C.face}"/>`,
    `<ellipse cx="${cx}" cy="352" rx="78" ry="56" fill="${C.muzzle}"/>`,
    eyes,
    // tongue first, the mouth line sits on it
    `<path d="M232 362 L232 398 Q232 424 256 424 Q280 424 280 398 L280 362 Z" fill="${C.tongue}"/>`,
    simple ? "" : `<path d="M256 372 L256 404" stroke="${C.tongueLine}" stroke-width="6" stroke-linecap="round"/>`,
    `<path d="M256 340 L256 356 M220 360 Q238 374 256 356 Q274 374 292 360" fill="none" stroke="${C.nose}" stroke-width="${simple ? 12 : 9}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<path d="M226 318 Q226 302 256 302 Q286 302 286 318 Q286 336 256 344 Q226 336 226 318 Z" fill="${C.nose}"/>`,
  ].join("");
}

const svg = (vb, body, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${extra}>${body}</svg>\n`;

// --- mark
fs.writeFileSync(`${OUT}/mark.svg`, svg("0 0 512 512", mark()));
fs.writeFileSync(`${OUT}/mark-simple.svg`, svg("0 0 512 512", mark({ simple: true })));
// favicon: the simple mark on the app's ground, rounded square
fs.writeFileSync(
  `${OUT}/favicon.svg`,
  svg("0 0 512 512", `<rect width="512" height="512" rx="112" fill="${C.face}"/><g transform="translate(15 18) scale(0.94)">${mark({ simple: true })}</g>`)
);
// app icon (maskable-safe: the mark inside the middle 80%)
fs.writeFileSync(
  `${OUT}/icon.svg`,
  svg("0 0 512 512", `<rect width="512" height="512" fill="${C.face}"/><g transform="translate(77 80) scale(0.7)">${mark()}</g>`)
);

// --- wordmark: Fraunces (OFL) at wght 680, opsz 72, SOFT 100, drawn to outlines by wordmark.py
const wm = JSON.parse(fs.readFileSync(new URL("./wordmark.json", import.meta.url)));
const gap = 44;
const markSize = 512;
const capH = -wm.minY;
const baseline = markSize / 2 + capH / 2 + 4;
const W = Math.ceil(markSize + gap + wm.width + 8);
const word = `<path fill="${C.mane}" transform="translate(${markSize + gap} ${f(baseline)})" d="${wm.d}"/>`;
fs.writeFileSync(`${OUT}/logo.svg`, svg(`0 0 ${W} ${markSize}`, mark() + word));
console.log(JSON.stringify({ W, ratio: f(W / markSize) }));

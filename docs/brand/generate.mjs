// Generates the ChowChow mark and wordmark as plain SVG (no font needed to show them). See README.md.
import fs from "node:fs";

const OUT = process.argv[2] ?? "brand-out";
fs.mkdirSync(OUT, { recursive: true });

const C = {
  bowl: "#336640", // the app's accent
  rim: "#22452B",
  chopsticks: "#C8402B", // chili red
  steam: "#E8862E", // ginger orange
  ground: "#F8F3E7", // the app's ground
};

/** A steaming bowl with chopsticks resting in it. `simple` thickens the lines for favicon sizes. */
function mark({ simple = false } = {}) {
  const stick = simple ? 34 : 26;
  const steam = simple ? 30 : 22;
  return [
    // chopsticks first: the bowl hides their lower ends, so they rest in it
    `<g stroke="${C.chopsticks}" stroke-width="${stick}" stroke-linecap="round">`,
    `<path d="M258 300 L440 60"/><path d="M304 306 L486 100"/></g>`,
    // steam
    `<g fill="none" stroke="${C.steam}" stroke-width="${steam}" stroke-linecap="round">`,
    `<path d="M132 214 Q104 172 132 128 Q160 86 134 44"/>`,
    simple ? "" : `<path d="M204 214 Q176 172 204 128 Q228 92 206 62"/>`,
    `</g>`,
    // bowl, rim and foot
    `<path d="M56 250 H456 Q442 440 256 440 Q70 440 56 250 Z" fill="${C.bowl}"/>`,
    `<rect x="44" y="236" width="424" height="30" rx="15" fill="${C.rim}"/>`,
    `<path d="M186 432 H326 L312 476 H200 Z" fill="${C.bowl}"/>`,
  ].join("");
}

const svg = (vb, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>\n`;

// --- mark
fs.writeFileSync(`${OUT}/mark.svg`, svg("0 0 512 512", mark()));
fs.writeFileSync(`${OUT}/mark-simple.svg`, svg("0 0 512 512", mark({ simple: true })));
// favicon: the simple mark on the app's ground, rounded square
fs.writeFileSync(
  `${OUT}/favicon.svg`,
  svg(
    "0 0 512 512",
    `<rect width="512" height="512" rx="112" fill="${C.ground}"/><g transform="translate(36 36) scale(0.86)">${mark({ simple: true })}</g>`
  )
);
// app icon (maskable-safe: the mark inside the middle 80%)
fs.writeFileSync(
  `${OUT}/icon.svg`,
  svg(
    "0 0 512 512",
    `<rect width="512" height="512" fill="${C.ground}"/><g transform="translate(77 77) scale(0.7)">${mark()}</g>`
  )
);

// --- wordmark: Bricolage Grotesque (OFL) at wght 800, opsz 96, drawn to outlines by wordmark.py
const wm = JSON.parse(fs.readFileSync(new URL("./wordmark.json", import.meta.url)));
const gap = 40;
const markSize = 512;
const capH = -wm.minY;
// the word sits level with the bowl's middle
const baseline = 300 + capH / 2;
const W = Math.ceil(markSize + gap + wm.width + 8);
const word = `<path fill="${C.bowl}" transform="translate(${markSize + gap} ${baseline.toFixed(1)})" d="${wm.d}"/>`;
fs.writeFileSync(`${OUT}/logo.svg`, svg(`0 0 ${W} ${markSize}`, mark() + word));
console.log(JSON.stringify({ W, ratio: Number((W / markSize).toFixed(2)) }));

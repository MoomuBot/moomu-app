// Writes the plugin's SVG icons from one table of glyphs, so every key
// shares one stroke, one size and one ground. Run with `npm run icons`.
//
// Glyphs are drawn on a 24 unit grid with 2 unit round strokes. A key is
// the glyph in paper on the dark ground; a key that is paused or muted is
// the reverse, ink on paper, so it reads from across the room.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "live.moomu.streamdeck.sdPlugin", "imgs");

const INK = "#191a1c";
const PAPER = "#ececed";
const GROUND = "#1c1d1f";

const bell = `<path d="M6 9a6 6 0 0 1 12 0c0 5 2 7 2 7H4s2-2 2-7z"/><path d="M10 20a2 2 0 0 0 4 0"/>`;
const pause = `<path d="M9 5v14M15 5v14"/>`;
const speaker = `<path d="M4 9v6h4l5 4V5L8 9z"/>`;

/** Each glyph: what the action list shows, and the key, and the key when on. */
const GLYPHS = {
	shoutout: `<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M19 3v6M16 6h6"/>`,
	clip: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 8h4M3 12h4M3 16h4M17 8h4M17 12h4M17 16h4"/>`,
	ad: `<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8"/><path d="M10 8.5v5l4.5-2.5z" fill="currentColor"/>`,
	chat: `<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 9h8M8 12.5h5"/>`,
	"skip-song": `<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>`,
	"skip-alert": bell,
	"skip-redeem": `<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20M10 3 8 9l4 12 4-12-2-6"/>`,
	"skip-video": `<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 9v6l5-3z" fill="currentColor"/>`,
	"pause-alerts": pause,
	"pause-alerts-on": pause,
	"mute-alerts": `${speaker}<path d="M16.5 9.5a3.5 3.5 0 0 1 0 5"/><path d="M19.5 7a7 7 0 0 1 0 10"/>`,
	"mute-alerts-on": `${speaker}<path d="m16 9 6 6M22 9l-6 6"/>`,
};

function glyph(body, color, transform = "") {
	return `<g fill="none" stroke="${color}" color="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${transform ? ` transform="${transform}"` : ""}>${body}</g>`;
}

/** The small white icon in Stream Deck's action list (20 and 40 pixels). */
function listIcon(body) {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24">${glyph(body, "#ffffff")}</svg>\n`;
}

/** The key image (72 and 144 pixels). The glyph sits a little high to leave room for the title. */
function keyImage(body, on) {
	const ground = on ? PAPER : GROUND;
	const ink = on ? INK : PAPER;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" fill="${ground}"/>${glyph(body, ink, "translate(42 26) scale(2.5)")}</svg>\n`;
}

function write(file, text) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

for (const [name, body] of Object.entries(GLYPHS)) {
	if (name.endsWith("-on")) continue;
	const dir = path.join(root, "actions", name);
	write(path.join(dir, "icon.svg"), listIcon(body));
	write(path.join(dir, "key.svg"), keyImage(body, false));
	const on = GLYPHS[`${name}-on`];
	if (on) write(path.join(dir, "key-on.svg"), keyImage(on, true));
}

// The Moomu mark (the small cut, which holds at small sizes) for the category in the action list.
const MARK =
	"M22.52 24.81H41.48C43.61 16.9 48.46 10.12 56.92 8.08C58.14 7.67 59.47 8.34 59.88 9.56C60.29 10.79 59.63 12.12 58.4 12.53C52.8 15.23 50.65 20.64 50.08 26.42C55.23 28.97 58.77 34.28 58.77 40.42C58.77 49.05 51.78 56.04 43.16 56.04H20.84C12.22 56.04 5.23 49.05 5.23 40.42C5.23 34.28 8.77 28.97 13.92 26.42C13.35 20.64 11.2 15.23 5.6 12.53C4.37 12.12 3.71 10.79 4.12 9.56C4.53 8.34 5.86 7.67 7.08 8.08C15.54 10.12 20.39 16.9 22.52 24.81ZM39.81 38.97C38.67 42.49 39.74 45.99 42.2 46.79C44.66 47.59 47.58 45.39 48.73 41.87C49.87 38.35 48.8 34.86 46.34 34.06C43.88 33.26 40.96 35.46 39.81 38.97ZM15.27 41.87C16.42 45.39 19.34 47.59 21.8 46.79C24.26 45.99 25.33 42.49 24.19 38.97C23.04 35.46 20.12 33.26 17.66 34.06C15.2 34.86 14.13 38.35 15.27 41.87Z";
write(
	path.join(root, "plugin", "category.svg"),
	`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 64 64"><path fill="#ffffff" fill-rule="evenodd" d="${MARK}"/></svg>\n`,
);
